"""Isolated Dayfold TEST. Run under the host build lock with no other Xcode job."""
import argparse
import contextlib
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from fixture import Mailbox, service

APPLE = HERE.parents[1]
SOURCE = APPLE.parent
DEVICES = {'duo': ('iPhone-Duo', '27-1'), 'phone': ('iPhone-17-Pro', '26-5'),
           'max': ('iPhone-18-Pro-Max', '27-0')}
PREIMAGE = '''return .standard(try StandardMailbox(imap:account.imap, smtp:account.sending ? account.smtp : nil,
                                      port:account.port, address:account.address, username:account.username, password:password))'''


def run(*args, cwd=None, timeout=120):
    return subprocess.run(args, check=True, timeout=timeout, cwd=cwd,
                          stdout=subprocess.PIPE, text=True).stdout.strip()


def check(ok, description):
    if not ok:
        raise RuntimeError('TEST failed at ' + description)


def stage(work, ports, nonce, appearance):
    apple = work/'apple'
    apple.mkdir()
    shutil.copyfile(APPLE/'project.yml', apple/'project.yml')
    shutil.copytree(APPLE/'Shared', apple/'Shared')
    shutil.copytree(SOURCE/'public', work/'public')
    spec = (apple/'project.yml').read_text()
    resources = re.findall(r'^ *- path: \.\./([a-zA-Z0-9-]+\.cjs)\s*$', spec, re.M)
    check('mail.cjs' in resources and 'snapshot.cjs' in resources, 'bundled modules')
    for resource in resources:
        shutil.copyfile(SOURCE/resource, work/resource)
    for file in ['DirectPhone.swift', 'Direct.yml']:
        shutil.copyfile(HERE/file, apple/file)
    (apple/'DirectFixture.swift').write_text(
        f'enum DirectFixture {{ static let nonce = "{nonce}", appearance = "{appearance}" }}\n')

    # Change only the existing transport factory at its single approved call
    # site in this disposable tree. Every other host and port fails closed.
    path = apple/'Shared/Accounts/MailAccount.swift'
    source = path.read_text()
    check(source.count(PREIMAGE) == 1, 'review adapter preimage')
    injection = ''', connect: { host, port in
                    switch (host, port) {
                    case ("imap.example.org", 993):
                        return AppleMailTransport(host:"127.0.0.1", port:%d)
                    case ("smtp.example.org", 465):
                        return AppleMailTransport(host:"127.0.0.1", port:%d)
                    default: preconditionFailure("TEST unexpected transport")
                    }
                }))''' % tuple(ports)
    path.write_text(source.replace(PREIMAGE, PREIMAGE[:-2] + injection))
    return apple


@contextlib.contextmanager
def device(work, out, target, appearance):
    def sim(*args):
        return run('xcrun', 'simctl', *args, timeout=260)
    # Xcode destination IDs are case-sensitive even though simctl accepts both.
    model, runtime = DEVICES[target]
    identifier = str(uuid.UUID(sim('create', 'Direct-TEST-' + secrets.token_hex(6),
        'com.apple.CoreSimulator.SimDeviceType.' + model, 'com.apple.CoreSimulator.SimRuntime.iOS-' + runtime))).upper()
    (out/'device.txt').write_text(identifier + '\n')
    try:
        sim('boot', identifier)
        sim('bootstatus', identifier, '-b')
        sim('ui', identifier, 'appearance', appearance)
        check(appearance in sim('ui', identifier, 'appearance').lower(), 'simulator appearance')
        sim('keychain', identifier, 'add-root-cert', work/'root.cer')
        yield 'platform=iOS Simulator,id=' + identifier
    finally:
        try:
            sim('shutdown', identifier)
        finally:
            sim('delete', identifier)


