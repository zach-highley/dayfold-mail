"""TEST. Synthetic socket responses only. No DNS resolution or external calls."""
from pathlib import Path
import socket
import ssl
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from providers import public_mail, standard_mail

HOST = 'provider.example.test'
PARAMS = dict(address='test@example.test', imapHost=HOST, password='TEST-password',
              smtpHost=HOST, smtpPort=465, allowSend=True)


def answer(address, port=993):
    family = socket.AF_INET6 if ':' in address else socket.AF_INET
    return family, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', (address, port)


class PublicMailTests(unittest.TestCase):
    def setUp(self):
        getaddr = patch.object(socket, 'getaddrinfo')
        inbound = patch.object(socket, 'socket')
        self.resolve = getaddr.start()
        self.socket = inbound.start()
        self.addCleanup(getaddr.stop)
        self.addCleanup(inbound.stop)

    def test_no_url_literal_or_private_name(self):
        for host in ('127.0.0.1', 'localhost', 'mail.local', 'http://mail.test', 'mail.test:993',
                     'mail.test/path', 'mail.test.', 'mail.internal', '[::1]', 'x@foo.example.com'):
            with self.subTest(host=host), self.assertRaises(ValueError):
                public_mail.settings(dict(PARAMS, imapHost=host))
        self.resolve.assert_not_called()

    def test_fail_before_dial_on_mixed_or_unroutable_answers(self):
        for address in ('127.0.0.1', '10.0.0.1', '169.254.169.254', '100.64.0.1', '192.168.1.1',
                        '224.0.0.1', '::1', '::ffff:127.0.0.1', 'fe80::1', 'fc00::1', 'ff02::1'):
            self.resolve.return_value = [answer('11.22.33.44'), answer(address)]
            with self.subTest(address=address), self.assertRaises(ValueError):
                public_mail._connect(HOST, 993, 5)
        self.socket.assert_not_called()

    def test_single_dns_lookup_numeric_connect_and_tls_hostname(self):
        self.resolve.return_value = [answer('11.22.33.44')]
        ctx = Mock(check_hostname=True, verify_mode=ssl.CERT_REQUIRED)
        client = public_mail.IMAP.__new__(public_mail.IMAP)
        client.host, client.port, client.ssl_context = HOST, 993, ctx
        client._create_socket(5)
        self.resolve.assert_called_once_with(HOST+'.', 993, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
        self.socket.return_value.connect.assert_called_once_with(('11.22.33.44', 993))
        ctx.wrap_socket.assert_called_once_with(self.socket.return_value, server_hostname=HOST)

    def test_fixed_ports_and_starttls_order(self):
        self.assertEqual(public_mail.settings(PARAMS)['smtp_tls'], 'ssl')
        with patch.object(public_mail, 'SMTP') as smtp:
            client = standard_mail.StandardMail(**public_mail.settings(dict(PARAMS, smtpPort=587)))
            self.assertTrue(client.check_submission())
            operations = [call[0] for call in smtp.return_value.method_calls]
            self.assertEqual(operations, ['starttls', 'login', 'close'])
            context = smtp.return_value.starttls.call_args.kwargs['context']
            self.assertTrue(context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED)

    def test_implicit_smtp_checks_certificate_before_any_auth(self):
        self.resolve.return_value = [answer('11.22.33.44', 465)]
        direct = public_mail.SMTPS.__new__(public_mail.SMTPS)
        ctx = Mock(check_hostname=True, verify_mode=ssl.CERT_REQUIRED)
        direct.context = ctx
        ctx.wrap_socket.side_effect = ssl.SSLCertVerificationError('TEST')
        with self.assertRaises(ssl.SSLCertVerificationError):
            direct._get_socket(HOST, 465, 5)
        self.socket.return_value.close.assert_called_once()
        self.socket.return_value.sendall.assert_not_called()


if __name__ == '__main__':
    unittest.main()
