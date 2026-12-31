"""Provider bridge for the local Dayfold server.

Use --managed for in-app enrollment with protected server configuration
and an OS credential vault. Without arguments the legacy terminal wizard
keeps access in memory. No credential crosses the response pipe.
"""
from base64 import b64encode
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from email.header import decode_header, make_header
from email.utils import parseaddr, parsedate_to_datetime
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import re
import sys
import termios
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from providers import gmail, gmail_cache, google_auth, outgoing, standard_mail
from providers.connections import Connections


def check(condition):
    if not condition:
        raise ValueError('Invalid account, message or operation')


def key(*values):
    return sha256(json.dumps(values).encode()).hexdigest()[:32]


def clean(text):
    if '=?' in text:
        try:
            text = str(make_header(decode_header(text)))
        except (LookupError, ValueError, UnicodeError):
            pass
    return ''.join(c for c in ' '.join(text.split()) if c.isprintable())[:640]


REASONS = (
    ('C', r'urgent|past due|deadline|final notice|fraud'),
    ('S', r'security alert|new sign.in|account locked|unauthorized|service outage'),
    ('B', r'payment (?:failed|declined|due)|billing issue|renewal failed'),
    ('P', r'sponsorship|partnership inquiry|brand collaboration'),
    ('A', r'please (?:reply|confirm|review|approve)|action required|decision needed'),
    ('D', r'appointment reminder|flight change|meeting invitation'),
)


def routine_sale(data, now, received, sender, subject, snippet):
    """Require independent age, sender, provider and template evidence."""
    h = data['headers']
    try:
        sent = parsedate_to_datetime(h['date'])
        if sent.utcoffset() is None or not 0 < sent.timestamp() < now - 30 * 86400:
            return False
    except (KeyError, ValueError, TypeError, OverflowError, OSError):
        return False
    text = subject + ' ' + snippet
    return bool(received < now - 30 * 86400 and text.isascii() and
                data.get('id') == data.get('threadId') and
                set(data['labelIds']) == {'INBOX', 'CATEGORY_PROMOTIONS'} and
                h.get('list-id') and h.get('list-unsubscribe') and
                not any(k in h for k in ('references', 'in-reply-to', 'reply-to')) and
                re.fullmatch(r'no-?reply@[a-z0-9.-]+\.[a-z]{2,}', sender.lower()) and
                re.search(r'\b(flash sale|clearance sale)\b', subject, re.I) and
                re.search(r'\bshop (now|the sale)\b', snippet, re.I) and
                not re.search(r'\?|account|password|order|urgent|payment|alert|card|invoice|'
                              r'confirm|receipt|refund|legal|support|renew|shipping|health|'
                              r'please|request|subscription|newsletter|security|important|due', text, re.I))


def item(account, data, now):
    headers, labels = data['headers'], data['labelIds']
    check('INBOX' in labels and not {'TRASH', 'SPAM', 'DRAFT'}.intersection(labels))
    received = int(data['internalDate']) // 1000
    check(0 < received < 10**11)
    name, sender = parseaddr(headers.get('from', ''))
    subject, snippet = clean(headers.get('subject', '')), clean(data.get('snippet', ''))
    header = headers.get('message-id', '').strip().strip('<>')
    if not header.isascii() or not re.fullmatch(r'[^\s<>@]{1,450}@[^\s<>@]{1,250}', header):
        header = ''
    text = subject + ' ' + snippet
    reason = next((code for code, pattern in REASONS if re.search(r'\b(?:' + pattern + r')\b', text, re.I)), '')
    return dict(id=key(account, data['id']), account=account, time=received,
                sender=clean(sender), name=clean(name), subject=subject, snippet=snippet,
                header=header, unread='UNREAD' in labels, flagged='STARRED' in labels,
                important='IMPORTANT' in labels, priority=bool(reason), reason=reason,
                old=received < now - 30 * 86400,
                routine=bool(header and not reason and routine_sale(data, now, received, sender, subject, snippet)))


def pages(client, limit):
    token, seen = None, set()
    while True:
        page = client().inbox(page_token=token, limit=limit)
        yield [row['id'] for row in page['messages']]
        token = page.get('nextPageToken')
        if token is None:
            break
        check(isinstance(token, str) and token and token not in seen)
        seen.add(token)


