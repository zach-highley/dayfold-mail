"""Google OAuth for a local Desktop client or an operator-configured HTTPS web client.

Pass the parsed Desktop client document, including its top-level installed key.
Call authorize only in response to a user choosing to connect an account.

    grant = authorize(client_document)
    # Check Gmail users.getProfile before binding this grant to an account.
    renewed = refresh(client_document, grant)

To integrate with an existing loopback or HTTPS listener, disable request logging and
forward exactly one full callback URL to the matching in-memory login.

    login = begin(client_document, callback_uri, allow_send=True)
    launch_system_browser(login.url)
    grant = login.exchange(receive_callback())

Request send access only on explicit opt-in. The application still needs user
confirmation for each message and must check the account before sending.
Keep grants private and separate per account. Never log callbacks or grants.
See https://developers.google.com/identity/protocols/oauth2/native-app
and https://developers.google.com/identity/protocols/oauth2/web-server
"""
from base64 import urlsafe_b64encode
from dataclasses import dataclass
from hashlib import sha256
from http.client import HTTPSConnection
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import re
import secrets
from threading import Lock
import time
from urllib.parse import parse_qs, urlencode, urlsplit
import webbrowser

READ = 'https://www.googleapis.com/auth/gmail.readonly'
SEND = 'https://www.googleapis.com/auth/gmail.send'
AUTH = 'https://accounts.google.com/o/oauth2/v2/auth'
LIFETIME = 300


class GoogleAuthError(Exception):
    """An authorization failed. Messages exclude provider data and credentials."""


def _require(condition):
    if not condition:
        raise GoogleAuthError('Invalid or expired Google authorization.')


def _value(value):
    _require(isinstance(value, str) and re.fullmatch(r'[!-~]{1,16384}', value))
    return value


def _client(document):
    _require(isinstance(document, dict) and ('installed' in document) != ('web' in document))
    installed = document.get('web', document.get('installed'))
    _require(isinstance(installed, dict))
    if 'web' in document:
        _require('client_secret' in installed)
    client_id = _value(installed.get('client_id'))
    _require(re.fullmatch(r'[A-Za-z0-9_-]+\.apps\.googleusercontent\.com', client_id))
    fields = {'client_id': client_id}
    if 'client_secret' in installed:
        fields['client_secret'] = _value(installed['client_secret'])
    return fields


@dataclass(frozen=True, repr=False)
class Grant:
    access_token: str
    refresh_token: str
    expires_at: int
    scopes: frozenset
    client_id: str

    @property
    def allow_send(self):
        return SEND in self.scopes


def _post(fields):
    # Fixed HTTPS destination, no proxy environment, redirects or retries.
    conn = HTTPSConnection('oauth2.googleapis.com', timeout=15)
    try:
        conn.request('POST', '/token', body=urlencode(fields),
                     headers={'Content-Type': 'application/x-www-form-urlencoded'})
        response = conn.getresponse()
        _require(response.status == 200)
        body = response.read(65537)
        _require(len(body) <= 65536)
        return json.loads(body)
    finally:
        conn.close()


def _issue(fields, expected):
    start = int(time.time())
    try:
        data = _post(fields)
    except Exception:
        raise GoogleAuthError('Google token exchange failed.') from None
    _require(isinstance(data, dict) and data.get('token_type') == 'Bearer')
    _require(isinstance(data.get('scope'), str))
    _require(sorted(data['scope'].split()) == sorted(expected))
    seconds = data.get('expires_in')
    _require(type(seconds) is int and seconds > 0 and start + seconds > time.time())
    return Grant(_value(data.get('access_token')),
                 _value(data.get('refresh_token', fields.get('refresh_token'))),
                 start + seconds, expected, fields['client_id'])


def configured_client(document, redirect_uri):
    """Require the operator-selected redirect. Never trust discovered provider URLs."""
    client = _client(document)
    _require(isinstance(redirect_uri, str))
    local = re.fullmatch(r'http://127\.0\.0\.1:[1-9][0-9]{0,4}/[a-zA-Z0-9_/-]*', redirect_uri)
    web = re.fullmatch(r'https://[a-zA-Z0-9.-]+(?::[1-9][0-9]{0,4})?/[a-zA-Z0-9_/-]*', redirect_uri)
    try:
        port = urlsplit(redirect_uri).port
    except ValueError:
        raise GoogleAuthError('Invalid callback port.') from None
    if 'web' in document:
        redirects = document['web'].get('redirect_uris')
        _require((web or local) and isinstance(redirects, list) and redirect_uri in redirects)
    else:
        _require(local and port >= 1024)
    return client['client_id']


