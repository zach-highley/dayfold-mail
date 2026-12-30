"""One in-memory Gmail Inbox cache per account. No disk, send or message-body calls."""
from collections import deque
from concurrent.futures import ThreadPoolExecutor
import time

from .gmail import GmailError

# A metadata fetch costs 20 units. Leave 1,000 units per minute for other
# operations under Google's 6,000 unit per user per project rate.
# https://developers.google.com/workspace/gmail/api/reference/quota
METADATA_PER_MINUTE = 250
SLICE = 100


class Window:
    def __init__(self):
        self.recent = deque()

    def available(self):
        now = time.monotonic()
        while self.recent and self.recent[0] + 61 <= now:
            self.recent.popleft()
        count = METADATA_PER_MINUTE - len(self.recent)
        return count, 0 if count else self.recent[0] + 61 - now

    def reserve(self, count=1):
        # One coordinator reserves slots before dispatching concurrent reads.
        while True:
            available, wait = self.available()
            if count <= available:
                self.recent.extend([time.monotonic()] * count)
                return
            time.sleep(wait or 0.1)


class Inbox:
    def __init__(self):
        self.window = Window()
        self.messages = {}
        self.cursor = None
        self.scan = None

    def changed(self, client):
        changed, tokens, token = set(), set(), None
        try:
            while True:
                page = client.history(self.cursor, page_token=token)
                for event in page['history']:
                    ids = {row['id'] for row in event.get('messages', [])}
                    for kind in ('messagesAdded', 'messagesDeleted', 'labelsAdded', 'labelsRemoved'):
                        ids.update(row['message']['id'] for row in event.get(kind, []))
                    if not ids:
                        return None
                    changed.update(ids)
                token = page.get('nextPageToken')
                if token is None:
                    return changed
                if not token or token in tokens:
                    raise GmailError()
                tokens.add(token)
        except GmailError as exc:
            if exc.status == 404:
                return None
            raise

    def sync(self, client, cursor, pages):
        # Foreground wizard uses the blocking form. Managed scans yield to the
        # connector between slices and during quota waits.
        for _, wait in self._scan(client, cursor, pages):
            if wait:
                time.sleep(wait)
        return self.messages

    def advance(self, client, cursor, pages):
        if self.scan is None:
            self.scan = self._scan(client, cursor, pages)
        try:
            return next(self.scan)
        except StopIteration:
            self.scan = None
        except Exception:
            self.scan = None
            raise

    def _scan(self, client, cursor, pages):
        if cursor and cursor == self.cursor:
            return
        changed = self.changed(client()) if self.cursor else None
        if changed is not None and not changed:
            self.cursor = cursor
            return
        # Reconcile membership from INBOX only. Keep work in RAM until all
        # pages succeed. No threads or connections survive a paused slice.
        output = {}
        remaining = SLICE
        end = time.monotonic() + 10
        for ids in pages:
            missing = []
            for uid in ids:
                if uid in output:
                    raise GmailError()
                if changed is not None and uid in self.messages and uid not in changed:
                    output[uid] = self.messages[uid]
                else:
                    output[uid] = None
                    missing.append(uid)
            while missing:
                available, wait = self.window.available()
                if not available or not remaining or time.monotonic() >= end:
                    yield len(output) - len(missing), wait
                    remaining = SLICE
                    end = time.monotonic() + 10
                    continue
                count = min(16, available, remaining, len(missing))
                batch, missing = missing[:count], missing[count:]
                current = client()
                self.window.reserve(count)
                with ThreadPoolExecutor(max_workers=4) as pool:
                    for uid, row in zip(batch, pool.map(current.summary, batch)):
                        if uid != row['id']:
                            raise GmailError()
                        output[uid] = row
                remaining -= count
        self.cursor, self.messages = cursor, output
