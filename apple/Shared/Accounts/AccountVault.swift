import Foundation
import Security

/// The app chooses a random, installation-local namespace. One atomic Keychain
/// entry per address. Disconnect erases the credential and leaves only an
/// opaque binding so the same address at a different provider cannot inherit
/// an old draft. No access group, synchronization or migration to new devices.
struct AccountVault: Sendable {
    private struct Entry: Codable {
        let binding: String
        let login: MailLogin?
    }
    let installation: UUID
    private var base: [String:Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "org.dayfold.mail.device." + installation.uuidString,
            kSecUseDataProtectionKeychain as String: true,
            kSecAttrSynchronizable as String: false
        ]
    }

    private func stored(_ filter: String? = nil) throws -> [String:Entry] {
        var query = base
        if let filter { query[kSecAttrAccount as String] = filter }
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        query[kSecReturnAttributes as String] = true
        query[kSecReturnData as String] = true
        var rows: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &rows)
        if status == errSecItemNotFound { return [:] }
        guard status == errSecSuccess, let found = rows as? [[String:Any]] else { throw AccountProblem.locked }
        var result = [String:Entry]()
        for row in found {
            guard let key = row[kSecAttrAccount as String] as? String,
                  let data = row[kSecValueData as String] as? Data,
                  let entry = try? JSONDecoder().decode(Entry.self,from:data),
                  result[key] == nil else { throw AccountProblem.unavailable }
            if let account = entry.login?.account {
                guard key == account.addressKey && entry.binding == account.id else { throw AccountProblem.unavailable }
            }
            result[key] = entry
        }
        return result
    }

    func read() throws -> [MailLogin] {
        try stored().values.compactMap(\.login).sorted { $0.account.address < $1.account.address }
    }

    @discardableResult
    func validate(_ account: MailAccount, replacing: String?) throws -> Bool {
        let existing = try stored(account.addressKey)[account.addressKey]
        if let existing {
            guard existing.binding == account.id else { throw AccountProblem.changed }
            if existing.login != nil && replacing == nil { throw AccountProblem.duplicate }
        }
        if let replacing, replacing != account.id || existing?.login == nil { throw AccountProblem.changed }
        return existing != nil
    }

    func write(_ login: MailLogin?, account: MailAccount, replacing: String?) throws {
        guard login?.account == account || (login == nil && replacing != nil) else { throw AccountProblem.changed }
        let exists = try validate(account,replacing:replacing)
        let data = try JSONEncoder().encode(Entry(binding:account.id,login:login))
        var query = base
        query[kSecAttrAccount as String] = account.addressKey
        let attrs = [
            kSecValueData as String: data as CFTypeRef,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        let status: OSStatus
        if exists {
            status = SecItemUpdate(query as CFDictionary, attrs as CFDictionary)
        } else {
            query.merge(attrs) { _, new in new }
            status = SecItemAdd(query as CFDictionary,nil)
        }
        guard status == errSecSuccess else { throw AccountProblem.locked }
    }
}
