"""TEST. All platform framework imports are replaced before creating a vault."""
from contextlib import contextmanager
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from providers import vault


class VaultTests(unittest.TestCase):
    @contextmanager
    def secret(self):
        gi, repository = Mock(), Mock()
        service = repository.Secret
        owner = repository.Gio.bus_get_sync.return_value.call_sync.return_value
        owner.unpack.return_value = (True,)
        collection = service.Collection.for_alias_sync.return_value
        collection.get_locked.return_value = False
        collection.search_sync.return_value = []
        with patch.dict(sys.modules, {'gi': gi, 'gi.repository': repository}), \
                patch.dict('os.environ', {'DBUS_SESSION_BUS_ADDRESS': 'TEST-ONLY'}):
            yield service, collection, owner

    def test_secret_service_does_not_start_or_unlock_vault(self):
        with self.secret() as (secret, collection, owner):
            owner.unpack.return_value = (False,)
            with self.assertRaises(RuntimeError):
                vault.SecretService('TEST')
            secret.Service.get_sync.assert_not_called()
            owner.unpack.return_value = (True,)
            collection.get_locked.return_value = True
            with self.assertRaises(RuntimeError):
                vault.SecretService('TEST')
            collection.search_sync.assert_not_called()
            secret.Service.get_sync.return_value.unlock_sync.assert_not_called()

    def test_scoped_lookup_and_replacement(self):
        with self.secret() as (secret, collection, _):
            backend = vault.SecretService('TEST')
            self.assertIsNone(backend.read())
            backend.write('TEST')
            secret.Item.create_sync.assert_called_once()
            collection.search_sync.assert_called_with(backend.schema, {'instance': 'TEST'}, secret.SearchFlags.ALL)
            item = Mock()
            item.get_locked.return_value = False
            collection.search_sync.return_value = [item]
            item.get_secret.return_value.get_text.return_value = 'TEST'
            self.assertEqual(backend.read(), 'TEST')
            backend.write('TEST-new')
            item.set_secret_sync.assert_called_once()
            backend.write(None)
            item.delete_sync.assert_called_once()
            collection.search_sync.return_value = [item, item]
            with self.assertRaises(RuntimeError):
                backend.read()

    def test_mac_noninteractive_keychain_access(self):
        auth, security, foundation = Mock(), Mock(), Mock()
        with patch.dict(sys.modules, {'LocalAuthentication': auth, 'Security': security,
                                      'Foundation': foundation}):
            backend = vault.Keychain('TEST')
            context = auth.LAContext.alloc.return_value.init.return_value
            context.setInteractionNotAllowed_.assert_called_once_with(True)
            self.assertIs(backend.query[security.kSecAttrSynchronizable], False)
            self.assertEqual(backend.query[security.kSecAttrService], vault.SERVICE)
            security.SecItemCopyMatching.return_value = security.errSecItemNotFound, None
            self.assertIsNone(backend.read())
            security.SecItemUpdate.return_value = security.errSecItemNotFound
            security.SecItemAdd.return_value = security.errSecSuccess, None
            backend.write('TEST')
            security.SecItemAdd.assert_called_once()
            security.SecItemCopyMatching.return_value = security.errSecSuccess, b'TEST'
            self.assertEqual(backend.read(), 'TEST')
            security.SecItemDelete.return_value = security.errSecSuccess
            backend.write(None)
            security.SecItemDelete.assert_called_once()
            security.SecItemCopyMatching.return_value = security.errSecInteractionNotAllowed, None
            with self.assertRaises(RuntimeError):
                backend.read()

    def test_origin_isolation_and_compare_before_write(self):
        one = vault.Vault('/TEST', 'https://one.example.test')
        two = vault.Vault('/TEST', 'https://two.example.test')
        self.assertNotEqual(one.namespace, two.namespace)
        backend = Mock()
        backend.read.return_value = '{"id":"later"}'
        with patch.object(one, '_backend', return_value=backend):
            with self.assertRaises(RuntimeError):
                one.replace({'id': 'earlier'}, {})
            backend.write.assert_not_called()


if __name__ == '__main__':
    unittest.main()
