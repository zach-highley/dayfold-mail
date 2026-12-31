"""Direct Gmail API client. Pass a short-lived access token and expected primary address.

Use lookup_profile(token) for initial account selection. Reading requires gmail.readonly.
Sending additionally requires gmail.send, permission from the caller's grant, and an
explicit confirmation for this message. No credential persistence, redirects or retries.
"""

import base64
from contextlib import closing
from email.header import decode_header, make_header
from email.message import EmailMessage
from email.policy import SMTP, default
from email.utils import formatdate, make_msgid
from html.parser import HTMLParser
from http.client import HTTPSConnection
import json
import re
from urllib.parse import urlencode

if __package__:
    from . import outgoing, reader
else:
    import outgoing
    import reader


class GmailError(Exception):
    """Display-safe failure. A send with no receipt has an unknown outcome."""

    def __init__(self, message='Invalid Gmail data', status=None):
        super().__init__(message)
        self.status = status


def _check(condition):
    if not condition:
        raise GmailError()


def _id(value):
    _check(isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9_-]{1,4096}', value))
    return value


def _decode(value):
    _check(isinstance(value, str))
    try:
        return base64.b64decode(value + '=' * (-len(value) % 4), altchars=b'-_', validate=True)
    except ValueError:
        raise GmailError() from None


def _request(token, path, params=None, body=None):
    _check(isinstance(token, str) and re.fullmatch(r'[!-~]+', token))
    url = '/gmail/v1/users/me/' + path
    if params:
        url += '?' + urlencode(params, doseq=True)
    headers = {'Authorization': 'Bearer ' + token, 'Accept': 'application/json'}
    if body is not None:
        headers['Content-Type'] = 'application/json'
    try:
        with closing(HTTPSConnection('gmail.googleapis.com', timeout=30)) as conn:
            conn.request('POST' if body is not None else 'GET', url, body, headers)
            response = conn.getresponse()
            if response.status != 200:
                raise GmailError('Gmail request failed', response.status)
            limit = 64 * 1024 * 1024
            data = response.read(limit + 1)
        _check(len(data) <= limit)
        result = json.loads(data)
        _check(isinstance(result, dict))
        return result
    except GmailError:
        raise
    except Exception:
        raise GmailError('Gmail response unavailable') from None


def lookup_profile(token):
    """Return the Gmail profile, including emailAddress and the mailbox historyId."""
    result = _request(token, 'profile')
    _check(_address(result.get('emailAddress')))
    return result


def _address(value):
    if not isinstance(value, str) or len(value) > 254 or value.count('@') != 1:
        return False
    name, domain = value.split('@')
    return (len(name) <= 64 and '.' in domain and
            all(re.fullmatch(r"[a-zA-Z0-9_+'%-]+", part) for part in name.split('.')) and
            all(re.fullmatch(r'[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?', part)
                for part in domain.split('.')))


def _header(value):
    return isinstance(value, str) and not re.search(r'[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff]', value)


def _headers(part):
    values = {}
    for item in part.get('headers', []):
        key, value = item['name'].lower(), item['value']
        if key in ('bcc', 'resent-bcc'):
            continue
        _check(isinstance(value, str))
        if key in values and key in ('message-id', 'subject', 'references'):
            raise GmailError()
        values.setdefault(key, value)
    return values


def reply_fields(pairs):
    """Offer Reply All only when every visible recipient can be represented."""
    fields = {'to': [], 'cc': []}
    seen = set()
    try:
        for name, raw in pairs:
            key = name.lower()
            if key not in ('to', 'cc', 'from', 'reply-to'):
                continue
            if key in seen or not isinstance(raw, str) or not 0 < len(raw) <= 16384:
                return {}
            seen.add(key)
            value = re.sub(r'\r?\n[ \t]+', ' ', raw).replace('\t', ' ').strip()
            if not value or not _header(value) or value.endswith(','):
                return {}
            header = default.header_factory(key, value)
            addresses = [entry.addr_spec for entry in header.addresses]
            if header.defects or not addresses or not all(_address(a) for a in addresses):
                return {}
            if key in fields:
                fields[key] = addresses
            elif len(addresses) != 1:
                return {}
        count = len(fields['to']) + len(fields['cc'])
        return fields if 'from' in seen and 0 < count <= 49 else {}
    except Exception:
        # A malformed recipient field must not hide the message itself.
        return {}


