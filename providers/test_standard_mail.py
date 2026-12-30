"""TEST only. All servers and account details are synthetic, with network disabled."""
from email.message import EmailMessage
from email.parser import BytesParser
from email import policy
import ssl
import unittest
from unittest.mock import patch

if __package__:
    from .standard_mail import StandardMail, StandardMailError
else:
    from standard_mail import StandardMail, StandardMailError


IN = dict(address='test@example.test', password='TEST_SYNTHETIC', imap_host='imap.example.test',
          imap_port=993, imap_user='test')
OUT = dict(smtp_host='smtp.example.test', smtp_port=587, smtp_user=IN['address'], smtp_tls='starttls')
DRAFT = {'from': IN['address'], 'to': ['one@example.test'], 'cc': [], 'bcc': ['two@example.test'],
         'subject': 'TEST subject', 'text': 'TEST café'}
sample = EmailMessage()
sample['From'] = 'author@example.test'
sample['Subject'] = DRAFT['subject']
sample['Message-ID'] = '<TEST@example.test>'
sample['To'] = 'TEST <visible@example.test>'
sample['Cc'] = 'other@example.test'
sample['Bcc'] = 'hidden@example.test'
sample.set_content('<script>hidden</script><p>TEST &amp; only</p>', subtype='html')
sample.add_attachment(b'TEST DATA', maintype='application', subtype='octet-stream', filename='../TEST.bin')
RAW = sample.as_bytes()


def fetch(command, ids, fields):
    if command == 'SEARCH':
        assert (ids, fields) == (None, 'UNDELETED')
        return 'OK', [b'1 4 9']
    assert command == 'FETCH' and 'BODY.PEEK[' in fields
    data = RAW if 'PEEK[]' in fields else RAW.split(b'\n\n', 1)[0] + b'\n\n'
    result = []
    for uid in ids.split(','):
        head = (f'1 (UID {uid} FLAGS (\\Flagged) INTERNALDATE "03-Mar-2024 12:30:00 +0000" '
                f'RFC822.SIZE {len(RAW)} BODY[] {{{len(data)}}}')
        result.extend([(head.encode(), data), b')'])
    return 'OK', result


