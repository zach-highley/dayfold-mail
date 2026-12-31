"""TEST. Synthetic MIME and HTTP only. No network, accounts, files or actual sends."""
from base64 import urlsafe_b64decode, urlsafe_b64encode
from email import policy
from email.parser import BytesParser
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gmail

ADDRESS = 'sender@example.test'
PROFILE = {'emailAddress': ADDRESS, 'historyId': '148'}
TOKEN = 'TEST-token'
PAYLOAD = {'from': ADDRESS, 'to': ['one+test@example.test'], 'cc': ['two@example.test'],
           'bcc': ['three@example.test'], 'subject': 'TEST status', 'text': 'TEST hello 📨'}


def encoded(value):
    return urlsafe_b64encode(value).decode().rstrip('=')


def message(*parts):
    headers = {'From': 'Example <reply@example.test>', 'Subject': PAYLOAD['subject'],
               'Message-ID': '<test@example.test>', 'References': '<first@example.test>'}
    return {'id': 'a1', 'threadId': 'b2', 'labelIds': ['INBOX', 'UNREAD'],
            'historyId': '148', 'internalDate': '1680000000', 'snippet': 'TEST snippet',
            'payload': {'mimeType': 'multipart/mixed', 'parts': parts,
                        'headers': [{'name': k, 'value': v} for k, v in headers.items()]}}