def export(result, out):
    captures = out/'captures'
    captures.mkdir()
    with tempfile.TemporaryDirectory(dir=out, prefix='xc-') as tmp:
        run('xcrun', 'xcresulttool', 'export', 'attachments', '--path', result, '--output-path', tmp)
        folder = Path(tmp)
        for item in json.loads((folder/'manifest.json').read_text()):
            for info in item['attachments']:
                name = info['suggestedHumanReadableName']
                match = re.search(r'TEST-Direct-([0-9]{2}-[a-z]+(?:-dark|-light)?|unexpected-[a-z]+)', name)
                if match:
                    image = folder/info['exportedFileName']
                    check(image.read_bytes()[:4] == b'\x89PNG', 'expected PNG')
                    shutil.copyfile(image, captures/(match[1] + '.png'))
    return {file.stem for file in captures.glob('*.png')}


def native(work, out, apple, nonce, target, appearance):
    run('xcodegen', 'generate', '--spec', 'Direct.yml', cwd=apple)
    config = 'DAYFOLD_TEST_NONCE=' + nonce
    project = ['-project', 'Dayfold.xcodeproj']
    settings = json.loads(run('xcodebuild', *project, '-target', 'Dayfold-iOS', '-configuration', 'Debug',
                              '-showBuildSettings', '-json', config, cwd=apple))
    identity = 'org.dayfold.mail.TESTGuest.x' + nonce
    check(len(settings) == 1 and settings[0]['buildSettings']['PRODUCT_BUNDLE_IDENTIFIER'] == identity,
          'isolated TEST identity')
    result = out/'Direct.xcresult'
    with device(work, out, target, appearance) as destination:
        cmd = ['xcodebuild', 'test', *project, '-scheme', 'Direct-iOS', '-destination', destination,
               '-derivedDataPath', work/'DerivedData', '-parallel-testing-enabled', 'NO',
               '-only-testing:DirectPhone', '-resultBundlePath', result, 'CODE_SIGN_IDENTITY=-',
               'CODE_SIGNING_REQUIRED=NO', config]
        print('TEST running', identity, flush=True)
        with (out/'Direct.log').open('w') as stream:
            status = subprocess.run(cmd, cwd=apple, stdout=stream, stderr=subprocess.STDOUT, timeout=780)
    shots = export(result, out) if result.exists() else set()
    check(status.returncode == 0, 'XCUITest (see Direct.log)')
    summary = json.loads(run('xcrun', 'xcresulttool', 'get', 'test-results', 'summary', '--path', result))
    check(summary['passedTests'] == summary['totalTestCount'] == 1 and
          summary['skippedTests'] == summary['failedTests'] == 0, 'single test result')
    check('TEST Direct restored reader ' + nonce in (out/'Direct.log').read_text(), 'restored message')
    needed = {name + '-' + appearance for name in ['01-chooser', '02-form', '03-refusal', '04-inbox', '05-reader', '10-added']}
    check(needed.union({'06-restored', '07-reread', '08-servers','09-pairing','11-interrupted','12-recovered'}) <= shots, 'native screenshots')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path, help='New private directory outside the source tree')
    parser.add_argument('--appearance',choices=['light','dark'],default='light')
    parser.add_argument('--device',choices=list(DEVICES),default='duo')
    args = parser.parse_args()
    os.umask(0o077)
    out = args.output.resolve()
    check(out != SOURCE and SOURCE not in out.parents, 'isolated output')
    check(not any(Path(line.strip()).name == 'xcodebuild' for line in run('ps','-Ac','-o','comm').splitlines()),
          'other Xcode job active')
    out.mkdir(parents=True, exist_ok=False)
    print('TEST outputs', out, flush=True)
    nonce = secrets.token_hex(5)
    mailbox = Mailbox(nonce)
    with tempfile.TemporaryDirectory(prefix='dayfold-Direct-TEST-') as folder:
        work = Path(folder)
        try:
            with service(work, mailbox) as ports:
                native(work, out, stage(work, ports, nonce, args.appearance), nonce, args.device, args.appearance)
        finally:
            (out/'events.json').write_text(json.dumps(mailbox.events) + '\n')
    check(mailbox.passed(), 'independent TLS protocol evidence')
    print('TEST PASS Direct iPhone Inbox, SMTP verification and Keychain relaunch', flush=True)


if __name__ == '__main__':
    main()