class Account:
    def __init__(self, provider, address, client, allow_send, document=None, grant=None):
        self.id = key(provider, address.casefold())
        self.info = dict(id=self.id, provider=provider, address=address)
        self._client, self._document, self._grant = client, document, grant
        self.allow_send = allow_send is True and (grant is None or grant.allow_send)
        self.cache = gmail_cache.Inbox() if grant else None
        self.rotated = None

    def advance(self):
        if self.cache.scan is not None:
            return self.cache.advance(self.client, None, None)
        profile = self.client().profile()
        check(profile['emailAddress'] == self.info['address'])
        return self.cache.advance(self.client, profile.get('historyId'), pages(self.client, 500))

    def client(self):
        if self._grant and self._grant.expires_at <= time.time() + 300:
            grant = google_auth.refresh(self._document, self._grant)
            client = gmail.Gmail(grant.access_token, self.info['address'])
            check(client.profile()['emailAddress'] == self.info['address'])
            if self.rotated:
                self.rotated(self.id, grant, client)
            self._client, self._grant = client, grant
        return self._client

    def summaries(self):
        client = self.client()
        profile = client.profile()
        check(profile['emailAddress'] == self.info['address'])
        if self.cache:
            return self.cache.sync(self.client, profile.get('historyId'), pages(self.client, 500))
        output = {}
        for ids in pages(self.client, 100):
            for uid in ids:
                row = client.summary(uid)
                check(uid == row['id'] and uid not in output)
                output[uid] = row
        return output


def filename(attachment):
    name = re.split(r'[/\\:]', attachment['filename'])[-1]
    return clean(name).strip('. ')[:180] or 'attachment'


def read(client, uid, part):
    data = client.message(uid)
    check(data['id'] == uid and 'INBOX' in data['labelIds'])
    attachments = data['attachments']
    if part:
        check(isinstance(part, str) and re.fullmatch(r'[1-9][0-9]{0,5}', part))
        attachment = attachments[int(part)-1]
        content = client.attachment(uid, attachment['id'])
        return dict(name=filename(attachment), base64=b64encode(content).decode('ascii'))
    headers = data['headers']
    reply = parseaddr(headers.get('reply-to') or headers.get('from', ''))[1]
    visible = {key: data[key] for key in ('to', 'cc')} if (
        'to' in data and 'cc' in data and gmail._address(reply)) else {}
    if isinstance(data.get('blocks'), list) and data['blocks']:
        visible['blocks'] = data['blocks']
    if isinstance(data.get('html'), str) and data['html'] and isinstance(data.get('cids'), dict):
        visible.update(html=data['html'], cids=data['cids'])
    return dict(text=data['text'], replyTo=clean(reply), **visible, attachments=[
        dict(part=str(i), name=filename(entry), size=entry['size'])
        for i, entry in enumerate(attachments, 1)])


class Bridge:
    def __init__(self, accounts):
        self.accounts = {a.id: a for a in accounts}
        check(accounts and len(self.accounts) == len(accounts))
        self.ids = {}

    def sources(self):
        for account in self.accounts.values():
            yield account, account.summaries()

    def sync(self):
        ids, rows = {}, []
        start = int(time.time())
        for account, summaries in self.sources():
            threads = Counter(s.get('threadId') for s in summaries.values())
            for uid, summary in summaries.items():
                row = item(account.id, summary, start)
                if account.info['provider'] != 'Google' or threads[summary.get('threadId')] != 1:
                    row['routine'] = False
                check(row['id'] not in ids)
                ids[row['id']] = (account.id, uid, row['subject'])
                rows.append(row)
        rows.sort(key=lambda row: row['time'], reverse=True)
        snapshot = dict(at=int(time.time()), indexTime=start, items=rows,
                        accounts=[a.info for a in self.accounts.values()],
                        senders=[a.id for a in self.accounts.values() if a.allow_send])
        self.ids = ids
        return snapshot

    def handle(self, request):
        action = request['action']
        if action == 'sync':
            return self.sync()
        target = request['account']
        account = self.accounts[target['id']]
        check(account.info['address'] == target['address'])
        if action == 'read':
            owner, uid, _ = self.ids[request['item']['id']]
            check(owner == account.id)
            return read(account.client(), uid, request.get('part', ''))
        check(action == 'send' and account.allow_send and request.get('confirmed') is True)
        check(set(request) == {'action', 'account', 'message', 'confirmed'})
        check(isinstance(request['message'], dict))
        message = request['message'].copy()
        reply = message.pop('replyId', '')
        attachments = outgoing.decode(message.pop('attachments', []))
        check(set(message) == {'from', 'to', 'cc', 'bcc', 'subject', 'text'})
        check(message['from'] == account.info['address'] and isinstance(reply, str))
        options = {}
        if reply:
            check(re.fullmatch(r'[0-9a-f]{32}', reply))
            owner, uid, subject = self.ids[reply]
            check(owner == account.id and subject and message['subject'] in (subject, 'Re: ' + subject))
            options['reply_to'] = uid
        if attachments:
            options['attachments'] = attachments
        receipt = account.client().send(message, confirmed=True, **options)
        check(receipt and receipt.get('id'))
        return True