def refresh(installed, grant):
    """Refresh only the supplied grant. Retain the returned grant if rotated."""
    client = _client(installed)
    _require(isinstance(grant, Grant) and grant.client_id == client['client_id'])
    _require(isinstance(grant.scopes, frozenset) and grant.scopes in ({READ}, {READ, SEND}))
    return _issue(dict(client, grant_type='refresh_token',
                       refresh_token=_value(grant.refresh_token)), grant.scopes)


class Login:
    """Single-use login, scoped to one callback and one browser flow."""

    def __init__(self, installed, redirect_uri, *, allow_send=False):
        _require(type(allow_send) is bool)
        configured_client(installed, redirect_uri)
        self._client = _client(installed)
        self._uri = redirect_uri
        self._scopes = frozenset((READ, SEND) if allow_send else (READ,))
        self._state = secrets.token_urlsafe(32)
        self._verifier = secrets.token_urlsafe(64)
        challenge = urlsafe_b64encode(sha256(self._verifier.encode()).digest()).decode().rstrip('=')
        self._until = time.monotonic() + LIFETIME
        self._lock = Lock()
        self.url = AUTH + '?' + urlencode(dict(
            client_id=self._client['client_id'], redirect_uri=self._uri, response_type='code',
            scope=' '.join(sorted(self._scopes)), state=self._state, access_type='offline',
            prompt='select_account consent', code_challenge=challenge, code_challenge_method='S256'))

    @property
    def expired(self):
        return time.monotonic() >= self._until

    def exchange(self, callback_url):
        # Consume even a denied or malformed callback. Retries need fresh state.
        with self._lock:
            state, verifier = self._state, self._verifier
            self._state = self._verifier = None
        _require(state and time.monotonic() < self._until)
        _require(isinstance(callback_url, str) and len(callback_url) <= 16384)
        base, _, query = callback_url.partition('?')
        _require(base == self._uri and '#' not in query)
        try:
            args = parse_qs(query, keep_blank_values=True, strict_parsing=True,
                            max_num_fields=24, errors='strict')
        except ValueError:
            raise GoogleAuthError('Malformed Google callback.') from None
        _require(all(len(values) == 1 for values in args.values()))
        _require('state' in args and secrets.compare_digest(
            state.encode(), args['state'][0].encode()))
        _require('error' not in args and 'code' in args)
        _require(args.get('iss', ['https://accounts.google.com']) == ['https://accounts.google.com'])
        return _issue(dict(self._client, grant_type='authorization_code', redirect_uri=self._uri,
                           code=_value(args['code'][0]), code_verifier=verifier), self._scopes)


def begin(installed, redirect_uri, *, allow_send=False):
    """Start an independent flow. The caller owns the callback listener."""
    return Login(installed, redirect_uri, allow_send=allow_send)


class _Listener(HTTPServer):
    callback = None

    def get_request(self):
        sock, peer = super().get_request()
        sock.settimeout(4)
        return sock, peer

    def handle_error(self, request, client_address):
        # HTTPServer's default error handler writes tracebacks to stderr.
        pass


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        host = '127.0.0.1:' + str(self.server.server_port)
        valid = self.headers.get_all('Host') == [host] and self.path.startswith('/?')
        if valid:
            self.server.callback = 'http://' + host + self.path
        self.send_response(200 if valid else 400)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self.end_headers()
        self.wfile.write(b'Return to Dayfold to check the result.')


def authorize(installed, *, allow_send=False):
    """Open the system browser and wait for one callback on a private port."""
    _require(isinstance(installed, dict) and 'installed' in installed)
    with _Listener(('127.0.0.1', 0), _Handler) as listener:
        uri = f'http://127.0.0.1:{listener.server_port}/'
        login = begin(installed, uri, allow_send=allow_send)
        if not webbrowser.open(login.url):
            raise GoogleAuthError('Could not open the system browser.')
        while listener.callback is None:
            listener.timeout = login._until - time.monotonic()
            if listener.timeout <= 0:
                raise GoogleAuthError('Google sign-in timed out.')
            listener.handle_request()
    return login.exchange(listener.callback)
