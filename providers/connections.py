"""In-app enrollment and reconnect. Only local, unpinned installs accept custom mail hosts."""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat
from threading import Lock
from urllib.parse import parse_qs, urlsplit

from . import gmail, google_auth, public_mail, standard_mail
from .vault import Vault


def check(condition):
    if not condition:
        raise ValueError('Invalid connection settings')


def account_id(provider, address):
    # Preserve public IMAP account keys when switching to the iCloud preset.
    label = 'IMAP' if provider == 'iCloud' else provider
    return sha256(json.dumps([label, address.casefold()]).encode()).hexdigest()[:32]


def address_for(provider, address):
    check(provider in ('Google', 'iCloud', 'IMAP') and isinstance(address, str))
    check(gmail._address(address))
    if provider == 'iCloud':
        check(address.rsplit('@', 1)[1].lower() in ('icloud.com', 'me.com', 'mac.com'))
    return address.casefold()


def private_root(root):
    info = root.lstat()
    check(root.is_absolute() and root.resolve() == root and stat.S_ISDIR(info.st_mode))
    check(info.st_uid == os.getuid() and not info.st_mode & 0o077)


def document_at(root, redirect):
    private_root(root)
    path = root / 'google-client.json'
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as source:
        info = os.fstat(fd)
        check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.getuid())
        check(not info.st_mode & 0o077 and info.st_size <= 65536)
        document = json.loads(source.read(65537))
    return document, google_auth.configured_client(document, redirect)


def icloud_client(record):
    address = record['address']
    submission = dict(smtp_host='smtp.mail.me.com', smtp_port=587,
                      smtp_user=address, smtp_tls='starttls') if record['allowSend'] else {}
    return standard_mail.StandardMail(address=address, password=record['password'],
                                     imap_host='imap.mail.me.com', imap_port=993,
                                     imap_user=address, **submission)


