"""Explicit owner-configured IMAP-over-TLS and SMTP submission. No discovery or writes to IMAP."""
import contextlib
from email import policy
from email.parser import BytesParser
import copy
import functools
import hashlib
from html.parser import HTMLParser
import imaplib
import re
import smtplib
import ssl
import time

if __package__:
    from .gmail import (GmailError, WIRE, build_message, reply_fields, image_part,
                        rich_body, HTML_LIMIT, html_fallback)
    from . import public_mail
else:
    from gmail import (GmailError, WIRE, build_message, reply_fields, image_part,
                       rich_body, HTML_LIMIT, html_fallback)
    import public_mail


SOURCE_LIMIT = 25 * 1024 * 1024
TIMEOUT = 25


class StandardMailError(Exception):
    def __init__(self, status=502):
        self.status = status
        super().__init__('Mail provider unavailable' if status >= 500 else 'Mail request rejected')


def _check(valid, status=400):
    if not valid:
        raise StandardMailError(status)


def _guard(method):
    @functools.wraps(method)
    def safe(*args, **kwargs):
        try:
            return method(*args, **kwargs)
        except StandardMailError:
            raise
        except Exception:
            # Provider diagnostics can include addresses, authentication or message content.
            raise StandardMailError() from None
    return safe


def _host(name):
    return isinstance(name, str) and 0 < len(name) <= 253 and all(
        re.fullmatch(r'[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?', label)
        for label in name.split('.'))


class _PlainText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.chunks = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in ('head', 'script', 'style', 'template', 'svg'):
            self.hidden += 1
        elif not self.hidden and tag in ('p', 'br', 'tr', 'div', 'li', 'h1', 'h2', 'hr'):
            self.chunks.append('\n')

    def handle_endtag(self, tag):
        if tag in ('head', 'script', 'style', 'template', 'svg'):
            self.hidden = max(0, self.hidden - 1)

    def handle_data(self, text):
        if not self.hidden:
            self.chunks.append(re.sub(r'\s+', ' ', text))


def _parts(msg, path=''):
    _check(len(path) < 64, 413)
    if (msg.get_filename() or msg.is_attachment() or msg.get_content_type() == 'message/rfc822'
            or msg.get_content_maintype() == 'image'):
        yield path or '1', msg
    elif msg.is_multipart():
        for i, child in enumerate(msg.iter_parts(), 1):
            yield from _parts(child, (path + '.' if path else '') + str(i))
    else:
        yield None, msg


def _content(part):
    if part.get_content_type() == 'message/rfc822':
        return part.get_payload(0).as_bytes(policy=policy.SMTP)
    data = part.get_payload(decode=True)
    _check(isinstance(data, bytes), 422)
    return data


def _parse(source, attachment_id=None):
    msg = BytesParser(policy=policy.default).parsebytes(source)
    attachments, plain, html, cids = [], [], [], {}
    html_size = 0
    for count, (key, part) in enumerate(_parts(msg), 1):
        _check(count <= 512, 413)
        if attachment_id is not None:
            if key == attachment_id:
                return _content(part)
        elif key:
            filename = re.split(r'[/\\:]', part.get_filename() or '')[-1]
            filename = ''.join(c for c in filename if c.isprintable()).strip('. ')[:180]
            filename = image_part(part.get_content_type(), filename, part.get_all('Content-ID', []),
                                  len(attachments) + 1, cids)
            attachments.append(dict(id=key, filename=filename,
                                    mimeType=part.get_content_type(), size=len(_content(part))))
        elif part.get_content_type() in ('text/plain', 'text/html'):
            try:
                text = part.get_content()
            except (LookupError, UnicodeError):
                text = _content(part).decode('utf-8', 'replace')
            if not text.strip():
                continue
            if part.get_content_subtype() == 'html':
                if html_size <= HTML_LIMIT:
                    html.append(text[:HTML_LIMIT + 1 - html_size])
                    html_size += len(text)
            else:
                plain.append(text.strip())
    _check(attachment_id is None, 404)
    text = '\n\n'.join(plain)
    markup = '\n'.join(html)
    if not text and markup:
        text = html_fallback(markup, _PlainText())
    fields = ('from', 'to', 'cc', 'subject', 'date', 'message-id', 'reply-to', 'references', 'in-reply-to')
    headers = {name: str(msg[name]) for name in fields if name in msg}
    visible = reply_fields(msg.raw_items()) if not msg.defects else {}
    return dict(text=text, snippet=' '.join(text[:500].split())[:200], attachments=attachments,
                headers=headers, **visible, **rich_body(markup, cids))


