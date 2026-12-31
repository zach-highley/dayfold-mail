"""Register an existing public iOS OAuth client in the two Apple app targets.

Read a public client identifier from stdin. Registration, permission requests,
sign-in and token exchange are separate operations. No network access.
"""
import argparse
import os
from pathlib import Path
import re
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
CLIENT = re.compile(r'[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com')
ANCHOR = """        CFBundleURLTypes:
          - CFBundleURLName: org.dayfold.mail.setup
            CFBundleTypeRole: Viewer
            CFBundleURLSchemes: [dayfold]
"""


def update(text, client):
    if len(client) > 128 or not CLIENT.fullmatch(client):
        raise ValueError('Expected the public iOS OAuth client ID alone.')
    callback = '.'.join(reversed(client.split('.')))
    inserted = f"""        GIDClientID: "{client}"
{ANCHOR}          - CFBundleURLName: org.dayfold.mail.google
            CFBundleTypeRole: Editor
            CFBundleURLSchemes: ["{callback}"]
"""
    identifiers = re.findall(r'^        PRODUCT_BUNDLE_IDENTIFIER: ([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)$', text, re.M)
    if (text.count(ANCHOR) != 2 or text.count('CFBundleURLTypes:') != 2 or
            len(identifiers) != 2 or identifiers[0] != identifiers[1]):
        raise ValueError('Check the two Dayfold bundle IDs and setup schemes before continuing.')
    if 'GIDClientID' in text or 'org.dayfold.mail.google' in text or 'googleusercontent.' in text:
        if (text.count(inserted) == 2 and text.count('GIDClientID') == 2 and
                text.count('org.dayfold.mail.google') == 2 and text.count('googleusercontent.') == 4):
            return text
        raise ValueError('A client is already present or inconsistent. Review both targets before changing it.')
    return text.replace(ANCHOR, inserted)


def configure(path, client, check):
    if path.is_symlink() or not path.is_file():
        raise ValueError('Expected a regular project.yml.')
    source = path.read_text()
    result = update(source, client)
    if result == source:
        return 'Both targets already match.'
    if check:
        raise ValueError('The project has no Google client yet.')
    if any((directory/'.git').exists() for directory in path.resolve().parents):
        raise ValueError('Use a private build copy outside your Git checkout. See apple/GOOGLE.md.')
    with tempfile.NamedTemporaryFile(dir=path.parent, mode='w', delete=False) as file:
        temp = Path(file.name)
        file.write(result)
        file.flush()
        os.fsync(file.fileno())
    try:
        temp.chmod(path.stat().st_mode & 0o777)
        if path.is_symlink() or path.read_text() != source:
            raise ValueError('The project changed. Check it before trying again.')
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)
    return 'Updated both Apple targets. Review project.yml and regenerate the Xcode project.'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='Verify only. Never write project.yml.')
    args = parser.parse_args()
    if sys.stdin.isatty():
        print('Paste the public iOS client ID. Do not enter a key, token, password or JSON file.', file=sys.stderr)
    try:
        supplied = sys.stdin.readline(132).rstrip('\r\n')
        if not sys.stdin.isatty() and sys.stdin.read(1):
            raise ValueError('Expected one client ID only.')
        print(configure(ROOT / 'project.yml', supplied, args.check))
    except ValueError as problem:
        raise SystemExit(str(problem)) from None
    except OSError:
        raise SystemExit('Could not read or update project.yml.') from None