class Connections:
    def __init__(self, root, origin, allowed=None):
        self.root = Path(root)
        private_root(self.root)
        check(re.fullmatch(r'(?:https://[a-zA-Z0-9.-]+(?::[1-9][0-9]{0,4})?|'
                           r'http://127\.0\.0\.1:[1-9][0-9]{0,4})', origin))
        check(urlsplit(origin).port != 0)
        self.redirect = origin + '/oauth/google/callback'
        self.imap_ready = allowed is None and origin.startswith('http://127.0.0.1:')
        self.vault = Vault(self.root, origin)
        self.allowed, self.pending, self.sessions = {}, {}, {}
        self.failed = set()
        self._rotation = Lock()
        if allowed is not None:
            check(isinstance(allowed, list) and 0 < len(allowed) <= 100)
            for row in allowed:
                address, provider, uid = row['address'], row['provider'], row['id']
                check(provider in ('Google', 'iCloud'))
                identity = address_for(provider, address)
                check(identity not in self.allowed and re.fullmatch('[a-f0-9]{32}', uid))
                self.allowed[identity] = dict(id=uid, address=address, provider=provider)
            check(len({r['id'] for r in self.allowed.values()}) == len(allowed))

    def target(self, provider, address):
        check(provider != 'IMAP' or self.imap_ready)
        identity = address_for(provider, address)
        if self.allowed:
            pin = self.allowed.get(identity)
            check(pin and pin['provider'] == provider)
            return pin
        return dict(id=account_id(provider, identity), address=address, provider=provider)

    def records(self):
        records = self.vault.read()
        seen = set()
        for uid, record in records.items():
            target = self.target(record['provider'], record['address'])
            check(uid == target['id'] and all(record[k] == v for k, v in target.items()))
            check(type(record['allowSend']) is bool and record['address'].lower() not in seen)
            seen.add(record['address'].lower())
        return records

    def status(self):
        client_type = 'web' if self.redirect.startswith('https://') else 'desktop'
        try:
            doc, _ = document_at(self.root, self.redirect)
            client_type = 'web' if 'web' in doc else 'desktop'
            google_status = 'ready'
        except FileNotFoundError:
            google_status = 'missing'
        except Exception:
            google_status = 'invalid'
        try:
            records = self.records()
            ready = True
        except Exception:
            records, ready = {}, False
        rows = []
        for account in (self.allowed or records).values():
            uid = account['id']
            stored = records.get(uid)
            status = 'pending' if ready else 'locked'
            if stored:
                verified = uid in self.sessions and stored == self.sessions[uid][0]
                status = ('reconnect' if uid in self.failed else
                          'connected' if verified else 'saved')
            rows.append(dict(id=uid, address=account['address'], provider=account['provider'],
                             connected=status == 'connected', status=status,
                             allowSend=bool(stored and stored['allowSend'])))
        return dict(imapReady=self.imap_ready, googleReady=google_status == 'ready', googleStatus=google_status,
                    clientType=client_type, vaultReady=ready, redirectUri=self.redirect, accounts=rows)

    def start(self, data, peer):
        check(isinstance(peer, str) and 0 < len(peer) <= 256)
        target = self.target('Google', data['address'])
        self.records()
        document, _ = document_at(self.root, self.redirect)
        login = google_auth.begin(document, self.redirect, allow_send=data['allowSend'])
        self.pending = {p: flow for p, flow in self.pending.items() if not flow[0].expired}
        check(len(self.pending) < 32)
        state = parse_qs(urlsplit(login.url).query)['state'][0]
        self.pending[peer, state] = login, document, target
        return {'url': login.url}

    def finish(self, callback, peer):
        check(isinstance(callback, str) and len(callback) <= 16384)
        states = parse_qs(urlsplit(callback).query, max_num_fields=24, keep_blank_values=True)['state']
        check(len(states) == 1)
        login, document, target = self.pending.pop((peer, states[0]))
        current, _ = document_at(self.root, self.redirect)
        check(current == document)
        grant = login.exchange(callback)
        client = gmail.Gmail(grant.access_token, target['address'])
        check(client.profile()['emailAddress'] == target['address'])
        record = dict(target, allowSend=grant.allow_send, clientId=grant.client_id,
                      refresh=grant.refresh_token)
        return self.enroll(record, (client, document, grant))

    def cancel_peer(self, peer):
        check(isinstance(peer, str) and 0 < len(peer) <= 256)
        self.pending = {pair: flow for pair, flow in self.pending.items()
                        if pair[0] != peer and not flow[0].expired}
        return True

    def icloud(self, data):
        target = self.target('iCloud', data['address'])
        password = data['password']
        check(isinstance(password, str) and re.fullmatch(r'[a-zA-Z0-9]{4}(?:-[a-zA-Z0-9]{4}){3}', password))
        check(type(data['allowSend']) is bool)
        self.records()
        record = dict(target, allowSend=data['allowSend'], password=password)
        return self.check_mail(record, icloud_client(record))

    def imap(self, data):
        check(self.imap_ready)
        target = self.target('IMAP', data['address'])
        self.records()
        fields = ('imapHost', 'imapUser', 'password', 'allowSend')
        if data['allowSend']:
            fields += ('smtpHost', 'smtpUser', 'smtpPort')
        record = dict(target, **{key: data[key] for key in fields if key in data})
        client = standard_mail.StandardMail(**public_mail.settings(record))
        return self.check_mail(record, client)

    def check_mail(self, record, client):
        check(client.profile()['emailAddress'] == record['address'])
        if record['allowSend']:
            check(client.check_submission())
        return self.enroll(record, (client, None, None))

    def enroll(self, record, session):
        uid = record['id']
        rows = self.records()
        check(all(r['id'] == uid or r['address'].lower() != record['address'].lower() for r in rows.values()))
        self.vault.replace(rows, {**rows, uid: record})
        self.sessions[uid] = (record, session)
        self.failed.discard(uid)
        self.cancel(uid)
        return {'id': uid}

    def cancel(self, uid):
        self.pending = {p: flow for p, flow in self.pending.items() if flow[2]['id'] != uid}

    def disconnect(self, uid):
        self.cancel(uid)
        rows = self.records()
        check(uid in rows)
        self.vault.replace(rows, {k: v for k, v in rows.items() if k != uid})
        self.sessions.pop(uid, None)
        self.failed.discard(uid)
        return True

    def rotated(self, uid, grant, client):
        # Independent account scans can refresh concurrently.
        with self._rotation:
            self._rotated(uid, grant, client)

    def _rotated(self, uid, grant, client):
        old, (_, document, prior) = self.sessions[uid]
        check(prior.client_id == grant.client_id and prior.scopes == grant.scopes)
        if grant.refresh_token != old['refresh']:
            records = self.records()
            check(records.get(uid) == old)
            old = dict(old, refresh=grant.refresh_token)
            self.vault.replace(records, {**records, uid: old})
        self.sessions[uid] = (old, (client, document, grant))

    def session(self, record):
        uid = record['id']
        current = self.sessions.get(uid)
        if current and current[0] == record:
            return current[1]
        if record['provider'] == 'Google':
            document, client_id = document_at(self.root, self.redirect)
            check(client_id == record['clientId'])
            scopes = {google_auth.READ}
            if record['allowSend']:
                scopes.add(google_auth.SEND)
            grant = google_auth.Grant('', record['refresh'], 0, frozenset(scopes), client_id)
            grant = google_auth.refresh(document, grant)
            client = gmail.Gmail(grant.access_token, record['address'])
            check(client.profile()['emailAddress'] == record['address'])
            if grant.refresh_token != record['refresh']:
                records = self.records()
                check(records.get(uid) == record)
                record = dict(record, refresh=grant.refresh_token)
                self.vault.replace(records, {**records, uid: record})
            session = client, document, grant
        elif record['provider'] == 'IMAP':
            check(self.imap_ready)
            session = standard_mail.StandardMail(**public_mail.settings(record)), None, None
        else:
            session = icloud_client(record), None, None
        self.sessions[uid] = (record, session)
        return session

    def manage(self, request):
        action = request['action']
        if action == 'connections':
            return self.status()
        if action == 'google':
            return self.start(request, request['peer'])
        if action == 'cancel':
            return self.cancel_peer(request['peer'])
        if action == 'callback':
            return self.finish(request['callbackUrl'], request['peer'])
        if action == 'icloud':
            return self.icloud(request)
        if action == 'imap':
            return self.imap(request)
        if action == 'disconnect':
            return self.disconnect(request['id'])
        raise ValueError('Unknown account action')
