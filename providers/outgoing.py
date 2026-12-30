"""Validate user-selected files at the JSON and MIME boundaries. No file I/O."""
from base64 import b64decode, b64encode
import re

MAX_FILES = 5
MAX_BYTES = 8 * 1024 * 1024


def require(valid):
    if not valid:
        raise ValueError('Invalid outgoing attachment')


def validate(files):
    require(isinstance(files, (list, tuple)) and len(files) <= MAX_FILES)
    names = set()
    total = 0
    for entry in files:
        require(isinstance(entry, dict) and set(entry) == {'filename', 'mimeType', 'data'})
        name, kind, content = entry['filename'], entry['mimeType'], entry['data']
        require(isinstance(name, str) and 1 <= len(name) <= 180 and name == name.strip()
                and not name.startswith(('.', '\ufeff')) and not name.endswith(('.', '\ufeff'))
                and not re.search(r'[/\\:\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ud800-\udfff]', name))
        require(name.lower() not in names)
        names.add(name.lower())
        require(isinstance(kind, str) and re.fullmatch(r'[a-zA-Z0-9.+_-]{1,64}/[a-zA-Z0-9.+_-]{1,64}', kind)
                and kind.partition('/')[0].lower() not in ('message', 'multipart'))
        require(isinstance(content, bytes))
        total += len(content)
        require(total <= MAX_BYTES)


def decode(entries):
    require(isinstance(entries, list) and len(entries) <= MAX_FILES)
    files = []
    remaining = MAX_BYTES
    for entry in entries:
        require(isinstance(entry, dict) and set(entry) == {'name', 'type', 'base64'})
        encoded = entry['base64']
        require(isinstance(encoded, str) and len(encoded) <= 4 * ((remaining + 2) // 3))
        try:
            content = b64decode(encoded, validate=True)
        except ValueError:
            raise ValueError('Invalid outgoing attachment') from None
        remaining -= len(content)
        require(remaining >= 0 and b64encode(content).decode('ascii') == encoded)
        files.append(dict(filename=entry['name'], mimeType=entry['type'], data=content))
    validate(files)
    return files
