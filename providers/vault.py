"""Dayfold only. One encrypted OS credential item per origin and state directory.

Secret Service lookup accesses only the existing default collection and never
requests unlock. macOS uses PyObjC with noninteractive Keychain queries. The
application has no file-based fallback and never passes credentials on argv.
"""
from hashlib import sha256
import json
import os
import sys

SERVICE = 'org.dayfold.mail.connections.v1'


def require(condition):
    if not condition:
        raise RuntimeError('Dayfold credential vault unavailable')


class SecretService:
    def __init__(self, namespace):
        require(os.environ.get("DBUS_SESSION_BUS_ADDRESS"))
        import gi
        gi.require_version('Secret', '1')
        from gi.repository import Gio, GLib, Secret
        # Avoid starting an absent keyring service just to check status.
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        owner = bus.call_sync(
            'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'NameHasOwner', GLib.Variant('(s)', ('org.freedesktop.secrets',)),
            GLib.VariantType.new('(b)'), Gio.DBusCallFlags.NO_AUTO_START, 3000, None)
        require(owner.unpack() == (True,))
        self.secret = Secret
        self.schema = Secret.Schema.new(SERVICE, Secret.SchemaFlags.NONE,
                                        {'instance': Secret.SchemaAttributeType.STRING})
        self.attrs = {'instance': namespace}
        service = Secret.Service.get_sync(Secret.ServiceFlags.NONE)
        self.collection = Secret.Collection.for_alias_sync(
            service, Secret.COLLECTION_DEFAULT, Secret.CollectionFlags.NONE)
        require(self.collection and not self.collection.get_locked())

    def _find(self):
        require(not self.collection.get_locked())
        items = self.collection.search_sync(self.schema, self.attrs, self.secret.SearchFlags.ALL)
        require(len(items) <= 1)
        if items:
            require(not items[0].get_locked())
            return items[0]

    def read(self):
        item = self._find()
        if item is None:
            return None
        require(item.load_secret_sync())
        value = item.get_secret().get_text()
        require(value)
        return value

    def write(self, text):
        item = self._find()
        if text is None:
            if item is not None:
                require(item.delete_sync())
            return
        value = self.secret.Value.new(text, -1, 'text/plain')
        if item is None:
            require(self.secret.Item.create_sync(self.collection, self.schema, self.attrs,
                                                  'Dayfold accounts', value, self.secret.ItemCreateFlags.NONE))
        else:
            require(item.set_secret_sync(value))


class Keychain:
    def __init__(self, namespace):
        import Security
        from LocalAuthentication import LAContext
        context = LAContext.alloc().init()
        context.setInteractionNotAllowed_(True)
        self.api = Security
        self.query = {
            Security.kSecClass: Security.kSecClassGenericPassword,
            Security.kSecAttrService: SERVICE,
            Security.kSecAttrAccount: namespace,
            Security.kSecAttrSynchronizable: False,
            Security.kSecUseAuthenticationContext: context,
        }

    def read(self):
        api = self.api
        status, result = api.SecItemCopyMatching({**self.query, api.kSecReturnData: True}, None)
        if status == api.errSecItemNotFound:
            return None
        require(status == api.errSecSuccess)
        return bytes(result).decode('utf-8')

    def write(self, text):
        api = self.api
        if text is None:
            require(api.SecItemDelete(self.query) in (api.errSecSuccess, api.errSecItemNotFound))
            return
        from Foundation import NSData
        raw = text.encode('utf-8')
        values = {api.kSecValueData: NSData.dataWithBytes_length_(raw, len(raw))}
        status = api.SecItemUpdate(self.query, values)
        if status == api.errSecItemNotFound:
            status, _ = api.SecItemAdd({**self.query, **values}, None)
        require(status == api.errSecSuccess)


class Vault:
    def __init__(self, root, origin):
        self.namespace = sha256(json.dumps([str(root), origin]).encode()).hexdigest()

    def _backend(self):
        require(sys.platform in ('darwin', 'linux'))
        return (Keychain if sys.platform == 'darwin' else SecretService)(self.namespace)

    def read(self):
        text = self._backend().read()
        result = json.loads(text) if text is not None else {}
        require(isinstance(result, dict))
        return result

    def replace(self, expected, updated):
        require(self.read() == expected)
        self._backend().write(json.dumps(updated, separators=(',', ':')) if updated else None)
        require(self.read() == updated)
