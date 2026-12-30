"""TEST only. Deterministic Gmail deltas and a simulated quota clock."""
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from providers import gmail_cache
from providers.gmail import GmailError


class CacheTests(unittest.TestCase):
    def setUp(self):
        self.inbox = gmail_cache.Inbox()
        self.client = Mock()
        self.client.summary.side_effect = lambda uid: {'id': uid}
        self.first = self.inbox.sync(lambda: self.client, '1', [['m1', 'm2']])
        self.client.reset_mock()

    def test_unchanged_profile_skips_enumeration_and_metadata(self):
        self.assertIs(self.inbox.sync(lambda: self.client, '1', None), self.first)
        self.client.history.assert_not_called()
        self.client.summary.assert_not_called()

    def test_paginated_history_fetches_changed_inbox_ids_only(self):
        self.client.history.side_effect = [
            dict(history=[dict(labelsAdded=[{'message': {'id': 'm2'}}])], nextPageToken='next'),
            dict(history=[dict(messagesAdded=[{'message': {'id': 'outside'}}])])]
        result = self.inbox.sync(lambda: self.client, '3', [['m1', 'm2']])
        self.assertIs(result['m1'], self.first['m1'])
        self.client.summary.assert_called_once_with('m2')
        self.assertEqual(self.client.history.call_count, 2)

    def test_failed_refresh_keeps_cursor_and_previous_cache(self):
        self.client.history.return_value = dict(history=[dict(messages=[{'id':'m3'}])])
        self.client.summary.side_effect = GmailError(status=429)
        with self.assertRaises(GmailError):
            self.inbox.sync(lambda: self.client, '2', [['m2', 'm3']])
        self.assertEqual(self.inbox.cursor, '1')
        self.assertIs(self.inbox.messages, self.first)

    def test_expired_history_refreshes_current_ids(self):
        self.client.history.side_effect = GmailError(status=404)
        result = self.inbox.sync(lambda: self.client, '2', [['m1']])
        self.assertNotIn('m2', result)
        self.client.summary.assert_called_once_with('m1')

    def test_rate_window_reserves_room_per_account(self):
        now = [0]
        def advance(seconds):
            now[0] += seconds
        with patch.object(gmail_cache.time, 'monotonic', side_effect=lambda: now[0]), \
                patch.object(gmail_cache.time, 'sleep', side_effect=advance):
            first, second = gmail_cache.Window(), gmail_cache.Window()
            for _ in range(250):
                first.reserve()
                second.reserve()
            self.assertEqual(now, [0])
            first.reserve()
            self.assertEqual(now, [61])
            second.reserve()
            self.assertEqual(now, [61])

    def test_paused_quota_does_not_sleep_or_commit_until_resumed(self):
        cache = gmail_cache.Inbox()
        now = [0]
        ids = [str(i) for i in range(251)]
        with patch.object(gmail_cache.time, 'monotonic', side_effect=lambda: now[0]), \
                patch.object(gmail_cache.time, 'sleep', side_effect=AssertionError('No blocking waits')):
            def step():
                return cache.advance(lambda: self.client, '3', [ids])
            self.assertEqual(step(), (100, 0))
            self.assertEqual(step(), (200, 0))
            self.assertEqual(step(), (250, 61))
            self.assertEqual(cache.messages, {})
            self.assertIsNone(cache.cursor)
            now[0] = 61
            self.assertIsNone(step())
            self.assertEqual(len(cache.messages), 251)
            self.assertEqual(cache.cursor, '3')
        self.assertEqual(self.client.summary.call_count, 251)


if __name__ == '__main__':
    unittest.main()
