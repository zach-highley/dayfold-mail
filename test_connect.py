"""TEST. Synthetic accounts with in-memory provider responses. No live grants or sends."""
import io
from base64 import b64encode
import json
import os
from pathlib import Path
import pty
import re
import sys
import termios
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import connect

ADDRESS = 'tester@example.test'
OTHER = 'another@example.test'
MESSAGE = {'from': ADDRESS, 'to': [OTHER], 'cc': [], 'bcc': [], 'subject': 'TEST', 'text': 'TEST'}


def summary(uid):
    return dict(id=uid, headers={'from': 'TEST User <sender@example.test>',
                                'reply-to': 'reply@example.test', 'subject': 'TEST please review',
                                'message-id': '<TEST@example.test>'},
                labelIds=['INBOX', 'UNREAD'], internalDate='1790000000000', snippet='TEST')


def provider(address):
    client = Mock()
    client.profile.return_value = dict(emailAddress=address, historyId='1')
    client.inbox.side_effect = lambda page_token, limit: (
        dict(messages=[dict(id='TEST-1')], nextPageToken='second') if page_token is None
        else dict(messages=[dict(id='TEST-2')]))
    client.summary.side_effect = summary
    client.message.side_effect = lambda uid: dict(summary(uid), text='TEST body', attachments=[
        dict(id='TEST-hidden-ID', filename='../attachment.txt', size=3)])
    client.attachment.return_value = b'abc'
    client.send.return_value = dict(id='TEST-receipt')
    return client