def _summary(data):
    try:
        result = {k: data.get(k, '') for k in ('id', 'threadId', 'historyId', 'internalDate', 'snippet')}
        result.update(headers=_headers(data['payload']), labelIds=data.get('labelIds', []))
        return result
    except Exception:
        raise GmailError() from None


def _parts(part, depth=0):
    _check(depth <= 32)
    yield part
    if part.get('mimeType', '').lower().startswith('multipart/'):
        if depth and (part.get('filename') or
                      _headers(part).get('content-disposition', '').strip().lower().startswith('attachment')):
            return
        for child in part.get('parts', []):
            yield from _parts(child, depth + 1)


HTML_LIMIT = 1024 * 1024
_RASTER = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp'}


def image_part(kind, name, headers, number, cids):
    """Bind only unambiguous image IDs to this message's visible part numbers."""
    if kind not in _RASTER:
        return name or 'attachment'
    for value in headers:
        match = re.fullmatch(r'(?:<([^<>\s]{1,512})>|([^<>\s]{1,512}))', str(value).strip())
        if match:
            key = match[1] or match[2]
            cids[key] = str(number) if key not in cids and len(headers) == 1 else None
    return name or f'image-{number}.{_RASTER[kind]}'


def rich_body(html, cids):
    """Return the sender's bounded markup and a block fallback. Never forward provider IDs."""
    if not html or len(html) > HTML_LIMIT:
        return {}
    blocks = reader.reader_blocks(html, {cid: part for cid, part in cids.items() if part})
    return dict(reader.reader_original(html, cids), **({'blocks': blocks} if blocks else {}))


def html_fallback(markup, parser):
    """Bound HTML-only previews and make any omission visible to the reader."""
    clipped = len(markup) > HTML_LIMIT
    try:
        parser.feed(markup[:HTML_LIMIT])
        parser.close()
    except (AssertionError, ValueError, OverflowError):
        clipped = True
    text = ''.join(parser.chunks).strip()
    return (text + '\n\n[Message clipped]').strip() if clipped else text


def _decode_body(raw, content_type):
    info = EmailMessage()
    info['Content-Type'] = re.sub(r'\r?\n[ \t]+', ' ', content_type)
    try:
        return raw.decode(info.get_content_charset('utf-8'), errors='replace')
    except (LookupError, ValueError):
        return raw.decode('utf-8', errors='replace')


class _Text(HTMLParser):
    """HTML-only mail becomes inert text. No URLs or remote images are loaded."""

    def __init__(self):
        super().__init__()
        self.hidden = 0
        self.chunks = []

    def handle_starttag(self, tag, attrs):
        if tag in ('style', 'script', 'head', 'template', 'svg'):
            self.hidden += 1
        elif tag in ('br', 'p', 'div', 'li', 'tr') and not self.hidden:
            self.chunks.append('\n')

    def handle_endtag(self, tag):
        if tag in ('style', 'script', 'head', 'template', 'svg'):
            self.hidden = max(self.hidden - 1, 0)

    def handle_data(self, data):
        if not self.hidden:
            self.chunks.append(data)


def _page(page_token, limit):
    _check(type(limit) is int and 1 <= limit <= 500)
    params = {'maxResults': limit}
    if page_token is not None:
        _check(isinstance(page_token, str) and 0 < len(page_token) <= 8192)
        params['pageToken'] = page_token
    return params