class StandardMail:
    """One account per instance. Only use settings supplied by the account owner."""
    def __init__(self, *, address, password, imap_host, imap_port, imap_user,
                 smtp_host=None, smtp_port=None, smtp_user=None, smtp_tls=None, public_hosts=False):
        self._public = public_hosts
        _check(_host(imap_host) and type(imap_port) is int and 0 < imap_port <= 65535)
        self._smtp = None
        if any(v is not None for v in (smtp_host, smtp_port, smtp_user, smtp_tls)):
            _check(_host(smtp_host) and type(smtp_port) is int and 0 < smtp_port <= 65535)
            _check(smtp_tls in ('ssl', 'starttls'))
            _check(isinstance(smtp_user, str) and smtp_user and smtp_user.isascii() and smtp_user.isprintable())
            self._smtp = smtp_host, smtp_port, smtp_user, smtp_tls
        self._page = {}
        self._scan = None
        _check(all(isinstance(s, str) and s and s.isascii() and s.isprintable()
                   for s in (address, password, imap_user)))
        _check(re.fullmatch(r'[^\s<>@,;]+@[^\s<>@,;]+', address))
        _check(re.fullmatch(r'[a-zA-Z0-9@._+%=-]+', imap_user))
        self.address, self._password = address, password
        self._imap = imap_host, imap_port, imap_user
        identity = f'{address}\n{imap_host}:{imap_port}\n{imap_user}'
        self._prefix = hashlib.sha256(identity.encode()).hexdigest()[:24]

    @contextlib.contextmanager
    def _inbox(self):
        host, port, user = self._imap
        factory = public_mail.IMAP if self._public else imaplib.IMAP4_SSL
        with factory(host, port, ssl_context=ssl.create_default_context(), timeout=TIMEOUT) as db:
            _check(db.login(user, self._password)[0] == 'OK', 401)
            _check(db.select('INBOX', readonly=True)[0] == 'OK', 502)
            validity, = db.response('UIDVALIDITY')[1]
            _check(re.fullmatch(rb'[1-9]\d{0,9}', validity), 502)
            yield db, self._prefix + '-' + validity.decode() + '-'

    @staticmethod
    def _uid(key, prefix):
        _check(isinstance(key, str) and key.startswith(prefix), 404)
        uid = key[len(prefix):]
        _check(re.fullmatch(r'[1-9][0-9]{0,9}', uid) and int(uid) < 2**32)
        return int(uid)

    @_guard
    def profile(self):
        with self._inbox():
            return {'emailAddress': self.address}

    @_guard
    def inbox(self, page_token=None, limit=50):
        _check(type(limit) is int and 1 <= limit <= 100)
        with self._inbox() as (db, prefix):
            before = self._uid(page_token, prefix) if page_token is not None else 2**32
            uids = self._uids(db)
            page = [n for n in uids if n < before][:limit+1]
            ids = [prefix + str(n) for n in page[:limit]]
            self._page = self._fetch_page(db, prefix, page[:limit]) if ids else {}
            result = dict(messages=[dict(id=key, threadId=key) for key in ids], resultSizeEstimate=len(uids))
            if len(page) > limit:
                result['nextPageToken'] = ids[-1]
            return result

    @staticmethod
    def _uids(db):
        status, rows = db.uid('SEARCH', None, 'UNDELETED')
        _check(status == 'OK' and len(rows) == 1, 502)
        uids = [int(v) for v in rows[0].split()]
        _check(len(uids) == len(set(uids)) and all(0 < n < 2**32 for n in uids), 502)
        return sorted(uids, reverse=True)

    @_guard
    def scan_headers(self):
        """One search per managed scan. Never retain a live socket between calls."""
        prior, self._scan = self._scan, None
        with self._inbox() as (db, prefix):
            expected, uids, output = prior if prior else (prefix, self._uids(db), {})
            _check(prefix == expected, 404)
            deadline = time.monotonic() + 12
            for offset in range(len(output), len(uids), 100):
                output.update(self._fetch_page(db, prefix, uids[offset:offset + 100]))
                if len(output) < len(uids) and time.monotonic() >= deadline:
                    self._scan = prefix, uids, output
                    return len(output)
        return output

    @staticmethod
    def _fetch_page(db, prefix, uids, full=False, *, replying=False):
        fields = ('[]<0.%d>' % (SOURCE_LIMIT+1) if full else
                  '[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID REFERENCES REPLY-TO)]<0.65537>')
        status, rows = db.uid('FETCH', ','.join(map(str, uids)),
                              '(UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK' + fields + ')')
        _check(status == 'OK', 502)
        result = {}
        for index, row in enumerate(rows):
            if not isinstance(row, tuple):
                continue
            info, data = row
            if index+1 < len(rows) and isinstance(rows[index+1], bytes):
                info += rows[index+1]
            uid = int(re.search(rb'\bUID (\d+)', info)[1])
            key = prefix + str(uid)
            _check(uid in uids and key not in result, 502)
            flags = {f.lower() for f in imaplib.ParseFlags(info)}
            _check(b'\\deleted' not in flags, 404)
            labels = ['INBOX']
            if b'\\seen' not in flags:
                labels.append('UNREAD')
            if b'\\flagged' in flags:
                labels.append('STARRED')
            stamp = int(time.mktime(imaplib.Internaldate2tuple(info))) * 1000
            meta = dict(id=key, threadId=key, historyId='', internalDate=str(stamp), labelIds=labels)
            if full:
                size = int(re.search(rb'\bRFC822\.SIZE (\d+)', info)[1])
                _check(size <= SOURCE_LIMIT, 413)
                _check(size == len(data) and size > 0, 502)
                result[key] = data, meta
            else:
                _check(len(data) <= 65536, 413)
                headers = BytesParser(policy=policy.default).parsebytes(data, headersonly=True)
                if replying:
                    _check(not headers.defects and all(len(headers.get_all(k, [])) <= 1
                           for k in ('Subject', 'Message-ID', 'References')), 422)
                meta.update(headers={k.lower(): str(v) for k, v in headers.items()}, snippet='')
                result[key] = meta
        _check(len(result) == len(uids), 404)
        return result

    def _fetch(self, key):
        with self._inbox() as (db, prefix):
            return self._fetch_page(db, prefix, [self._uid(key, prefix)], full=True)[key]

    @_guard
    def summary(self, message_id):
        """Header-only metadata, batched for the latest inbox page."""
        if message_id in self._page:
            return copy.deepcopy(self._page[message_id])
        with self._inbox() as (db, prefix):
            return self._fetch_page(db, prefix, [self._uid(message_id, prefix)])[message_id]

    @_guard
    def mime(self, message_id):
        return self._fetch(message_id)[0]

    @_guard
    def message(self, message_id):
        source, metadata = self._fetch(message_id)
        return {**metadata, **_parse(source)}

    @_guard
    def attachment(self, message_id, attachment_id):
        _check(isinstance(attachment_id, str) and re.fullmatch(r'[1-9]\d*(?:\.[1-9]\d*)*', attachment_id))
        return _parse(self.mime(message_id), attachment_id)

    @_guard
    def send(self, payload, *, confirmed=False, reply_to=None, attachments=()):
        """Submit once after confirmation. Missing receipt means unknown outcome, never auto-retry."""
        _check(confirmed is True and self._smtp is not None, 403)
        original = None
        if reply_to is not None:
            with self._inbox() as (db, prefix):
                original = self._fetch_page(db, prefix, [self._uid(reply_to, prefix)], replying=True)[reply_to]
        try:
            message = build_message(payload, self.address, original=original, attachments=attachments)
        except GmailError:
            raise StandardMailError(400) from None
        recipients = [a.addr_spec for field in ('To', 'Cc', 'Bcc') if field in message
                      for a in message[field].addresses]
        del message['Bcc']
        wire = message.as_bytes(policy=WIRE)
        with self._submission() as client:
            refused = client.sendmail(self.address, recipients, wire)
            _check(not refused, 502)
        receipt = str(message['Message-ID']).strip('<>')
        return dict(id=receipt, threadId=reply_to or receipt)

    @contextlib.contextmanager
    def _submission(self):
        _check(self._smtp is not None, 403)
        host, port, user, mode = self._smtp
        context = ssl.create_default_context()
        opts = dict(local_hostname='[127.0.0.1]', timeout=TIMEOUT)
        implicit = public_mail.SMTPS if self._public else smtplib.SMTP_SSL
        explicit = public_mail.SMTP if self._public else smtplib.SMTP
        client = (implicit(host, port, context=context, **opts) if mode == 'ssl'
                  else explicit(host, port, **opts))
        try:
            if mode == 'starttls':
                client.starttls(context=context)
            client.login(user, self._password)
            yield client
        finally:
            with contextlib.suppress(Exception):
                client.close()

    @_guard
    def check_submission(self):
        """Authenticate the configured submission session without submitting mail."""
        with self._submission():
            return True
