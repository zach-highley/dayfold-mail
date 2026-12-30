"""TLS transports for owner-entered public mail hosts in local setup only."""
from ipaddress import ip_address, ip_network
import imaplib
import re
import smtplib
import socket
import ssl
import time


def hostname(value):
    if (not isinstance(value, str) or not 3 <= len(value) <= 253 or
            not re.fullmatch(r'(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[A-Za-z]{2,63}', value)
            or value.lower().endswith(('.localhost', '.local', '.internal', '.home.arpa', '.onion'))):
        raise ValueError('A public provider hostname is required')
    return value.lower()


def _public(value):
    address = ip_address(value)
    if (not address.is_global or address.is_multicast or address.is_reserved or
            address.is_loopback or address.is_link_local or address.is_unspecified):
        return False
    if address.version == 6:
        return (address in ip_network('2000::/3') and address.sixtofour is None
                and address.teredo is None and address.ipv4_mapped is None)
    return True


def _connect(host, port, timeout):
    # Resolve the absolute name once per connection. Reject mixed answers before
    # dialing anything and pass only checked numeric addresses to the socket.
    host = hostname(host)
    if port not in (993, 465, 587):
        raise ValueError('Invalid mail port')
    answers = socket.getaddrinfo(host + '.', port, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
    if not answers or any(family not in (socket.AF_INET, socket.AF_INET6)
                          or endpoint[1] != port or not _public(endpoint[0])
                          for family, _, _, _, endpoint in answers):
        raise ValueError('Invalid provider address')
    deadline = time.monotonic() + timeout
    for family, kind, proto, _, endpoint in answers:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        sock = socket.socket(family, kind, proto)
        try:
            sock.settimeout(remaining)
            sock.connect(endpoint)
            return sock
        except OSError:
            sock.close()
    raise OSError('Provider unavailable')


def _tls(host, port, timeout, context):
    if not context.check_hostname or context.verify_mode != ssl.CERT_REQUIRED:
        raise ValueError('Verified TLS required')
    sock = _connect(host, port, timeout)
    try:
        return context.wrap_socket(sock, server_hostname=host)
    except Exception:
        sock.close()
        raise


class IMAP(imaplib.IMAP4_SSL):
    def _create_socket(self, timeout):
        return _tls(self.host, self.port, timeout, self.ssl_context)


class SMTP(smtplib.SMTP):
    def _get_socket(self, host, port, timeout):
        # The caller always completes STARTTLS before login.
        return _connect(host, port, timeout)


class SMTPS(smtplib.SMTP_SSL):
    def _get_socket(self, host, port, timeout):
        return _tls(host, port, timeout, self.context)


def settings(values):
    """Only the local unpinned mode may accept user-selected mail servers."""
    address = values['address']
    password = values['password']
    send = values['allowSend']
    if type(send) is not bool or not isinstance(password, str) or not 1 <= len(password) <= 1024:
        raise ValueError('Invalid mail settings')
    user = values.get('imapUser') or address
    result = dict(imap_host=hostname(values['imapHost']), imap_port=993, imap_user=user,
                  public_hosts=True, address=address, password=password)
    if send:
        port = values['smtpPort']
        if type(port) is not int or port not in (465, 587):
            raise ValueError('SMTP requires port 465 or 587')
        result.update(smtp_host=hostname(values['smtpHost']), smtp_port=port,
                      smtp_user=values.get('smtpUser') or address,
                      smtp_tls='ssl' if port == 465 else 'starttls')
    return result
