"""Standalone synthetic protocol TEST. macOS, Xcode, openssl, Python 3.10+.

python3 -B Tests/Standard/test_standard.py
python3 -B Tests/Standard/test_standard.py --simulator

The optional second command creates and removes one fresh TEST-only iPhone
simulator. It never accepts an existing device ID. No provider connection.
"""
import argparse
import base64
import contextlib
import json
import os
import platform
import socket
import ssl
import subprocess
import tempfile
import threading
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
SHARED = HERE.parents[1] / 'Shared' / 'Standard'
HOST = '127.0.0.1'
CRLF = b'\r\n'
EHLO = b'EHLO [127.0.0.1]'
FIELDS = b'FROM SUBJECT MESSAGE-ID CONTENT-TYPE CONTENT-TRANSFER-ENCODING CONTENT-DISPOSITION'
AUTH = b'AUTH PLAIN ' + base64.b64encode(b'\0test@example.test\0TEST-only')
RAW = 'From: sender@example.test\r\n\r\nA3 OK fake end\r\n{777}\r\n)\r\nTEST ✓'.encode()


def run(*cmd, timeout=120):
    return subprocess.run(cmd, check=True, timeout=timeout, stdout=subprocess.PIPE,
                          text=True).stdout.strip()


def certificates(root):
    # No persistent trust settings. Key and certificate files are confined
    # to the private scratch directory for the duration of this TEST.
    (root / 'extensions').write_text('basicConstraints=critical,CA:FALSE\n'
        'keyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n'
        'subjectAltName=IP:127.0.0.1,DNS:localhost\n')
    (root / 'root.conf').write_text('[req]\ndistinguished_name = dn\n[dn]\n'
        '[authority]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n')
    def openssl(*args):
        subprocess.run(['openssl', *args], check=True, cwd=root, timeout=30,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '2',
            '-subj', '/CN=Dayfold TEST ephemeral CA', '-config', 'root.conf', '-extensions', 'authority',
            '-keyout', 'root.key', '-out', 'root.pem')
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost',
            '-keyout', 'server.key', '-out', 'server.csr')
    openssl('x509', '-req', '-in', 'server.csr', '-days', '1', '-sha256', '-extfile', 'extensions',
            '-CA', 'root.pem', '-CAkey', 'root.key', '-CAcreateserial', '-out', 'server.pem')
    openssl('x509', '-in', 'root.pem', '-outform', 'DER', '-out', 'root.cer')
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(root/'server.pem', root/'server.key')
    return context


def expect(conn, expected):
    remaining = memoryview(expected + CRLF)
    while remaining:
        piece = conn.recv(len(remaining))
        if not piece or piece != remaining[:len(piece)]:
            raise ValueError('TEST dialogue mismatch')
        remaining = remaining[len(piece):]


def literal(data):
    return b'{%d}\r\n' % len(data) + data


def inbox(conn, full):
    conn.sendall(b'* OK TEST IMAP\r\n')
    expect(conn, b'A1 LOGIN "test@example.test" "TEST-only"')
    conn.sendall(b'A1 OK logged in\r\n')
    expect(conn, b'A2 EXAMINE INBOX')
    conn.sendall(b'* 22 EXISTS\r\n* OK [UIDVALIDITY 99] stable\r\nA2 OK [READ-ONLY] done\r\n')
    if full:
        expect(conn, b'A3 UID FETCH 122 (UID BODY.PEEK[])')
        conn.sendall(b'* 22 FETCH (BODY[] ' + literal(RAW) + b' UID 122)\r\nA3 OK done\r\n')
        return
    for tag, low, high in [(3, 3, 22), (4, 2, 2)]:
        expect(conn, b'A%d FETCH %d:%d (UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (' %
               (tag, low, high) + FIELDS + b')] BODY.PEEK[TEXT]<0.2048>)')
        for i in range(low, high+1):
            header = b'From: writer@example.test\r\nSubject: TEST\r\nMessage-ID: <test%d@example.test>\r\n\r\n' % i
            conn.sendall(b'* %d FETCH (UID %d FLAGS () ' % (i, i+100) +
                         b'INTERNALDATE "12-Dec-2026 03:04:05 +0000" BODY[HEADER.FIELDS (' +
                         FIELDS + b')] ' + literal(header) + b' BODY[TEXT]<0> ' +
                         literal(b'TEST preview') + b')\r\n')
        conn.sendall(b'A%d OK done\r\n' % tag)


def smtp(conn, send):
    if not send:
        conn.sendall(b'220 TEST\r\n')
    expect(conn, EHLO)
    conn.sendall(b'250-TEST\r\n250-8BITMIME\r\n250-AUTH LOGIN PLAIN\r\n250 SIZE 28311552\r\n')
    expect(conn, AUTH)
    conn.sendall(b'235 OK\r\n')
    if send:
        for command in [b'MAIL FROM:<test@example.test>', b'RCPT TO:<one@example.test>',
                        b'RCPT TO:<two@example.test>']:
            expect(conn, command)
            conn.sendall(b'250 OK\r\n')
        expect(conn, b'DATA')
        conn.sendall(b'354 continue\r\n')
        expect(conn, b'From: test@example.test\r\nTo: one@example.test\r\nSubject: TEST\r\n\r\n..Test\r\n..\r\n.')
        conn.sendall(b'250 accepted\r\n')
    else:
        expect(conn, b'QUIT')
        conn.sendall(b'221 Bye\r\n')