class TestStandard(unittest.TestCase):
    def setUp(self):
        def mock(name):
            replacement = patch(name)
            self.addCleanup(replacement.stop)
            return replacement.start()
        mock('socket.create_connection').side_effect = AssertionError('No network in TEST')
        self.imap = mock('imaplib.IMAP4_SSL')
        self.db = self.imap.return_value.__enter__.return_value
        self.db.login.return_value = self.db.select.return_value = ('OK', [])
        self.db.response.return_value = ('UIDVALIDITY', [b'123'])
        self.db.uid.side_effect = fetch
        self.tls, self.ssl = mock('smtplib.SMTP'), mock('smtplib.SMTP_SSL')
        self.tls.return_value.sendmail.return_value = self.ssl.return_value.sendmail.return_value = {}
        self.client = StandardMail(**IN, **OUT)

    def test_inbox_batches_readonly_headers_and_pages(self):
        self.assertEqual(self.client.profile(), {'emailAddress': IN['address']})
        page = self.client.inbox(limit=2)
        self.db.select.assert_called_with('INBOX', readonly=True)
        context = self.imap.call_args.kwargs['ssl_context']
        self.assertTrue(context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED)
        self.assertEqual(self.db.uid.call_count, 2)
        self.assertIn('HEADER.FIELDS', self.db.uid.call_args.args[2])
        for row in page['messages']:
            self.assertEqual(self.client.summary(row['id'])['headers']['subject'], DRAFT['subject'])
        self.assertEqual(self.db.uid.call_count, 2)
        last = self.client.inbox(page_token=page['nextPageToken'])
        self.assertTrue(last['messages'][0]['id'].endswith('-1'))
        self.assertNotIn('nextPageToken', last)

    def test_related_alternative_and_unnamed_image_download(self):
        data = EmailMessage()
        data.set_content('TEST fallback')
        data.add_alternative('<p><b>TEST rich</b></p><img src="cid:picture@example.test">'
                             '<img src="cid:vector@example.test">', subtype='html')
        related = data.get_payload(1)
        related.add_related(b'TEST IMAGE', maintype='image', subtype='png', cid='<picture@example.test>')
        related.add_related(b'TEST SVG', maintype='image', subtype='svg+xml', cid='<vector@example.test>')
        data.add_attachment('<p>ATTACHED</p>', subtype='html', filename='TEST.html')
        with patch.object(self.client, '_fetch', return_value=(data.as_bytes(), {})):
            result = self.client.message('TEST')
            self.assertEqual(result['text'], 'TEST fallback')
            self.assertNotIn('ATTACHED', str(result['blocks']))
            runs = [r for b in result['blocks'] for r in b['runs']]
            self.assertIn({'text': 'TEST rich', 'bold': True}, runs)
            self.assertEqual([r['image'] for r in runs if 'image' in r], ['part:1'])
            self.assertEqual([f['filename'] for f in result['attachments']],
                             ['image-1.png', 'attachment', 'TEST.html'])
            image = result['attachments'][0]
            self.assertEqual(image['id'], '1.2.2')
            self.assertEqual(self.client.attachment('TEST', image['id']), b'TEST IMAGE')
            with self.assertRaises(StandardMailError):
                self.client.attachment('TEST', '1.2.1')

    def test_oversized_alternative_keeps_plain(self):
        data = EmailMessage()
        data.set_content('TEST fallback')
        data.add_alternative('<p>' + 'x' * (1024 * 1024) + '</p>', subtype='html')
        with patch.object(self.client, '_fetch', return_value=(data.as_bytes(), {})):
            result = self.client.message('TEST')
        self.assertEqual(result['text'], 'TEST fallback')
        self.assertNotIn('blocks', result)

    def test_message_and_attachment_no_mutation(self):
        key = self.client.inbox()['messages'][0]['id']
        msg = self.client.message(key)
        self.assertEqual(msg['text'], 'TEST & only')
        self.assertEqual(msg['to'], ['visible@example.test'])
        self.assertEqual(msg['cc'], ['other@example.test'])
        self.assertNotIn('hidden@', str(msg))
        self.assertEqual(msg['labelIds'], ['INBOX', 'UNREAD', 'STARRED'])
        self.assertEqual(msg['attachments'][0]['filename'], 'TEST.bin')
        self.assertEqual(self.client.attachment(key, '2'), b'TEST DATA')
        self.assertEqual(self.client.mime(key), RAW)
        with self.assertRaises(StandardMailError):
            self.client.attachment(key, '3')
        self.db.response.return_value = ('UIDVALIDITY', [b'124'])
        with self.assertRaises(StandardMailError):
            self.client.message(key)

    def test_managed_scan_one_search_and_uidvalidity_on_resumption(self):
        ids = b' '.join(str(i).encode() for i in range(1, 103))
        self.db.uid.side_effect = lambda cmd, *args: ('OK', [ids]) if cmd == 'SEARCH' else fetch(cmd, *args)
        with patch('time.monotonic', side_effect=[0, 14, 15]):
            self.assertEqual(self.client.scan_headers(), 100)
            self.assertEqual(len(self.client.scan_headers()), 102)
        self.assertEqual([c.args[0] for c in self.db.uid.call_args_list], ['SEARCH', 'FETCH', 'FETCH'])
        with patch('time.monotonic', side_effect=[0, 14]):
            self.assertEqual(self.client.scan_headers(), 100)
        self.db.response.return_value = ('UIDVALIDITY', [b'124'])
        with self.assertRaises(StandardMailError):
            self.client.scan_headers()
        self.assertIsNone(self.client._scan)

    def test_bad_settings_and_confirmation(self):
        for invalid in [dict(smtp_tls='plain'), dict(smtp_port=True), dict(smtp_host='https://example.test')]:
            with self.assertRaises(StandardMailError):
                StandardMail(**IN, **dict(OUT, **invalid))
        for confirmed in [False, 1, 'yes']:
            with self.assertRaises(StandardMailError):
                self.client.send(DRAFT, confirmed=confirmed)
        with self.assertRaises(StandardMailError):
            StandardMail(**IN).send(DRAFT, confirmed=True)
        with self.assertRaises(StandardMailError):
            self.client.send(dict(DRAFT, subject='TEST\nBcc: invalid'), confirmed=True)
        self.tls.assert_not_called()
        self.ssl.assert_not_called()

    def test_tls_fails_closed_without_login_or_send(self):
        self.tls.return_value.starttls.side_effect = RuntimeError(IN['password'])
        with self.assertRaises(StandardMailError) as error:
            self.client.send(DRAFT, confirmed=True)
        self.assertNotIn(IN['password'], str(error.exception))
        self.tls.return_value.login.assert_not_called()
        self.tls.return_value.sendmail.assert_not_called()
        self.ssl.assert_not_called()

    def test_confirmed_reply_once_without_bcc_header(self):
        key = self.client.inbox()['messages'][0]['id']
        result = self.client.send(DRAFT, confirmed=True, reply_to=key)
        self.assertEqual(result['threadId'], key)
        smtp = self.tls.return_value
        self.assertTrue(smtp.starttls.call_args.kwargs['context'].check_hostname)
        self.assertEqual([call[0] for call in smtp.method_calls], ['starttls','login','sendmail','close'])
        sender, recipients, body = smtp.sendmail.call_args.args
        self.assertEqual(sender, DRAFT['from'])
        self.assertEqual(recipients, DRAFT['to'] + DRAFT['bcc'])
        self.assertNotIn(b'Bcc:', body)
        self.assertIn(b'In-Reply-To: <TEST@example.test>', body)

    def test_implicit_encryption_partial_refusal_never_retries(self):
        client = StandardMail(**IN, **dict(OUT, smtp_tls='ssl', smtp_port=465))
        self.ssl.return_value.sendmail.return_value = {'two@example.test': (550, b'TEST')}
        with self.assertRaises(StandardMailError):
            client.send(DRAFT, confirmed=True)
        self.ssl.return_value.sendmail.assert_called_once()
        self.assertTrue(self.ssl.call_args.kwargs['context'].check_hostname)
        self.tls.assert_not_called()

    def test_reply_with_selected_file_and_stale_parent(self):
        key = self.client.inbox()['messages'][0]['id']
        body = dict(DRAFT, subject='Re: ' + DRAFT['subject'])
        selected = dict(filename='TEST new.pdf', mimeType='application/pdf', data=b'TEST\x00file')
        self.client.send(body, confirmed=True, reply_to=key, attachments=[selected])
        sender = self.tls.return_value.sendmail
        contents = BytesParser(policy=policy.default).parsebytes(sender.call_args.args[2])
        self.assertEqual(contents['Subject'], body['subject'])
        self.assertEqual(contents['In-Reply-To'], '<TEST@example.test>')
        self.assertNotIn('Bcc', contents)
        self.assertEqual([(f.get_filename(), f.get_payload(decode=True)) for f in contents.iter_attachments()],
                         [(selected['filename'], selected['data'])])
        self.db.response.return_value = ('UIDVALIDITY', [b'999'])
        with self.assertRaises(StandardMailError):
            self.client.send(body, confirmed=True, reply_to=key, attachments=[selected])
        sender.assert_called_once()

    def test_duplicate_parent_identity_never_reaches_smtp(self):
        key = self.client.inbox()['messages'][0]['id']
        original = b'Message-ID: <unrelated@example.test>\n' + RAW
        with patch.dict(fetch.__globals__, RAW=original):
            with self.assertRaises(StandardMailError):
                self.client.send(DRAFT, confirmed=True, reply_to=key)
        self.tls.assert_not_called()


if __name__ == '__main__':
    unittest.main()