class MorePages(Exception):
    """Internal signal. Never send account identifiers with progress."""


class ManagedBridge(Bridge):
    def __init__(self, settings):
        self.connections = Connections(**settings)
        self.accounts, self.ids, self.loaded = {}, {}, {}
        self.prepared = set()
        self.reconcile = False
        self.headers = {}

    def sync(self):
        try:
            return super().sync()
        except MorePages as more:
            return more.args[0]
        except Exception:
            self.prepared.clear()
            self.headers.clear()
            raise

    def prepare(self, pool, fresh):
        # Prepare Gmail before starting IMAP. A long scan never forces a
        # second complete IMAP download for each metadata slice.
        google = [a for a in fresh.values() if a.cache]
        self.prepared.intersection_update(google)
        jobs = [(a, pool.submit(a.advance)) for a in google if a not in self.prepared]
        progress = []
        for account, job in jobs:
            try:
                pending = job.result()
                if pending is None:
                    self.prepared.add(account)
                else:
                    progress.append(pending)
            except Exception as error:
                # A revoked/early-expired access token needs a fresh check on
                # the next scan. Never resubmit an interrupted operation.
                if isinstance(error, gmail.GmailError) and error.status == 401:
                    account._grant = replace(account._grant, expires_at=0)
                self.connections.failed.add(account.id)
        check(not self.connections.failed)
        if progress:
            self.reconcile = True
            scanned = sum(len(a.cache.messages) for a in self.prepared) + sum(n for n, _ in progress)
            raise MorePages(dict(pending=True, scanned=scanned,
                                 waitMs=int(min(wait for _, wait in progress)*1000)))
        self.prepared.clear()
        if self.reconcile:
            # Catch label changes and arrivals during a long cold scan before
            # publishing, even if the scan spanned several refresh requests.
            self.reconcile = False
            raise MorePages(dict(pending=True, scanned=sum(len(a.cache.messages) for a in google), waitMs=0))

    def sources(self):
        manager = self.connections
        records = manager.records()
        check(records)
        fresh, errors = {}, set()
        for uid, row in records.items():
            try:
                client, doc, grant = manager.session(row)
                current = self.loaded.get(uid)
                if not current or current._client is not client:
                    current = Account(row['provider'], row['address'], client, row['allowSend'], doc, grant)
                    current.id = current.info['id'] = uid
                    current.rotated = manager.rotated
                fresh[uid] = current
            except Exception:
                errors.add(uid)
        self.loaded = fresh
        manager.failed = errors
        check(not errors)
        # Keep independent accounts inside their own quota windows. Publish one
        # complete snapshot, retaining the previous map if any source fails.
        with ThreadPoolExecutor(max_workers=7) as pool:
            self.prepare(pool, fresh)
            jobs = [(a, pool.submit(a.client().scan_headers)) for a in fresh.values()
                    if not a.cache and a not in self.headers]
            partial = []
            for account, job in jobs:
                try:
                    result = job.result()
                    if type(result) is int:
                        partial.append(result)
                    else:
                        check(isinstance(result, dict))
                        self.headers[account] = result
                except Exception:
                    manager.failed.add(account.id)
            check(not manager.failed)
            if partial:
                scanned = sum(partial) + sum(len(r) for r in self.headers.values())
                scanned += sum(len(a.cache.messages) for a in fresh.values() if a.cache)
                raise MorePages(dict(pending=True, scanned=scanned, waitMs=0))
            for account in fresh.values():
                manager.failed.add(account.id)
                yield account, account.cache.messages if account.cache else self.headers[account]
                manager.failed.discard(account.id)
        self.headers.clear()
        self.accounts = fresh

    def handle(self, request):
        action = request['action']
        if action not in ('sync', 'read', 'send'):
            result = self.connections.manage(request)
            if action in ('callback', 'icloud', 'imap', 'disconnect'):
                uid = request['id'] if action == 'disconnect' else result['id']
                self.accounts.pop(uid, None)
                self.loaded.pop(uid, None)
                self.prepared.clear()
                self.headers.clear()
            return result
        if action != 'sync':
            uid = request['account']['id']
            record = self.connections.records().get(uid)
            check(record and uid not in self.connections.failed and uid in self.accounts and
                  record == self.connections.sessions[uid][0] and
                  self.accounts[uid]._client is self.connections.sessions[uid][1][0])
        return super().handle(request)