def serve(listener, context, kind, errors):
    try:
        for step in range(2 if kind == 'inbox' else 1):
            conn, _ = listener.accept()
            with conn:
                conn.settimeout(15)
                if kind == 'upgrade':
                    conn.sendall(b'220 TEST\r\n')
                    expect(conn, EHLO)
                    conn.sendall(b'250-TEST\r\n250 STARTTLS\r\n')
                    expect(conn, b'STARTTLS')
                    conn.sendall(b'220 Ready\r\n')
                try:
                    secure = context.wrap_socket(conn, server_side=True)
                except (ssl.SSLError, ConnectionResetError):
                    if kind == 'untrusted':
                        return
                    raise
                with secure:
                    if kind == 'untrusted':
                        # TLS 1.3 may complete at the server before the client's
                        # certificate decision. No application bytes may arrive.
                        try:
                            secure.sendall(b'* OK TEST IMAP\r\n')
                            if secure.recv(1):
                                raise ValueError('Unexpected application bytes')
                        except (ssl.SSLError, ConnectionResetError, BrokenPipeError):
                            pass
                    elif kind == 'inbox':
                        inbox(secure, step)
                    else:
                        smtp(secure, kind == 'upgrade')
    except Exception as problem:
        errors.append((kind, type(problem).__name__))


def simulate(command, context, trusted):
    errors, threads, ports = [], [], []
    with contextlib.ExitStack() as stack:
        for kind in (['inbox','implicit','upgrade'] if trusted else ['untrusted']):
            listener = stack.enter_context(socket.socket())
            listener.bind((HOST, 0))
            listener.listen()
            listener.settimeout(60)
            ports.append(str(listener.getsockname()[1]))
            thread = threading.Thread(target=serve, args=(listener, context, kind, errors), daemon=True)
            thread.start()
            threads.append(thread)
        output = run(*command, 'trusted' if trusted else 'untrusted', *ports, timeout=90)
        for thread in threads:
            thread.join(timeout=5)
        if errors or any(t.is_alive() for t in threads):
            raise RuntimeError('TEST listeners failed', errors)
        print(output)


def build(root, simulator):
    sdk = 'iphonesimulator' if simulator else 'macosx'
    flags = ['-target',platform.machine()+'-apple-ios17.0-simulator'] if simulator else []
    path = root / ('TestSimulator' if simulator else 'TestMac')
    run('xcrun', '--sdk', sdk, 'swiftc', '-swift-version', '5', *flags, *sorted(SHARED.glob('*.swift')),
        *sorted(HERE.glob('*.swift')), '-o', path, timeout=240)
    return path


def device_for_test(runtimes):
    compatible = []
    for runtime in runtimes:
        identifier = runtime['identifier']
        if not runtime.get('isAvailable') or not identifier.startswith('com.apple.CoreSimulator.SimRuntime.iOS-'):
            continue
        version = tuple(map(int, runtime['version'].split('.')))
        if version < (17,):
            continue
        for model in runtime.get('supportedDeviceTypes', []):
            device = model if isinstance(model, str) else model['identifier']
            if device.startswith('com.apple.CoreSimulator.SimDeviceType.iPhone-'):
                # Choose from the selected runtime's actual supported devices.
                compatible.append((version[:2] == (27, 1), version, device.endswith('.iPhone-Duo'),
                                   identifier, device))
    if not compatible:
        raise RuntimeError('A compatible iPhone and installed iOS 17+ Simulator runtime are required.')
    return max(compatible)[-2:]


def simulator_test(root, context):
    binary = build(root, True)
    def device(*args):
        return run('xcrun','simctl',*args,timeout=300)
    # Only a newly created simulator can receive the short-lived TEST root.
    name = 'Dayfold-TEST-' + uuid.uuid4().hex
    runtime, model = device_for_test(json.loads(device('list','runtimes','-j'))['runtimes'])
    print('TEST runtime', runtime, model, flush=True)
    identifier = str(uuid.UUID(device('create',name,model,runtime)))
    try:
        device('boot',identifier)
        device('bootstatus',identifier,'-b')
        device('keychain',identifier,'add-root-cert',root/'root.cer')
        simulate(['xcrun','simctl','spawn',identifier,binary],context,True)
    finally:
        try:
            device('shutdown',identifier)
        finally:
            device('delete',identifier)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--simulator',action='store_true')
    args = parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix='dayfold-TEST-') as scratch:
        temp = Path(scratch)
        trust = certificates(temp)
        simulate([build(temp,False)],trust,False)
        if args.simulator:
            simulator_test(temp,trust)
