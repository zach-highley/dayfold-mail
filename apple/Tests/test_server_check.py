"""TEST current and legacy Dayfold servers, exclusively on Mac loopback."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from subprocess import run
from tempfile import TemporaryDirectory
from threading import Thread

APPLE = Path(__file__).resolve().parents[1]
MARKER = {'X-Dayfold-Protocol': '1'}
INDEX = (APPLE.parent / 'public/index.html').read_bytes()
CASES = [
    ('HEAD', 200, MARKER, b''),
    ('HEAD', 403, {}, b''), ('GET', 200, {}, INDEX),
    ('HEAD', 403, {}, b''), ('GET', 403, {}, b''),
    ('HEAD', 302, {'Location': '/TEST-forbidden'}, b''),
    ('HEAD', 405, {}, b''), ('GET', 200, {}, b'<title>Not mail</title>'),
    ('HEAD', 200, {'X-Dayfold-Protocol': '9'}, b''),
]


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_HEAD(self):
        if (not self.server.cases or self.path != '/' or self.command != self.server.cases[0][0]
                or any(k in self.headers for k in ('Authorization', 'Cookie', 'Referer'))):
            self.server.rejected = True
            return self.send_error(403)
        _, status, headers, data = self.server.cases.pop(0)
        self.send_response(status)
        self.send_header('Set-Cookie', 'testMarker=TEST; Path=/')
        self.send_header('Content-Type', 'text/html')
        self.send_header('Content-Length', str(len(data)))
        for key, value in headers.items():
            self.send_header(key, value)
        self.end_headers()
        if self.command == 'GET':
            self.wfile.write(data)

    do_GET = do_HEAD


def main():
    with TemporaryDirectory(prefix='dayfold-TEST-') as directory:
        executable = Path(directory) / 'TEST-server'
        run(['xcrun', 'swiftc', '-swift-version', '5', '-parse-as-library',
             'Shared/ServerOrigin.swift', 'Shared/ServerCheck.swift', 'Tests/ServerCheckTests.swift',
             '-o', executable], cwd=APPLE, timeout=90, check=True)
        with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
            server.cases = list(CASES)
            server.rejected = False
            Thread(target=server.serve_forever, daemon=True).start()
            try:
                run([executable, str(server.server_port)], timeout=40, check=True)
                if server.rejected or server.cases:
                    raise RuntimeError('TEST request sequence or privacy check failed')
            finally:
                server.shutdown()


if __name__ == '__main__':
    main()