class Gmail:
    """One instance per account and access token. Create a new instance after refresh."""

    def __init__(self, token, profile):
        _check(_address(profile))
        self._token = token
        self._address = profile
        self._verified = False

    def profile(self):
        self._verified = False
        result = lookup_profile(self._token)
        if result['emailAddress'].casefold() != self._address.casefold():
            raise GmailError('Gmail profile mismatch')
        self._verified = True
        return dict(result, emailAddress=self._address)

    def _get(self, path, **params):
        if not self._verified:
            self.profile()
        return _request(self._token, path, params)

    def inbox(self, page_token=None, limit=50):
        """One INBOX page of message IDs and thread IDs. Follow nextPageToken if present."""
        data = self._get('messages', labelIds='INBOX', **_page(page_token, limit))
        _check(isinstance(data.setdefault('messages', []), list))
        return data

    def history(self, start_id, page_token=None):
        """Read all change types. Commit historyId after the last page. On 404 resync."""
        _check(isinstance(start_id, str) and re.fullmatch(r'[0-9]{1,20}', start_id))
        data = self._get('history', startHistoryId=start_id, **_page(page_token, 500))
        _check(isinstance(data.setdefault('history', []), list))
        return data

    def mime(self, message_id):
        """Original RFC 5322 message bytes."""
        data = self._get('messages/' + _id(message_id), format='raw')
        _check(data.get('id') == message_id)
        return _decode(data.get('raw'))

    def summary(self, message_id):
        """Fetch only message metadata, without MIME bodies."""
        data = self._get('messages/' + _id(message_id), format='metadata',
                         metadataHeaders=['From', 'To', 'Cc', 'Subject', 'Date', 'Reply-To',
                                          'Message-ID', 'References', 'In-Reply-To', 'List-ID', 'List-Unsubscribe'])
        _check(data.get('id') == message_id)
        return _summary(data)

    def _full(self, message_id):
        data = self._get('messages/' + _id(message_id), format='full')
        _check(data.get('id') == message_id and isinstance(data.get('payload'), dict))
        return data

    def attachment(self, message_id, attachment_id):
        """Read one attachment by its ID from message()['attachments']. Never writes files."""
        if isinstance(attachment_id, str) and attachment_id.startswith('inline:'):
            try:
                for i, part in enumerate(_parts(self._full(message_id)['payload'])):
                    if attachment_id == f'inline:{i}':
                        return _decode(part['body']['data'])
            except (KeyError, TypeError, AttributeError, RecursionError):
                raise GmailError() from None
            raise GmailError()
        data = self._get('messages/' + _id(message_id) + '/attachments/' + _id(attachment_id))
        return _decode(data.get('data'))

    def message(self, message_id):
        """Full message with untrusted text, optional reader blocks and attachment metadata."""
        data = self._full(message_id)
        try:
            result = _summary(data)
            result.update(reply_fields((h['name'], h['value']) for h in data['payload'].get('headers', [])))
            result['attachments'] = []
            bodies, cids = [], {}
            for i, part in enumerate(_parts(data['payload'])):
                _check(i < 512)
                kind, name, body = part['mimeType'].lower(), part.get('filename', ''), part.get('body', {})
                if kind.startswith('multipart/'):
                    continue
                headers = _headers(part)
                aid = body.get('attachmentId')
                if name or kind not in ('text/plain', 'text/html') or (
                        headers.get('content-disposition', '').lstrip().lower().startswith('attachment')):
                    ids = [h['value'] for h in part.get('headers', []) if h['name'].lower() == 'content-id']
                    name = image_part(kind, name, ids, len(result['attachments']) + 1, cids)
                    result['attachments'].append(dict(id=_id(aid) if aid else f'inline:{i}',
                                                       filename=name, mimeType=kind, size=body.get('size', 0)))
                else:
                    bodies.append((kind == 'text/html', headers.get('content-type', kind), body))
            result.update(self._body(message_id, bodies, cids))
            return result
        except GmailError:
            raise
        except Exception:
            raise GmailError() from None

    def _body(self, message_id, bodies, cids):
        # Prefer the sender's text fallback regardless of MIME order. Gmail
        # sometimes stores a body separately, even for a small alternative.
        text, html = [], []
        fetched = html_size = 0
        for rich, content_type, body in sorted(bodies, key=lambda item: item[0]):
            if rich and text and html_size + body.get('size', 0) > HTML_LIMIT:
                return {'text': '\n'.join(text)}
            aid = body.get('attachmentId')
            try:
                if aid:
                    fetched += 1
                    _check(fetched <= 8)
                raw = self.attachment(message_id, aid) if aid else _decode(body.get('data', ''))
                decoded = _decode_body(raw, content_type)
            except (GmailError, ValueError):
                if rich and text:
                    return {'text': '\n'.join(text)}
                raise
            if rich:
                html.append(decoded[:HTML_LIMIT + 1 - html_size])
                html_size += len(decoded)
                if html_size > HTML_LIMIT:
                    break
            elif decoded.strip():
                text.append(decoded)
        markup = '\n'.join(html)
        if not text and markup:
            text = [html_fallback(markup, _Text())]
        return dict(text='\n'.join(text), **rich_body(markup, cids))

    def send(self, payload, *, confirmed=False, reply_to=None, attachments=()):
        """Submit once. payload keys: from, to/cc/bcc (lists), subject, text.

        reply_to is a Gmail message ID. Keep its subject or add Re:. Attachments are dicts
        with filename, mimeType and data (bytes). Returns id and threadId on acceptance.
        """
        if confirmed is not True:
            raise GmailError('Explicit send confirmation required')
        try:
            message = build_message(payload, self._address, attachments=attachments)
            self.profile()
            body = {}
            if reply_to is not None:
                original = self._get('messages/' + _id(reply_to), format='metadata',
                                     metadataHeaders=['Subject', 'Message-ID', 'References'])
                labels = original.get('labelIds')
                _check(original['id'] == reply_to and isinstance(labels, list) and 'INBOX' in labels
                       and not {'TRASH', 'SPAM', 'DRAFT'}.intersection(labels))
                _reply(message, _headers(original['payload']))
                body['threadId'] = _id(original['threadId'])
            body['raw'] = base64.urlsafe_b64encode(message.as_bytes(policy=WIRE)).decode('ascii')
            sent = _request(self._token, 'messages/send', body=json.dumps(body).encode('ascii'))
            return {'id': _id(sent['id']), 'threadId': _id(sent['threadId'])}
        except GmailError:
            raise
        except Exception:
            raise GmailError('Gmail send not confirmed') from None


