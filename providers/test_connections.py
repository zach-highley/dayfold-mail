"""TEST. Temporary roots, fabricated client documents and simulated providers only."""
import io
import json
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlencode, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import connect
from providers import google_auth, vault
from test_connect import provider as fake_client


def provider(address):
    client = fake_client(address)
    client.history.return_value = dict(history=[])
    client.scan_headers.side_effect = lambda: {
        uid: client.summary(uid) for ids in connect.pages(lambda: client, 100) for uid in ids}
    return client


ORIGIN = 'https://mail.example.test:4443'
REDIRECT = ORIGIN + '/oauth/google/callback'
DOC = {'web': {'client_id': 'TEST-client.apps.googleusercontent.com', 'client_secret': 'TEST-CLIENT',
               'redirect_uris': [REDIRECT]}}
PINS = [dict(id=f'{i:032x}', address=f'test{i}@example.test', provider='Google') for i in range(1, 7)]
ICLOUD = dict(id='e'*32, address='dayfold-test-only@icloud.com', provider='iCloud')
APPLE = dict(address=ICLOUD['address'], password='test-test-test-test', allowSend=False)


class Memory:
    value = None

    def read(self):
        return self.value

    def write(self, value):
        self.value = value


class TestConnections(unittest.TestCase):
    def replace(self, obj, key, **kwargs):
        swap = patch.object(obj, key, **kwargs)
        self.addCleanup(swap.stop)
        return swap.start()

    def setUp(self):
        self.replace(connect.gmail, 'HTTPSConnection', side_effect=AssertionError('No network'))
        self.replace(google_auth, 'HTTPSConnection', side_effect=AssertionError('No network'))
        self.replace(connect.standard_mail.imaplib, 'IMAP4_SSL', side_effect=AssertionError('No network'))
        self.replace(connect.standard_mail.smtplib, 'SMTP', side_effect=AssertionError('No network'))
        self.replace(connect.standard_mail.smtplib, 'SMTP_SSL', side_effect=AssertionError('No network'))
        self.memory = Memory()
        self.backend = self.replace(vault.Vault, '_backend', return_value=self.memory)
        self.gmail = self.replace(connect.gmail, 'Gmail', side_effect=lambda _, address: provider(address))
        self.imap = self.replace(connect.standard_mail, 'StandardMail',
                                 side_effect=lambda **kwargs: provider(kwargs['address']))
        self.transport = self.replace(google_auth, '_post', side_effect=self.issue)
        folder = tempfile.TemporaryDirectory(prefix='TEST-dayfold-')
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.path = self.root / 'google-client.json'
        self.settings = dict(root=str(self.root), origin=ORIGIN, allowed=PINS+[ICLOUD])
        self.restart()

    def restart(self):
        self.link = connect.ManagedBridge(self.settings)
        self.manager = self.link.connections

    def configure(self, doc=DOC):
        self.path.write_text(json.dumps(doc))
        self.path.chmod(0o600)

    def issue(self, fields):
        return dict(access_token='TEST-ACCESS', refresh_token='TEST-REFRESH',
                    scope=google_auth.READ, token_type='Bearer', expires_in=3600)

    def send(self, action, **kwargs):
        sink = io.StringIO()
        connect.serve(self.link, io.StringIO(json.dumps(dict(action=action, **kwargs))+'\n'), sink)
        for word in ('TEST-ACCESS', 'TEST-CLIENT', 'TEST-REFRESH', 'TEST-CODE', APPLE['password']):
            self.assertNotIn(word, sink.getvalue())
        return json.loads(sink.getvalue())

    def call(self, action, **kwargs):
        response = self.send(action, **kwargs)
        self.assertTrue(response['ok'], action)
        return response['value']

    def callback(self, address=PINS[0]['address'], peer='TEST-peer', allow=False):
        result = self.call('google', address=address, peer=peer, allowSend=allow)
        params = parse_qs(urlsplit(result['url']).query)
        self.assertEqual(params['code_challenge_method'], ['S256'])
        self.assertEqual(params['redirect_uri'], [self.manager.redirect])
        self.assertEqual(params['access_type'], ['offline'])
        query = urlencode(dict(state=params['state'][0], code='TEST-CODE'))
        return dict(callbackUrl=self.manager.redirect+'?'+query, peer=peer)

    def test_source_settings_reload_without_restart(self):
        status = self.call('connections')
        self.assertEqual((status['googleStatus'], status['clientType']), ('missing', 'web'))
        self.assertEqual(status['redirectUri'], REDIRECT)
        self.assertEqual([a['status'] for a in status['accounts']], ['pending']*7)
        self.configure({'installed': DOC['web']})
        self.assertEqual(self.call('connections')['googleStatus'], 'invalid')
        self.configure({'web': dict(DOC['web'], redirect_uris=['https://example.test/'])})
        self.assertFalse(self.call('connections')['googleReady'])
        self.configure()
        self.assertTrue(self.call('connections')['googleReady'])
        self.path.chmod(0o644)
        self.assertFalse(self.call('connections')['googleReady'])
        target = self.path.rename(self.root/'TEST-other')
        target.chmod(0o600)
        self.path.symlink_to(target)
        self.assertFalse(self.call('connections')['googleReady'])
        self.transport.assert_not_called()

    def test_desktop_configuration(self):
        self.settings.update(origin='http://127.0.0.1:8811', allowed=None)
        self.restart()
        self.configure({'installed': DOC['web']})
        self.assertEqual(self.call('connections')['clientType'], 'desktop')
        self.call('callback', **self.callback())

    def test_locked_store_blocks_provider_access(self):
        self.configure()
        self.backend.side_effect = RuntimeError('TEST-secret')
        self.assertFalse(self.call('connections')['vaultReady'])
        self.assertEqual(self.send('icloud', **APPLE), dict(ok=False))
        self.assertEqual(self.send('sync'), dict(ok=False))
        self.imap.assert_not_called()
        self.transport.assert_not_called()

    def test_scope_is_exact(self):
        self.configure()
        for address in ('other@example.test', ICLOUD['address']):
            self.assertFalse(self.send('google', address=address, peer='TEST', allowSend=False)['ok'])
        for change in (dict(address='other@icloud.com'), dict(address=PINS[0]['address']),
                       dict(allowSend=1), dict(password='ordinary-password')):
            self.assertFalse(self.send('icloud', **dict(APPLE, **change))['ok'])
        self.transport.assert_not_called()
        self.imap.assert_not_called()

    def test_device_bound_once_with_exact_redirect_and_fresh_state(self):
        self.configure()
        request = self.callback()
        self.assertFalse(self.send('callback', **dict(request, peer='OTHER'))['ok'])
        self.transport.assert_not_called()
        self.call('callback', **request)
        self.assertFalse(self.send('callback', **request)['ok'])
        request = self.callback()
        self.assertFalse(self.send('callback', **dict(request, callbackUrl=request['callbackUrl']+'&state=X'))['ok'])
        request = self.callback()
        with patch.object(time, 'monotonic', return_value=10**12):
            expired = self.send('callback', **request)
            self.assertFalse(expired['ok'])
        self.assertEqual(self.transport.call_count, 1)

    def test_same_peer_parallel_accounts_and_case_preservation(self):
        self.configure()
        first = self.callback(PINS[0]['address'].upper())
        second = self.callback(PINS[1]['address'])
        self.assertEqual(self.call('callback', **second)['id'], PINS[1]['id'])
        self.assertEqual(self.call('callback', **first)['id'], PINS[0]['id'])
        self.call('icloud', **dict(APPLE, address=APPLE['address'].upper()))
        self.assertEqual(self.call('sync')['accounts'], [PINS[1], PINS[0], ICLOUD])

    def test_cancel_only_the_initiating_peer(self):
        self.configure()
        first, second = self.callback(), self.callback(peer='SECOND')
        self.assertTrue(self.call('cancel', peer='TEST-peer'))
        self.assertFalse(self.send('callback', **first)['ok'])
        self.transport.assert_not_called()
        self.call('callback', **second)

    def test_early_expiry_refreshes_once_on_next_scan(self):
        self.configure()
        self.call('callback', **self.callback())
        self.call('sync')
        client = self.manager.sessions[PINS[0]['id']][1][0]
        client.profile.side_effect = connect.gmail.GmailError(status=401)
        self.assertEqual(self.send('sync'), {'ok': False})
        self.assertEqual(self.transport.call_count, 1)
        self.assertEqual(self.call('connections')['accounts'][0]['status'], 'reconnect')
        self.call('sync')
        self.assertEqual(self.transport.call_count, 2)
        self.assertEqual(self.call('connections')['accounts'][0]['status'], 'connected')

    def test_slices_complete_before_imap_and_reconcile_while_waiting(self):
        self.configure()
        self.call('callback', **self.callback())
        self.call('icloud', **APPLE)
        client = self.manager.sessions[PINS[0]['id']][1][0]
        imap = self.manager.sessions[ICLOUD['id']][1][0]
        with patch.object(connect.gmail_cache, 'SLICE', 1):
            self.assertEqual(self.call('sync'), dict(pending=True, scanned=1, waitMs=0))
            self.assertEqual(self.link.ids, {})
            imap.inbox.assert_not_called()
            client.profile.return_value['historyId'] = '2'
            client.history.return_value = dict(history=[dict(messages=[{'id':'TEST-1'}])])
            self.assertEqual(self.call('sync'), dict(pending=True, scanned=2, waitMs=0))
            self.assertEqual(len(self.call('sync')['items']), 4)
            self.assertEqual(client.summary.call_count, 3)
            self.assertEqual(imap.inbox.call_count, 2)

    def test_bad_grant_and_wrong_profile_never_saved(self):
        self.configure()
        self.assertFalse(self.send('callback', **self.callback(allow=True))['ok'])
        self.gmail.side_effect = lambda *_: provider('unexpected@example.test')
        self.assertFalse(self.send('callback', **self.callback())['ok'])
        self.assertIsNone(self.memory.value)

    def test_icloud_client_is_pinned(self):
        self.call('icloud', **APPLE)
        self.imap.assert_called_once_with(address=APPLE['address'], password=APPLE['password'],
                                          imap_host='imap.mail.me.com', imap_port=993,
                                          imap_user=APPLE['address'])
        self.assertEqual(self.call('sync')['senders'], [])
        client = provider(APPLE['address'])
        self.imap.side_effect = lambda **kwargs: client
        self.call('icloud', **dict(APPLE, allowSend=True))
        options = self.imap.call_args.kwargs
        self.assertEqual((options['smtp_host'], options['smtp_port'], options['smtp_tls']),
                         ('smtp.mail.me.com', 587, 'starttls'))
        client.check_submission.assert_called_once()
        client.send.assert_not_called()
        self.assertEqual(self.call('sync')['senders'], [ICLOUD['id']])

    def test_generic_imap_only_unpinned_local_and_private_settings(self):
        data = dict(allowSend=True, imapHost='imap.example.test', smtpHost='smtp.example.test',
                    smtpPort=587, address=PINS[0]['address'], password='TEST-password')
        for origin, pins in ((ORIGIN, None), ('http://127.0.0.1:8811', PINS), (ORIGIN, PINS)):
            self.settings.update(origin=origin, allowed=pins)
            self.restart()
            self.assertFalse(self.call('connections')['imapReady'])
            self.assertFalse(self.send('imap', **data)['ok'])
        self.imap.assert_not_called()
        self.settings.update(origin='http://127.0.0.1:8811', allowed=None)
        self.restart()
        self.assertTrue(self.call('connections')['imapReady'])
        for changes in (dict(smtpPort=25), dict(smtpPort='587'), dict(imapHost='localhost')):
            self.assertFalse(self.send('imap', **dict(data, **changes))['ok'])
        self.imap.assert_not_called()
        uid = self.call('imap', **data)['id']
        self.assertEqual(uid, connect.key('IMAP', data['address']))
        opts = self.imap.call_args.kwargs
        self.assertEqual((opts['imap_user'], opts['smtp_user']), (data['address'],)*2)
        self.assertTrue(opts['public_hosts'])
        self.assertEqual(opts['smtp_tls'], 'starttls')
        result = self.call('sync')
        self.assertEqual(result['senders'], [uid])
        self.assertEqual(result['accounts'][0]['provider'], 'IMAP')
        self.restart()
        self.assertEqual(self.call('sync')['items'], result['items'])
        for word in ('TEST-password', 'imap.example.test', 'smtp.example.test'):
            self.assertNotIn(word, json.dumps(self.call('connections')))

    def test_generic_read_only_needs_no_smtp(self):
        self.settings.update(origin='http://127.0.0.1:8811', allowed=None)
        self.restart()
        self.call('imap', allowSend=False, imapHost='host.example.test',
                  address=PINS[0]['address'], password='TEST-password')
        self.assertNotIn('smtp_host', self.imap.call_args.kwargs)
        self.assertEqual(self.call('sync')['senders'], [])

    def test_first_connection_and_durable_seven(self):
        self.configure()
        for index, pin in enumerate(PINS):
            self.assertEqual(self.call('callback', **self.callback(pin['address'])), {'id': pin['id']})
            if not index:
                self.assertEqual(self.call('sync')['accounts'], [pin])
        self.call('icloud', **APPLE)
        snapshot = self.call('sync')
        self.assertEqual(snapshot['accounts'], PINS+[ICLOUD])
        self.assertNotIn('TEST-ACCESS', self.memory.value)
        self.assertNotIn('TEST-CLIENT', self.memory.value)
        self.restart()
        self.assertEqual([a['status'] for a in self.call('connections')['accounts']], ['saved']*7)
        self.assertFalse(any(a['connected'] for a in self.call('connections')['accounts']))
        self.assertEqual(self.transport.call_count, 6)
        repeated = self.call('sync')
        self.assertEqual(self.transport.call_count, 12)
        self.assertEqual(repeated['items'], snapshot['items'])
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_disconnect_revokes_local_access_and_pending_callback(self):
        self.configure()
        uid = self.call('callback', **self.callback())['id']
        row = self.call('sync')['items'][0]
        stale = self.callback()
        self.assertTrue(self.call('disconnect', id=uid))
        self.assertFalse(self.send('read', account=PINS[0], item=row)['ok'])
        self.assertFalse(self.send('callback', **stale)['ok'])
        self.assertIsNone(self.memory.value)

    def test_refresh_rotation_and_failure_preserve_other_accounts(self):
        self.configure()
        self.call('callback', **self.callback())
        self.call('icloud', **APPLE)
        self.restart()
        self.transport.side_effect = lambda fields: dict(self.issue(fields), refresh_token='TEST-ROTATED')
        snapshot = self.call('sync')
        self.assertIn('TEST-ROTATED', self.memory.value)
        bad = self.link.accounts[PINS[0]['id']]
        bad._client.profile.side_effect = ValueError('TEST-secret')
        self.assertEqual(self.send('sync'), dict(ok=False))
        status = self.call('connections')
        self.assertEqual(status['accounts'][0]['status'], 'reconnect')
        self.assertEqual(status['accounts'][-1]['status'], 'connected')
        self.call('read', account=ICLOUD, item=snapshot['items'][-1])


if __name__ == '__main__':
    unittest.main()
