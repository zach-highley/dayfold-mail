"""One synthetic mailbox for the DirectPhone system TEST. No delivery commands."""
import base64
import contextlib
import datetime
import socketserver
import sys
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'Standard'))
from test_standard import EHLO, FIELDS, HOST, certificates, expect, literal

LOGIN = b'A1 LOGIN "test@example.org" "testonly"'
AUTH = b'AUTH PLAIN ' + base64.b64encode(b'\x00test@example.org\x00testonly')
FETCH = b'A3 FETCH 1:1 (UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (' + FIELDS + b')] BODY.PEEK[TEXT]<0.2048>)'
READ = b'A3 UID FETCH 71 (UID BODY.PEEK[])'


class Mailbox:
    def __init__(self, nonce):
        now = datetime.datetime.now(datetime.timezone.utc)
        self.events = []
        self.instant = now.strftime('%d-%b-%Y %H:%M:%S +0000').encode('ascii')
        self.header = (f'From: Noah Reed <noah@example.org>\r\nSubject: TEST inbox {nonce}\r\n'
                       f'Message-ID: <review-{nonce}@example.org>\r\n'
                       'Content-Type: text/plain; charset=utf-8\r\n'
                       'Content-Transfer-Encoding: quoted-printable\r\n\r\n').encode()
        # Only the original contains the nonce body. A cached preview alone
        # cannot pass a reader assertion. Soft breaks keep the preview short.
        prefix = b'Please review the weekend trail plan.'
        breaks, pad = divmod(2048 - len(prefix), 3)
        self.preview = prefix + b' ' * pad + b'=\r\n' * breaks
        self.raw = (b'To: test@example.org\r\nDate: ' + self.instant + b'\r\nMIME-Version: 1.0\r\n' +
                    self.header + self.preview + f'\r\n\r\nTEST body {nonce}\r\n'.encode() +
                    b'We will meet beside the visitor center at nine.\r\n')

    def incoming(self, conn):
        conn.sendall(b'* OK TEST IMAP\r\n')
        expect(conn, LOGIN)
        if 'refused' not in self.events:
            self.events.append('refused')
            conn.sendall(b'A1 NO TEST refused once\r\n')
            return
        conn.sendall(b'A1 OK logged in\r\n')
        expect(conn, b'A2 EXAMINE INBOX')
        conn.sendall(b'* 1 EXISTS\r\n* OK [UIDVALIDITY 33] stable\r\nA2 OK [READ-ONLY] done\r\n')
        request = bytearray()
        while len(request) < 512:
            part = conn.recv(512)
            if not part:
                break
            request += part
            if request.endswith(b'\r\n'):
                break
        if request == FETCH + b'\r\n' and 'read' in self.events and 'dropped' not in self.events:
            # The first check after the relaunch loses its connection.
            self.events.append('dropped')
        elif request == FETCH + b'\r\n':
            self.events.append('preview')
            conn.sendall(b'* 1 FETCH (UID 71 FLAGS () INTERNALDATE "' + self.instant +
                         b'" BODY[HEADER.FIELDS (' + FIELDS + b')] ' + literal(self.header) +
                         b' BODY[TEXT]<0> ' + literal(self.preview) + b')\r\nA3 OK complete\r\n')
        elif request == READ + b'\r\n':
            self.events.append('read')
            conn.sendall(b'* 1 FETCH (UID 71 BODY[] ' + literal(self.raw) + b')\r\nA3 OK complete\r\n')
        else:
            raise ValueError('unexpected TEST command')

    def outgoing(self, conn):
        conn.sendall(b'220 TEST\r\n')
        expect(conn, EHLO)
        conn.sendall(b'250-TEST\r\n250-AUTH PLAIN LOGIN\r\n250 SIZE 28311552\r\n')
        expect(conn, AUTH)
        conn.sendall(b'235 OK\r\n')
        expect(conn, b'QUIT')
        self.events.append('quit')
        conn.sendall(b'221 Bye\r\n')

    def passed(self):
        return (self.events[:3] == ['refused', 'preview', 'quit']
                and self.events.count('quit') == 1 and self.events.count('read') >= 2
                and self.events.count('dropped') == 1 and self.events[-1] != 'dropped'
                and 'preview' in self.events[self.events.index('dropped'):]
                and all(event in ('preview', 'read', 'dropped') for event in self.events[3:]))


@contextlib.contextmanager
def service(root, mailbox):
    context = certificates(root)

    class Handler(socketserver.BaseRequestHandler):
        def handle(self):
            try:
                self.request.settimeout(20)
                with context.wrap_socket(self.request, server_side=True) as conn:
                    self.server.dialogue(conn)
            except Exception as error:
                # Only fixed event labels and the error type enter diagnostics.
                mailbox.events.append('error-' + type(error).__name__)

    with contextlib.ExitStack() as stack:
        ports = []
        for dialogue in [mailbox.incoming, mailbox.outgoing]:
            listener = stack.enter_context(socketserver.TCPServer((HOST, 0), Handler))
            listener.dialogue = dialogue
            thread = threading.Thread(target=listener.serve_forever, daemon=True)
            thread.start()
            stack.callback(listener.shutdown)
            ports.append(listener.server_address[1])
        yield ports