class GmailTests(unittest.TestCase):
    def setUp(self):
        connection = patch.object(gmail, 'HTTPSConnection')
        self.factory = connection.start()
        self.addCleanup(connection.stop)
        self.conn = self.factory.return_value
        self.client = gmail.Gmail(TOKEN, ADDRESS)

    def respond(self, *items):
        responses = []
        for item in items:
            status, data = item if isinstance(item, tuple) else (200, item)
            response = unittest.mock.Mock(status=status)
            response.read.return_value = data if isinstance(data, bytes) else json.dumps(data).encode()
            responses.append(response)
        self.conn.getresponse.side_effect = responses
        return responses

    def query(self, index=-1):
        return parse_qs(urlsplit(self.conn.request.call_args_list[index].args[1]).query)

    def test_inbox_pagination_with_pinned_profile(self):
        self.respond(PROFILE, {'messages': [{'id': 'a1', 'threadId': 'b2'}], 'nextPageToken': 'a+b/='}, {})
        page = self.client.inbox(limit=42)
        self.assertEqual(page['messages'][0]['id'], 'a1')
        self.assertEqual(self.query(), {'labelIds': ['INBOX'], 'maxResults': ['42']})
        self.assertEqual(self.client.inbox(page['nextPageToken'])['messages'], [])
        self.assertEqual(self.query()['pageToken'], ['a+b/='])
        self.factory.assert_called_with('gmail.googleapis.com', timeout=30)
        self.assertEqual(self.conn.close.call_count, 3)
        for call in self.conn.request.call_args_list:
            method, path, body, headers = call.args
            self.assertEqual(method, 'GET')
            self.assertTrue(path.startswith('/gmail/v1/users/me/'))
            self.assertNotIn(TOKEN, path)
            self.assertIsNone(body)
            self.assertEqual(headers['Authorization'], 'Bearer ' + TOKEN)

    def test_address_case_keeps_configured_account_spelling(self):
        self.respond(dict(PROFILE, emailAddress=ADDRESS.upper()))
        self.assertEqual(self.client.profile()['emailAddress'], ADDRESS)

    def test_visible_reply_all_only(self):
        data = message()
        data['payload']['headers'].extend([
            {'name': 'To', 'value': '"TEST, Person" <one@example.test>,\r\n two@example.test'},
            {'name': 'cc', 'value': 'three@example.test'},
            {'name': 'Bcc', 'value': 'hidden@example.test'}])
        self.respond(PROFILE, data)
        result = self.client.message('a1')
        self.assertEqual(result['to'], ['one@example.test', 'two@example.test'])
        self.assertEqual(result['cc'], ['three@example.test'])
        self.assertNotIn('hidden@', json.dumps(result))

    def test_reply_all_unavailable_on_ambiguous_or_truncated_fields(self):
        start = [('From', 'one@example.test'), ('To', 'two@example.test')]
        for key, value in [
                ('To', 'duplicate@example.test'), ('Reply-To', 'a@example.test, b@example.test'),
                ('Cc', 'ok@example.test, bad'), ('Cc', 'truncated@example.test,'),
                ('Cc', 'a@example.test\r\nBcc: hidden@example.test'),
                ('Cc', 'TEST <three@example.test'),
                ('Cc', ','.join(f'user{i}@example.test' for i in range(49)))]:
            self.assertEqual(gmail.reply_fields(start + [(key, value)]), {})

    def test_no_access_on_wrong_account(self):
        wrong = dict(PROFILE, emailAddress='different@example.test')
        self.respond(wrong, wrong)
        for action in (self.client.inbox, lambda: self.client.send(PAYLOAD, confirmed=True)):
            with self.assertRaises(gmail.GmailError):
                action()
        self.assertEqual(self.conn.request.call_count, 2)
        for call in self.conn.request.call_args_list:
            self.assertEqual(call.args[:2], ('GET', '/gmail/v1/users/me/profile'))

    def test_history_pages_and_expiry(self):
        self.respond(PROFILE, {'historyId': '200', 'nextPageToken': 'more'}, (404, b'TEST private'))
        page = self.client.history('148')
        self.assertEqual(page['history'], [])
        with self.assertRaises(gmail.GmailError) as raised:
            self.client.history('148', page['nextPageToken'])
        self.assertEqual(raised.exception.status, 404)
        self.assertNotIn('private', str(raised.exception))
        self.assertEqual(self.query()['startHistoryId'], ['148'])
        self.assertEqual(self.query()['pageToken'], ['more'])

    def test_metadata_and_raw(self):
        raw = b'Subject: TEST\r\n\r\nBody'
        self.respond(PROFILE, message(), {'id': 'a1', 'raw': encoded(raw)})
        summary = self.client.summary('a1')
        self.assertEqual(summary['headers']['subject'], PAYLOAD['subject'])
        self.assertNotIn('text', summary)
        self.assertNotIn('attachments', summary)
        self.assertEqual(self.query()['format'], ['metadata'])
        self.assertIn('From', self.query()['metadataHeaders'])
        self.assertEqual(self.client.mime('a1'), raw)
        self.assertEqual(self.query()['format'], ['raw'])

    def test_plain_preferred_and_attachments(self):
        plain = {'mimeType': 'text/plain', 'body': {'data': encoded(b'TEST caf\xe9')},
                 'headers': [{'name': 'Content-Type', 'value': 'text/plain; charset=iso-8859-1'}]}
        html = {'mimeType': 'text/html', 'body': {'data': encoded(b'<i>html</i>')}}
        inline = {'mimeType': 'text/plain', 'filename': 'a.txt', 'body': {'data': encoded(b'file')}}
        file = {'mimeType': 'image/png', 'filename': 'b.png', 'body': {'attachmentId': 'z_Z-0', 'size': 3}}
        data = message({'mimeType': 'multipart/alternative', 'parts': [html, plain]}, inline, file)
        self.respond(PROFILE, data, data, {'data': encoded(b'\xff\x00\x01')})
        result = self.client.message('a1')
        self.assertEqual(result['text'], 'TEST café')
        a, b = result['attachments']
        self.assertEqual(self.client.attachment('a1', a['id']), b'file')
        self.assertEqual(b, {'id': 'z_Z-0', 'filename': 'b.png', 'mimeType': 'image/png', 'size': 3})
        self.assertEqual(self.client.attachment('a1', b['id']), b'\xff\x00\x01')
        self.assertTrue(self.conn.request.call_args.args[1].endswith('a1/attachments/z_Z-0'))

    def test_external_html_body_remains_text(self):
        html = b'<head><style>css</style></head><script>private</script><p>TEST &amp; text</p><img src="x">'
        self.respond(PROFILE, message({'mimeType': 'text/html', 'body': {'attachmentId': 'z'}}),
                     {'data': encoded(html)})
        self.assertEqual(self.client.message('a1')['text'], 'TEST & text')
        self.assertEqual(self.conn.request.call_count, 3)

    def test_related_inline_image_after_plain_is_lazy_and_uses_visible_part(self):
        html = (b'<p><strong>TEST rich</strong></p><img src="cid:TEST%40example.test">'
                b'<img src="https://images.example.test/TEST.png">')
        data = message(
            {'mimeType': 'application/pdf', 'filename': 'TEST.pdf', 'body': {'attachmentId': 'pdf'}},
            {'mimeType': 'multipart/alternative', 'parts': [
                {'mimeType': 'text/plain', 'body': {'data': encoded(b'TEST plain')}},
                {'mimeType': 'multipart/related', 'parts': [
                    {'mimeType': 'text/html', 'body': {'attachmentId': 'body', 'size': len(html)}},
                    {'mimeType': 'image/png', 'headers': [{'name': 'Content-ID', 'value': '<TEST@example.test>'}],
                     'body': {'attachmentId': 'picture', 'size': 3}}]}]})
        self.respond(PROFILE, data, {'data': encoded(html)}, {'data': encoded(b'IMG')})
        result = self.client.message('a1')
        self.assertEqual(result['text'], 'TEST plain')
        self.assertEqual(result['html'], html.decode())
        self.assertEqual(result['cids'], {'TEST@example.test': '2'})
        runs = [r for b in result['blocks'] for r in b['runs']]
        self.assertIn({'text': 'TEST rich', 'bold': True}, runs)
        self.assertEqual([r['image'] for r in runs if 'image' in r],
                         ['part:2', 'https://images.example.test/TEST.png'])
        self.assertEqual(self.conn.request.call_count, 3)
        self.assertTrue(self.conn.request.call_args.args[1].endswith('/attachments/body'))
        picture = result['attachments'][1]
        self.assertEqual(picture['filename'], 'image-2.png')
        self.assertEqual(self.client.attachment('a1', picture['id']), b'IMG')
        self.assertTrue(self.conn.request.call_args.args[1].endswith('/attachments/picture'))

    def test_ambiguous_cid_and_attached_html_never_become_reader_content(self):
        image = {'mimeType': 'image/jpeg', 'headers': [{'name': 'content-id', 'value': '<TEST>'}],
                 'body': {'data': encoded(b'IMG'), 'size': 3}}
        data = message({'mimeType': 'text/html', 'body': {'data': encoded(b'<p>TEST</p><img src="cid:TEST">')}},
                       image, image, {'mimeType': 'text/html', 'filename': 'file.html',
                                      'body': {'data': encoded(b'<p>ATTACHED</p>')}})
        self.respond(PROFILE, data, data)
        result = self.client.message('a1')
        self.assertEqual(result['text'], 'TEST')
        self.assertEqual(result['cids'], {})
        self.assertNotIn('ATTACHED', result['html'])
        self.assertNotIn('part:', str(result['blocks']))
        self.assertNotIn('ATTACHED', str(result['blocks']))
        self.assertEqual(len(result['attachments']), 3)
        self.assertEqual(self.client.attachment('a1', result['attachments'][1]['id']), b'IMG')

    def test_optional_html_failure_and_size_limits_preserve_plain(self):
        plain = {'mimeType': 'text/plain', 'body': {'data': encoded(b'TEST fallback')}}
        html = {'mimeType': 'text/html', 'body': {'attachmentId': 'body'}}
        large = dict(html, body={'attachmentId': 'big', 'size': gmail.HTML_LIMIT + 1})
        bad = dict(html, body={'data': '==='})
        self.respond(PROFILE, message(large, plain), message(bad, plain), message(plain, html), (404, {}))
        for _ in range(3):
            result = self.client.message('a1')
            self.assertEqual(result['text'], 'TEST fallback')
            self.assertNotIn('blocks', result)
        self.assertEqual(self.conn.request.call_count, 5)

    def test_attachment_disposition_and_multipart_limits(self):
        attached = {'mimeType': 'multipart/alternative',
                    'headers': [{'name': 'Content-Disposition', 'value': 'attachment'}],
                    'parts': [{'mimeType': 'text/html', 'body': {'attachmentId': 'private'}}]}
        plain = {'mimeType': 'text/plain', 'body': {'data': encoded(b'TEST')}}
        self.respond(PROFILE, message(plain, attached), message(*([plain] * 512)))
        self.assertNotIn('blocks', self.client.message('a1'))
        with self.assertRaises(gmail.GmailError):
            self.client.message('a1')
        self.assertEqual(self.conn.request.call_count, 3)

    def test_large_html_only_clipping_is_visible(self):
        raw = b'<p>TEST</p>' + b' ' * gmail.HTML_LIMIT
        self.respond(PROFILE, message({'mimeType': 'text/html', 'body': {'data': encoded(raw)}}))
        result = self.client.message('a1')
        self.assertEqual(result['text'], 'TEST\n\n[Message clipped]')
        self.assertNotIn('blocks', result)

    def test_no_implicit_or_malformed_send(self):
        for flag in [False, None, 1, 'true']:
            with self.assertRaises(gmail.GmailError):
                self.client.send(PAYLOAD, confirmed=flag)
        for edit in [{'from': 'different@example.test'}, {'subject': 'x\r\nBcc: x@example.test'},
                     {'to': ['name <x@example.test>']}, {'to': ['a@example.test,b@example.test']},
                     {'cc': ['ONE+Test@example.test']}, {'bcc': 'x@example.test'}]:
            with self.assertRaises(gmail.GmailError):
                self.client.send({**PAYLOAD, **edit}, confirmed=True)
        with self.assertRaises(gmail.GmailError):
            self.client.send(PAYLOAD, confirmed=True, attachments=[{'filename': '../bad'}])
        self.factory.assert_not_called()

    def test_threaded_send_and_attachment(self):
        receipt = {'id': 'a2', 'threadId': 'b2'}
        self.respond(PROFILE, message(), receipt)
        files = [{'filename': 'TEST.txt', 'mimeType': 'text/plain', 'data': b'TEST attachment'}]
        result = self.client.send(PAYLOAD, confirmed=True, reply_to='a1', attachments=files)
        self.assertEqual(result, receipt)
        method, path, body, _ = self.conn.request.call_args.args
        self.assertEqual((method, path), ('POST', '/gmail/v1/users/me/messages/send'))
        submission = json.loads(body)
        self.assertEqual(submission['threadId'], 'b2')
        msg = BytesParser(policy=policy.default).parsebytes(urlsafe_b64decode(submission['raw']))
        self.assertEqual(msg['In-Reply-To'], '<test@example.test>')
        self.assertEqual(msg['References'], '<first@example.test> <test@example.test>')
        for k in ('to', 'cc', 'bcc'):
            self.assertEqual(msg[k], PAYLOAD[k][0])
        self.assertEqual(msg.get_body().get_content().strip(), PAYLOAD['text'])
        self.assertEqual(next(msg.iter_attachments()).get_payload(decode=True), files[0]['data'])

    def test_mismatched_subject_and_malformed_references_fail_closed(self):
        bad = message()
        bad['payload']['headers'][-1]['value'] += '\nBcc: someone@example.test'
        self.respond(PROFILE, message(), PROFILE, bad)
        for subject in ('wrong', PAYLOAD['subject']):
            with self.assertRaises(gmail.GmailError):
                self.client.send(dict(PAYLOAD, subject=subject), confirmed=True, reply_to='a1')
        self.assertTrue(all(c.args[0] == 'GET' for c in self.conn.request.call_args_list))

    def test_reply_prefix_long_parent_and_exact_selected_bytes(self):
        parent = message()
        token = '<' + 'TEST'*30 + '@example.test>'
        parent['payload']['headers'][2]['value'] = token
        parent['payload']['headers'][3]['value'] = '<first@example.test>\r\n <second@example.test>'
        self.respond(PROFILE, parent, {'id':'a2', 'threadId':'b2'})
        files = [dict(filename='TEST café.txt', mimeType='text/plain', data=b'\x00\xfe\n'),
                 dict(filename='empty.bin', mimeType='application/octet-stream', data=b'')]
        draft = dict(PAYLOAD, subject='Re: ' + PAYLOAD['subject'])
        self.client.send(draft, confirmed=True, reply_to='a1', attachments=files)
        body = json.loads(self.conn.request.call_args.args[2])
        raw = urlsafe_b64decode(body['raw'])
        self.assertIn(('In-Reply-To: ' + token).encode(), raw)
        msg = BytesParser(policy=policy.default).parsebytes(raw)
        self.assertEqual(msg['Subject'], draft['subject'])
        self.assertEqual(msg['References'], '<first@example.test> <second@example.test> ' + token)
        self.assertEqual([(f.get_filename(), f.get_payload(decode=True)) for f in msg.iter_attachments()],
                         [(f['filename'], f['data']) for f in files])

    def test_stale_or_ambiguous_parent_does_not_submit(self):
        for edit in [dict(labelIds=['TRASH']), dict(id='other'), dict(threadId='../')]:
            self.respond(PROFILE, dict(message(), **edit))
            with self.assertRaises(gmail.GmailError):
                self.client.send(PAYLOAD, reply_to='a1', confirmed=True)
        for value in ['', '<one@example.test> <two@example.test>', 'TEST@example.test',
                      '<TEST@example.test>\r\nBcc: hidden@example.test', '<bad@.example.test>']:
            original = message()
            original['payload']['headers'][2]['value'] = value
            self.respond(PROFILE, original)
            with self.assertRaises(gmail.GmailError):
                self.client.send(PAYLOAD, reply_to='a1', confirmed=True)
        self.assertTrue(all(c.args[0] == 'GET' for c in self.conn.request.call_args_list))

    def test_invalid_mime_files_rejected_before_access(self):
        valid = dict(filename='TEST.pdf', mimeType='application/pdf', data=b'TEST')
        for files in [[dict(valid, mimeType='MESSAGE/rfc822')], [dict(valid, mimeType='multipart/mixed')],
                      [dict(valid, filename='bad:name')], [dict(valid, filename='=?utf-8?q?TEST?=')],
                      [dict(valid, extra=True)], [valid]*6,
                      [valid, dict(valid, filename='test.PDF')], [dict(valid, data='TEST')]]:
            with self.assertRaises(gmail.GmailError):
                self.client.send(PAYLOAD, confirmed=True, attachments=files)
        self.factory.assert_not_called()

    def test_no_send_retries_or_sensitive_errors(self):
        responses = self.respond(PROFILE, (503, b'TEST private'))
        with self.assertRaises(gmail.GmailError) as raised:
            self.client.send(PAYLOAD, confirmed=True)
        self.assertEqual(raised.exception.status, 503)
        responses[-1].read.assert_not_called()
        self.assertEqual(self.conn.request.call_count, 2)
        self.conn.request.side_effect = OSError(TOKEN)
        with self.assertRaises(gmail.GmailError) as raised:
            self.client.profile()
        self.assertNotIn(TOKEN, str(raised.exception))

    def test_empty_text_falls_back_to_html(self):
        self.respond(PROFILE, message({'mimeType': 'text/plain', 'body': {}},
                                      {'mimeType': 'text/html', 'body': {'data': encoded(b'Hi')}}))
        self.assertEqual(self.client.message('a1')['text'], 'Hi')

    def test_shared_message_builder_and_plain_send(self):
        original = {'headers': {'subject': PAYLOAD['subject'], 'message-id': '<one@example.test>'}}
        message = gmail.build_message(PAYLOAD, ADDRESS, original=original)
        self.assertEqual(message['In-Reply-To'], '<one@example.test>')
        self.factory.assert_not_called()
        self.respond(PROFILE, {'id': 'sent', 'threadId': 'new'})
        self.client.send(PAYLOAD, confirmed=True)
        data = json.loads(self.conn.request.call_args.args[2])
        self.assertEqual(set(data), {'raw'})
        self.assertNotIn(b'In-Reply-To', urlsafe_b64decode(data['raw']))

    def test_request_and_response_validation(self):
        for action in [lambda: self.client.inbox(limit=501), lambda: self.client.mime('../x'),
                       lambda: self.client.attachment('a1', 'x/y'), lambda: gmail.lookup_profile('a\nb')]:
            with self.assertRaises(gmail.GmailError):
                action()
        self.factory.assert_not_called()
        self.respond(PROFILE, {'id': 'a1', 'raw': '!'}, b'not-json', (302, b'redirect'))
        for _ in range(3):
            with self.assertRaises(gmail.GmailError):
                self.client.mime('a1')
        self.assertEqual(self.conn.request.call_count, 4)


if __name__ == '__main__':
    unittest.main()