# Long provider IDs must remain literal ASCII tokens in References, even when
# they exceed the email package's default 78-column folding point.
WIRE = SMTP.clone(cte_type='7bit', max_line_length=998)


def _reply(message, headers):
    subject = headers.get('subject', '')
    if '=?' in subject:
        subject = str(make_header(decode_header(subject)))
    subject = ' '.join(subject.split())
    _check(subject and str(message['Subject']) in (subject, 'Re: ' + subject))
    parent = headers.get('message-id', '').strip(' \t')
    chain = re.sub(r'\r?\n[ \t]+', ' ', headers.get('references', '')).replace('\t', ' ')
    _check(_header(chain) and chain.isascii() and len(chain) <= 65536)
    refs = chain.split()
    atom = r"[a-zA-Z0-9!#$%&'*+/=?^_{|}~.-]+"
    for item in refs + [parent]:
        _check(len(item) <= 705 and re.fullmatch('<' + atom + '@' + atom + '>', item)
               and not re.search(r'<\.|\.@|@\.|\.>|\.\.', item))
    message['In-Reply-To'] = parent
    message['References'] = ' '.join(refs + [parent])


def build_message(payload, profile, *, original=None, attachments=()):
    """Validate an outbound message. For a reply pass message(id) as original."""
    try:
        message = _compose(payload, profile, attachments)
        if original is not None:
            _reply(message, original['headers'])
        return message
    except Exception:
        raise GmailError('Invalid outgoing message') from None


def _compose(payload, sender, attachments):
    _check(_address(sender))
    _check(isinstance(payload, dict) and set(payload) == {'from', 'to', 'cc', 'bcc', 'subject', 'text'})
    _check(payload['from'] == sender and _header(payload['subject']) and len(payload['subject']) <= 400)
    _check(isinstance(payload['text'], str) and len(payload['text']) <= 100000 and '\0' not in payload['text'])
    groups = [payload[k] for k in ('to', 'cc', 'bcc')]
    _check(all(isinstance(group, list) for group in groups) and 1 <= sum(map(len, groups)) <= 50)
    recipients = [address for group in groups for address in group]
    _check(all(map(_address, recipients)) and len({a.lower() for a in recipients}) == len(recipients))
    message = EmailMessage(policy=SMTP)
    message['From'] = sender
    message['Date'] = formatdate(usegmt=True)
    message['Message-ID'] = make_msgid(domain=sender.split('@')[1])
    for field, group in zip(('To', 'Cc', 'Bcc'), groups):
        if group:
            message[field] = ', '.join(group)
    message['Subject'] = payload['subject']
    _check(str(message['Subject']) == payload['subject'])
    message.set_content(payload['text'])
    outgoing.validate(attachments)
    for item in attachments:
        name, kind, content = item['filename'], item['mimeType'], item['data']
        major, minor = kind.split('/')
        message.add_attachment(content, maintype=major, subtype=minor, filename=name)
        # An RFC 2047-looking filename may be decoded by the email library.
        # Never substitute a different name for the one the user reviewed.
        _check(message.get_payload()[-1].get_filename() == name)
    return message