class TestBridge(unittest.TestCase):
    def setUp(self):
        self.first, self.second = provider(ADDRESS), provider(OTHER)
        self.a = connect.Account('Google', ADDRESS, self.first, True,
                                 {}, Mock(allow_send=True, expires_at=10**10))
        self.b = connect.Account('IMAP', OTHER, self.second, False)
        self.bridge = connect.Bridge([self.a, self.b])
        self.snapshot = self.bridge.sync()

    def talk(self, *requests):
        output = io.StringIO()
        source = io.StringIO(''.join(json.dumps(r)+'\n' for r in requests))
        connect.serve(self.bridge, source, output)
        return [json.loads(line) for line in output.getvalue().splitlines()]

    def test_sync_pages_scope_and_stability(self):
        first = self.snapshot
        self.assertEqual(first['senders'], [self.a.id])
        self.assertEqual(len(first['items']), 4)
        ids = [r['id'] for r in first['items']]
        self.assertEqual(len(set(ids)), 4)
        self.assertTrue(all(re.fullmatch('[0-9a-f]{32}', mid) for mid in ids))
        self.assertTrue(all(r['reason'] == 'A' and r['priority'] and not r['routine']
                            for r in first['items']))
        self.assertNotIn('TEST-1', json.dumps(first))
        self.first.profile.return_value['historyId'] = '2'
        self.first.history.return_value = dict(history=[dict(messages=[dict(id='TEST-1')])])
        result, = self.talk(dict(action='sync'))
        self.assertEqual(ids, [r['id'] for r in result['value']['items']])
        self.assertEqual(self.first.summary.call_count, 3)
        self.first.message.assert_not_called()
        self.second.message.assert_not_called()

    def test_expired_history_falls_back_to_full_sync(self):
        self.first.profile.return_value['historyId'] = '2'
        self.first.history.side_effect = connect.gmail.GmailError(status=404)
        self.assertEqual(len(self.bridge.sync()['items']), 4)
        self.assertEqual(self.first.summary.call_count, 4)

    def test_partial_sync_and_no_data_in_error(self):
        before = self.bridge.ids
        self.first.history.return_value = dict(history=[])
        self.second.summary.side_effect = RuntimeError('TEST-sensitive')
        response, = self.talk(dict(action='sync'))
        self.assertEqual(response, dict(ok=False))
        self.assertIs(before, self.bridge.ids)

    def test_invalid_identity(self):
        self.first.profile.return_value = dict(emailAddress=OTHER)
        self.assertEqual(self.talk(dict(action='sync')), [dict(ok=False)])

    def test_read_bound_to_snapshot_and_account(self):
        request = dict(action='read', account=self.a.info, item=self.snapshot['items'][0])
        results = self.talk(request, dict(request, part='1'), dict(request, part='0'),
                            dict(request, account=self.b.info), dict(request, item=dict(id='TEST-1')))
        self.assertEqual(results[0], dict(ok=True, value=dict(
            text='TEST body', replyTo='reply@example.test',
            attachments=[dict(part='1', name='attachment.txt', size=3)])))
        self.assertEqual(results[1], dict(ok=True, value=dict(name='attachment.txt', base64='YWJj')))
        self.assertEqual(results[2:], [dict(ok=False)]*3)
        self.second.message.assert_not_called()

    def test_optional_reader_blocks_only_on_message_read(self):
        blocks = [dict(kind='p', runs=[dict(text='TEST'), dict(image='part:2', alt='TEST')])]
        row = self.first.message('TEST-1')
        row['attachments'].append(dict(id='internal-image-id', filename='image-2.png', size=3))
        self.first.message.side_effect = None
        self.first.message.return_value = dict(row, blocks=blocks, html='<script>hidden</script>')
        request = dict(action='read', account=self.a.info, item=self.snapshot['items'][0])
        response, = self.talk(request)
        self.assertEqual(response['value']['blocks'], blocks)
        self.assertEqual(response['value']['attachments'][1], dict(part='2', name='image-2.png', size=3))
        self.assertNotIn('internal-image-id', str(response))
        self.assertNotIn('hidden', str(response))
        self.first.attachment.assert_not_called()
        part, = self.talk(dict(request, part='2'))
        self.assertEqual(part['value'], dict(name='image-2.png', base64='YWJj'))
        self.first.attachment.assert_called_once_with('TEST-1', 'internal-image-id')
        self.first.message.return_value['cids'] = {'a': '1'}
        body = connect.read(self.first, 'TEST-1', '')
        self.assertEqual((body['html'], body['cids']), ('<script>hidden</script>', {'a': '1'}))
        for invalid in ['', [], {}, None]:
            self.first.message.return_value['blocks'] = invalid
            self.assertNotIn('blocks', connect.read(self.first, 'TEST-1', ''))

    def test_body_projects_visible_recipients_only_when_complete(self):
        row = self.first.message('TEST-1')
        self.first.message.side_effect = None
        self.first.message.return_value = dict(row, to=[ADDRESS], cc=[OTHER], bcc=['hidden@example.test'])
        body = connect.read(self.first, 'TEST-1', '')
        self.assertEqual((body['to'], body['cc']), ([ADDRESS], [OTHER]))
        self.assertNotIn('hidden@', str(body))
        del self.first.message.return_value['cc']
        self.assertNotIn('to', connect.read(self.first, 'TEST-1', ''))

    def test_send_requires_account_opt_in_confirmation_and_exact_sender(self):
        request = dict(action='send', account=self.a.info, message=MESSAGE)
        results = self.talk(request, dict(request, confirmed=1),
                            dict(request, confirmed=True, message={**MESSAGE, 'from': OTHER}),
                            dict(request, confirmed=True, account=self.b.info, message={**MESSAGE, 'from': OTHER}),
                            dict(request, confirmed=True))
        self.assertEqual(results, [dict(ok=False)]*4 + [dict(ok=True, value=True)])
        self.first.send.assert_called_once_with(MESSAGE, confirmed=True)
        self.second.send.assert_not_called()

    def test_no_retries_on_uncertain_delivery(self):
        self.first.send.side_effect = TimeoutError
        results = self.talk(dict(action='send', account=self.a.info, message=MESSAGE, confirmed=True))
        self.assertEqual(results, [dict(ok=False)])
        self.first.send.assert_called_once()

    def test_reply_and_selected_files_use_current_provider_id(self):
        files = [dict(name='TEST café.pdf', type='application/pdf', base64='AP8='),
                 dict(name='empty.txt', type='text/plain', base64='')]
        parent = self.snapshot['items'][0]
        plain = dict(MESSAGE, subject='Re: ' + parent['subject'])
        message = dict(plain, attachments=files, replyId=parent['id'])
        result, = self.talk(dict(action='send', account=self.a.info, message=message, confirmed=True))
        self.assertEqual(result, dict(ok=True, value=True))
        self.first.send.assert_called_once_with(plain, confirmed=True, reply_to='TEST-1', attachments=[
            dict(filename='TEST café.pdf', mimeType='application/pdf', data=b'\x00\xff'),
            dict(filename='empty.txt', mimeType='text/plain', data=b'')])
        self.first.attachment.assert_not_called()
        self.first.message.assert_not_called()

    def test_current_same_account_parent_required_and_no_caller_headers(self):
        own, _, foreign, _ = self.snapshot['items']
        body = dict(MESSAGE, subject=own['subject'], replyId=own['id'])
        envelope = dict(action='send', account=self.a.info, confirmed=True)
        for edit in [dict(replyId=foreign['id']), dict(replyId='TEST-1'), dict(replyId=None),
                     dict(replyId='<TEST@example.test>'), dict(subject='Re: wrong'), dict(headers={}),
                     dict(threadId='TEST-1'), dict(references=[]), dict(reply_to='TEST-1')]:
            result, = self.talk(dict(envelope, message={**body, **edit}))
            self.assertEqual(result, dict(ok=False))
        self.first.profile.return_value['historyId'] = '2'
        self.first.history.return_value = dict(history=[dict(messages=[{'id':'TEST-1'}])])
        self.first.inbox.side_effect = lambda **kwargs: dict(messages=[])
        self.bridge.sync()
        self.assertEqual(self.talk(dict(envelope, message=body)), [dict(ok=False)])
        self.first.send.assert_not_called()
        self.second.send.assert_not_called()

    def test_invalid_file_rejects_whole_message_without_details(self):
        valid = dict(name='TEST-private.bin', type='application/octet-stream', base64='TQ==')
        invalid = [dict(id='stale'), dict(valid, id='unexpected'), dict(valid, name='test-private.BIN'),
                   dict(valid, type='multipart/mixed'), dict(valid, type='MESSAGE/rfc822'),
                   dict(valid, type='text/plain; charset=ascii'), dict(valid, type='x/'+'a'*65)]
        invalid.extend(dict(valid, name=name) for name in [
            '', '.private', 'a.', ' x', 'b ', 'a/b', 'a\\b', 'a:b', 'c\nd', 'a\0b',
            'e\u202ef', '\u2066test', 'x\ud800', 'a'*181])
        invalid.extend(dict(valid, name='second', base64=v) for v in ['TQ', 'TR==', 'TQ==\n', '!!', None])
        for attachments in [None, {}, 'file', [valid]*6, *([valid, f] for f in invalid)]:
            message = dict(MESSAGE, attachments=attachments)
            result, = self.talk(dict(action='send', account=self.a.info, confirmed=True, message=message))
            self.assertEqual(result, dict(ok=False))
        self.first.send.assert_not_called()

    def test_five_files_and_total_size_limit(self):
        full = b'T' * (8 * 1024 * 1024)
        files = [dict(name='TEST'+str(i), type='application/octet-stream', base64='') for i in range(5)]
        files[0]['base64'] = b64encode(full).decode('ascii')
        message = dict(MESSAGE, attachments=files)
        payload = dict(action='send', account=self.a.info, message=message, confirmed=True)
        self.assertTrue(self.bridge.handle(payload))
        checked = self.first.send.call_args.kwargs['attachments']
        self.assertEqual(len(checked), 5)
        self.assertEqual(checked[0]['data'], full)
        files[1]['base64'] = 'TQ=='
        with self.assertRaises(ValueError):
            self.bridge.handle(payload)
        self.first.send.assert_called_once()

    def test_refresh_only_expiring_account(self):
        self.a._grant.expires_at = 1
        old = self.a._grant
        refreshed = Mock(access_token='TEST-only', expires_at=10**10, allow_send=True)
        with patch.object(connect.google_auth, 'refresh', return_value=refreshed) as refresh, \
                patch.object(connect.gmail, 'Gmail', return_value=provider(ADDRESS)) as factory:
            self.a.client()
            self.b.client()
            factory.assert_called_once_with('TEST-only', ADDRESS)
            refresh.assert_called_once_with({}, old)