def prompt(tty, label, default='', *, hidden=False):
    if hidden:
        saved = termios.tcgetattr(tty)
        quiet = saved.copy()
        quiet[3] &= ~termios.ECHO
        termios.tcsetattr(tty, termios.TCSAFLUSH, quiet)
    try:
        tty.write(label + (f' [{default}]' if default else '') + ' > ')
        tty.flush()
        answer = tty.readline()
    finally:
        if hidden:
            termios.tcsetattr(tty, termios.TCSAFLUSH, saved)
            tty.write('\n')
    check(answer)
    return answer.strip() or default


def setup(tty):
    accounts = []
    while True:
        choice = prompt(tty, 'Connect Google (g) or IMAP (i)').lower()
        check(choice in ('g', 'i'))
        address = prompt(tty, 'Primary email address')
        check(re.fullmatch(r'[^@\s<>]+@[^@\s<>]+', address) and len(address) <= 254)
        check(all(account.info['address'].casefold() != address.casefold() for account in accounts))
        send = prompt(tty, 'Enable sending with confirmation for each message? (y/n)', 'n').lower() == 'y'
        if choice == 'g':
            path = Path(prompt(tty, 'Path to Google Desktop client JSON')).expanduser()
            document = json.loads(path.read_bytes())
            grant = google_auth.authorize(document, allow_send=send)
            client = gmail.Gmail(grant.access_token, address)
            account = Account('Google', address, client, send, document, grant)
        else:
            options = dict(imap_host=prompt(tty, 'IMAP server'),
                           imap_port=int(prompt(tty, 'IMAP TLS port', '993')),
                           imap_user=prompt(tty, 'IMAP login', address))
            if send:
                options.update(smtp_host=prompt(tty, 'SMTP server'),
                               smtp_port=int(prompt(tty, 'SMTP port', '465')),
                               smtp_tls=prompt(tty, 'SMTP TLS mode (ssl/starttls)', 'ssl'),
                               smtp_user=prompt(tty, 'SMTP login', address))
            password = prompt(tty, 'App password', hidden=True)
            client = standard_mail.StandardMail(address=address, password=password, **options)
            account = Account('IMAP', address, client, send)
        check(client.profile()['emailAddress'] == address)
        accounts.append(account)
        if prompt(tty, 'Add another account? (y/n)', 'n').lower() != 'y':
            return Bridge(accounts)


def serve(bridge, source, sink):
    for line in source:
        try:
            value = bridge.handle(json.loads(line))
            response = json.dumps(dict(ok=True, value=value), allow_nan=False)
        except Exception:
            response = '{"ok":false}'
        sink.write(response + '\n')
        sink.flush()


def main():
    if sys.argv[1:] == ['--managed']:
        config = json.loads(sys.stdin.readline())
        check(config['action'] == 'configure')
        bridge = ManagedBridge(config['settings'])
        serve(bridge, sys.stdin, sys.stdout)
        return 0
    check(len(sys.argv) == 1)
    # A terminal is not seekable, so use an unbuffered bidirectional stream.
    with io.TextIOWrapper(io.FileIO('/dev/tty', 'r+'), encoding='utf-8', write_through=True) as tty:
        try:
            check(os.tcgetpgrp(tty.fileno()) == os.getpgrp())
            bridge = setup(tty)
            tty.write('Connected. Dayfold keeps access in memory until this process exits.\n')
        except Exception:
            tty.write('Connection failed. Check the account, permissions and provider settings.\n')
            return 1
    serve(bridge, sys.stdin, sys.stdout)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (KeyboardInterrupt, Exception):
        sys.exit(1)
