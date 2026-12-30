"""TEST only. In-memory callbacks and a stub HTTPS endpoint. No browser, sockets or accounts."""
from base64 import urlsafe_b64encode
from hashlib import sha256
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlencode, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
import google_auth as google

CLIENT = {'installed': {'client_id': 'test.apps.googleusercontent.com',
                        'client_secret': 'TEST-secret', 'token_uri': 'https://example.test'}}
URI = 'http://127.0.0.1:54545/'
RESPONSE = dict(scope=google.READ, token_type='Bearer', expires_in=3600,
                access_token='TEST-access', refresh_token='TEST-refresh')


def parameters(login):
    return {k: v[0] for k, v in parse_qs(urlsplit(login.url).query).items()}


def callback(login, **changes):
    query = dict(state=parameters(login)['state'], code='TEST-code')
    query.update(changes)
    return URI + '?' + urlencode(query)


class TestLogin(unittest.TestCase):
    def setUp(self):
        transport = patch.object(google, 'HTTPSConnection')
        self.connect = transport.start()
        self.addCleanup(transport.stop)
        self.connection = self.connect.return_value
        self.response = self.connection.getresponse.return_value
        self.response.status = 200
        self.response.read.return_value = json.dumps(RESPONSE).encode()

    def request(self):
        self.connect.assert_called_with('oauth2.googleapis.com', timeout=15)
        args, kwargs = self.connection.request.call_args
        self.assertEqual(args, ('POST', '/token'))
        return {k: v[0] for k, v in parse_qs(kwargs['body']).items()}

    def test_pkce_and_single_use(self):
        login = google.begin(CLIENT, URI)
        query = parameters(login)
        self.assertEqual(query['scope'], google.READ)
        self.assertEqual(query['code_challenge_method'], 'S256')
        self.assertEqual(query['redirect_uri'], URI)
        self.assertNotIn('TEST-secret', login.url)
        grant = login.exchange(callback(login))
        request = self.request()
        challenge = urlsafe_b64encode(sha256(request['code_verifier'].encode()).digest())
        self.assertEqual(challenge.decode().rstrip('='), query['code_challenge'])
        self.assertNotIn('TEST-', repr(grant))
        self.assertFalse(grant.allow_send)
        with self.assertRaises(google.GoogleAuthError):
            login.exchange(callback(login))
        self.assertEqual(self.connect.call_count, 1)

    def test_independent_flows(self):
        first, second = google.begin(CLIENT, URI), google.begin(CLIENT, URI, allow_send=True)
        self.assertNotEqual(parameters(first)['state'], parameters(second)['state'])
        self.assertNotEqual(parameters(first)['code_challenge'], parameters(second)['code_challenge'])
        with self.assertRaises(google.GoogleAuthError):
            first.exchange(callback(second))
        self.connect.assert_not_called()
        self.response.read.return_value = json.dumps(dict(RESPONSE, scope=google.SEND+' '+google.READ)).encode()
        self.assertTrue(second.exchange(callback(second)).allow_send)

    def test_wrong_authority_invalid_state_and_denial(self):
        for change in (lambda u: u.replace('127.0.0.1', 'localhost'),
                       lambda u: u.replace('54545', '54546'), lambda u: u + '&state=other',
                       lambda u: u + '&code=extra', lambda u: u + '&error=access_denied',
                       lambda u: u + '#extra'):
            login = google.begin(CLIENT, URI)
            with self.assertRaises(google.GoogleAuthError):
                login.exchange(change(callback(login)))
            with self.assertRaises(google.GoogleAuthError):
                login.exchange(callback(login))
        self.connect.assert_not_called()

    def test_expired_login(self):
        login = google.begin(CLIENT, URI)
        with patch.object(google.time, 'monotonic', return_value=login._until):
            with self.assertRaises(google.GoogleAuthError):
                login.exchange(callback(login))
        self.connect.assert_not_called()

    def test_invalid_loopback_or_client(self):
        for bad in ('http://localhost:4000/', 'http://127.0.0.1:90000/', 'http://127.0.0.1:80/',
                    'http://127.0.0.1:4000/#fragment', 'https://example.test/'):
            with self.assertRaises(google.GoogleAuthError):
                google.begin(CLIENT, bad)
        with self.assertRaises(google.GoogleAuthError):
            google.begin({'web': CLIENT['installed']}, URI)
        self.connect.assert_not_called()

    def test_exact_grant(self):
        for changes in (dict(scope=''), dict(scope=google.SEND), dict(scope=google.READ+' '+google.SEND),
                        dict(scope=google.READ+' extra'), dict(token_type='other'),
                        dict(access_token=None), dict(expires_in=0), dict(refresh_token='')):
            login = google.begin(CLIENT, URI)
            self.response.read.return_value = json.dumps(dict(RESPONSE, **changes)).encode()
            with self.assertRaises(google.GoogleAuthError):
                login.exchange(callback(login))

    def test_refresh_and_rotation(self):
        login = google.begin(CLIENT, URI)
        grant = login.exchange(callback(login))
        reply = dict(RESPONSE, access_token='TEST-next')
        del reply['refresh_token']
        self.response.read.return_value = json.dumps(reply).encode()
        renewed = google.refresh(CLIENT, grant)
        self.assertEqual(renewed.refresh_token, grant.refresh_token)
        self.assertEqual(renewed.access_token, 'TEST-next')
        self.assertEqual(self.request()['refresh_token'], grant.refresh_token)
        self.response.read.return_value = json.dumps(dict(reply, refresh_token='TEST-rotated')).encode()
        self.assertEqual(google.refresh(CLIENT, renewed).refresh_token, 'TEST-rotated')
        self.response.read.return_value = json.dumps(dict(reply, scope=google.READ+' '+google.SEND)).encode()
        with self.assertRaises(google.GoogleAuthError):
            google.refresh(CLIENT, grant)
        with self.assertRaises(google.GoogleAuthError):
            google.refresh({'installed': {'client_id': 'other.apps.googleusercontent.com'}}, grant)

    def test_no_redirect_followed(self):
        login = google.begin(CLIENT, URI)
        self.response.status = 307
        with self.assertRaises(google.GoogleAuthError):
            login.exchange(callback(login))
        self.assertEqual(self.connection.request.call_count, 1)
        self.response.read.assert_not_called()

    def test_browser_handoff(self):
        with patch.object(google, '_Listener') as constructor, patch.object(google.webbrowser, 'open') as launch:
            listener = constructor.return_value.__enter__.return_value
            listener.callback = None
            listener.server_port = 54545

            def receive():
                uri = launch.call_args.args[0]
                state = parse_qs(urlsplit(uri).query)['state'][0]
                listener.callback = URI + '?' + urlencode(dict(state=state, code='TEST-code'))

            listener.handle_request.side_effect = receive
            self.assertEqual(google.authorize(CLIENT).access_token, 'TEST-access')
            constructor.assert_called_once_with(('127.0.0.1', 0), google._Handler)


if __name__ == '__main__':
    unittest.main()