class TestSetup(unittest.TestCase):
    def test_two_accounts_and_default_read_only(self):
        answers = ['g', ADDRESS, '', '/TEST/client.json', 'y', 'i', OTHER, '', 'imap.example.test',
                   '993', OTHER, 'TEST-password', '']
        with patch.object(connect, 'prompt', side_effect=answers), \
                patch.object(Path, 'read_bytes', return_value=b'{"installed": {}}'), \
                patch.object(connect.google_auth, 'authorize') as authorize, \
                patch.object(connect.gmail, 'Gmail', return_value=provider(ADDRESS)), \
                patch.object(connect.standard_mail, 'StandardMail', return_value=provider(OTHER)) as standard:
            bridge = connect.setup(None)
            self.assertEqual(len(bridge.accounts), 2)
            self.assertTrue(all(not a.allow_send for a in bridge.accounts.values()))
            self.assertNotIn('smtp_host', standard.call_args.kwargs)
            authorize.assert_called_once_with({'installed': {}}, allow_send=False)

    def test_terminal_is_bidirectional_and_password_echo_restored(self):
        primary, secondary = pty.openpty()
        self.addCleanup(os.close, primary)
        with io.TextIOWrapper(io.FileIO(secondary, 'r+'), encoding='utf-8', write_through=True) as tty:
            before = termios.tcgetattr(tty)
            def enter():
                self.assertFalse(termios.tcgetattr(tty)[3] & termios.ECHO)
                return 'TEST-input\n'
            with patch.object(tty, 'readline', side_effect=enter):
                self.assertEqual(connect.prompt(tty, 'TEST', hidden=True), 'TEST-input')
            self.assertEqual(termios.tcgetattr(tty), before)


if __name__ == '__main__':
    unittest.main()
