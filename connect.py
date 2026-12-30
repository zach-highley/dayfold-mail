"""Dayfold provider bridge. Run as a child of the local server with a controlling terminal.

Only JSON lines cross the server pipes. The terminal wizard is deliberately
separate. Accounts, provider IDs, app passwords and OAuth grants live in memory
for this process only. A send requires both terminal opt-in and UI confirmation.
"""
from base64 import b64encode
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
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
from providers import gmail, google_auth, standard_mail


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
        page = client.inbox(page_token=token, limit=limit)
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
        self._history, self._cache = None, {}

    def client(self):
        if self._grant and self._grant.expires_at <= time.time() + 120:
            grant = google_auth.refresh(self._document, self._grant)
            client = gmail.Gmail(grant.access_token, self.info['address'])
            client.profile()
            self._client, self._grant = client, grant
        return self._client

    def unchanged(self, client):
        if not self._history:
            return {}
        changed, tokens, token = set(), set(), None
        try:
            while True:
                page = client.history(self._history, page_token=token)
                for event in page['history']:
                    changed.update(row['id'] for row in event['messages'])
                token = page.get('nextPageToken')
                if token is None:
                    break
                check(token and token not in tokens)
                tokens.add(token)
        except gmail.GmailError as exc:
            if exc.status == 404:
                return {}
            raise
        return {k: v for k, v in self._cache.items() if k not in changed}

    def summaries(self):
        client = self.client()
        profile = client.profile()
        check(profile['emailAddress'] == self.info['address'])
        cursor = profile.get('historyId') if self._grant else None
        cached = self.unchanged(client)
        output = {}
        with ThreadPoolExecutor(max_workers=4) as pool:
            for ids in pages(client, 500 if self._grant else 100):
                current = self.client()
                needed = [uid for uid in ids if uid not in cached]
                fetch = pool.map if self._grant else map
                for uid, row in zip(needed, fetch(current.summary, needed)):
                    check(row['id'] == uid)
                    cached[uid] = row
                for uid in ids:
                    check(uid not in output)
                    output[uid] = cached[uid]
        if cursor:
            self._cache, self._history = output, cursor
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
    return dict(text=data['text'], replyTo=clean(reply), attachments=[
        dict(part=str(i), name=filename(entry), size=entry['size'])
        for i, entry in enumerate(attachments, 1)])


class Bridge:
    def __init__(self, accounts):
        self.accounts = {a.id: a for a in accounts}
        check(accounts and len(self.accounts) == len(accounts))
        self.ids = {}

    def sync(self):
        ids, rows = {}, []
        start = int(time.time())
        for account in self.accounts.values():
            summaries = account.summaries()
            threads = Counter(s.get('threadId') for s in summaries.values())
            for uid, summary in summaries.items():
                row = item(account.id, summary, start)
                if account.info['provider'] != 'Google' or threads[summary.get('threadId')] != 1:
                    row['routine'] = False
                check(row['id'] not in ids)
                ids[row['id']] = (account.id, uid)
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
            owner, uid = self.ids[request['item']['id']]
            check(owner == account.id)
            return read(account.client(), uid, request.get('part', ''))
        check(action == 'send' and account.allow_send and request.get('confirmed') is True)
        message = request['message']
        check(message['from'] == account.info['address'])
        receipt = account.client().send(message, confirmed=True)
        check(receipt and receipt.get('id'))
        return True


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
