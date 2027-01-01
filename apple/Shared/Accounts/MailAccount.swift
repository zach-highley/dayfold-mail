import CryptoKit
import Foundation

struct MailPreview: Codable, Sendable {
    let key: String
    let time: Int
    let name, sender, subject, snippet, header: String
    let unread, flagged, important: Bool
    // Only live Gmail metadata can establish this. Never restore eligibility
    // from the on-disk preview cache, including caches from older builds.
    var promotion: Bool? = nil
    private enum CodingKeys: String, CodingKey {
        case key, time, name, sender, subject, snippet, header, unread, flagged, important
    }
}

enum MailProvider: String, Codable, Sendable {
    case google, iCloud, imap
    var name: String {
        switch self {
        case .google: return "Gmail"
        case .iCloud: return "iCloud Mail"
        case .imap: return "IMAP"
        }
    }
}

enum AccountProblem: LocalizedError {
    case invalid, unavailable, locked, busy, duplicate, changed, limited, read, send, applePassword, useGoogle, useApple
    case googleRetry, googleReconnect, googleUnavailable

    static func signIn(_ error: Error, provider: MailProvider) -> Self {
        if let problem = error as? AccountProblem { return problem }
        guard provider == .google else { return .read }
        switch error {
        case GoogleMailError.reconnect: return .googleReconnect
        case GoogleMailError.notConfigured: return .googleUnavailable
        default: return .googleRetry
        }
    }
    var errorDescription: String? {
        switch self {
        case .invalid: return "Check the full email address and the account details."
        case .unavailable: return "Couldn’t open the local mail store. Try again after unlocking this device."
        case .locked: return "Keychain is unavailable. Unlock this device and try again."
        case .busy: return "Wait for the current mail action to finish and try again."
        case .duplicate: return "This mailbox is already here. Choose it in Mail accounts to reconnect."
        case .changed: return "This address is linked to a different account or server. Reconnect the original account."
        case .limited: return "This device supports up to \(MailAccount.maximum) mail accounts."
        case .googleRetry: return "Couldn’t reach Gmail. Check your connection and try Continue with Google again."
        case .googleReconnect: return "Google couldn’t verify this sign-in. Choose the same Google account and review the requested permissions."
        case .googleUnavailable: return "Google sign-in isn’t configured for this build."
        case .read: return "Couldn’t open Inbox. Check your connection, address and app password."
        case .send: return "Inbox works. Check the outgoing server and password, or connect with sending off."
        case .applePassword: return "Use the app-specific password from your Apple Account, including the dashes."
        case .useGoogle: return "Gmail needs Google sign-in. Don’t enter a Google password here."
        case .useApple: return "Choose iCloud Mail to connect your Apple mailbox."
        }
    }
}

struct MailAccount: Codable, Identifiable, Equatable, Sendable {
    let provider: MailProvider
    let address: String
    let imap, smtp, username: String
    let port: Int
    let sending: Bool

    static func identifier(_ fields: [String]) -> String {
        SHA256.hash(data: Data(fields.joined(separator: "\u{0}").utf8)).prefix(16)
            .map { String(format:"%02x",$0) }.joined()
    }

    var id: String { Self.identifier([provider.rawValue, address.lowercased(), imap, username]) }
    var addressKey: String { Self.identifier([address.lowercased()]) }
    var limit: Int { provider == .google ? 50 : 200 }
    static let maximum = 12
    static func canAdd(_ count: Int) -> Bool { (0..<maximum).contains(count) }
    static func iCloudAddress(_ email: String) -> Bool {
        MIMEText.validAddress(email) && appleDomains.contains(String(email.lowercased().split(separator:"@").last ?? ""))
    }
    static let appleDomains = ["icloud.com","me.com","mac.com"]
    static let googleDomains = ["gmail.com","googlemail.com"]

    static func google(_ email: String, sending: Bool) throws -> MailAccount {
        guard MIMEText.validAddress(email) else { throw AccountProblem.invalid }
        return MailAccount(provider:.google, address:email.lowercased(), imap:"", smtp:"",
                           username:"", port:0, sending:sending)
    }

    static func standard(_ provider: MailProvider, email: String, login: String,
                         incoming: String, outgoing: String, port: Int, sending: Bool) throws -> MailAccount {
        let address = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard provider != .google, MIMEText.validAddress(address),
              let domain = address.split(separator:"@").last.map(String.init) else { throw AccountProblem.invalid }
        if googleDomains.contains(domain) { throw AccountProblem.useGoogle }
        if provider == .iCloud {
            guard iCloudAddress(address) else { throw AccountProblem.invalid }
            let local = String(address.prefix(while: { $0 != "@" }))
            return MailAccount(provider:.iCloud, address:address, imap:"imap.mail.me.com",
                               smtp:"smtp.mail.me.com", username:login == address ? address : local, port:587, sending:sending)
        }
        if appleDomains.contains(domain) { throw AccountProblem.useApple }
        let username = login.trimmingCharacters(in: .whitespacesAndNewlines)
        let imap = incoming.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let smtp = sending ? outgoing.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() : ""
        guard !username.contains("\u{0}"), !imap.isEmpty, (port == 465 || port == 587) else { throw AccountProblem.invalid }
        for host in [imap,smtp] where !host.isEmpty {
            let denied = ["localhost","local","internal","onion","home.arpa","test","invalid","example"]
            if denied.contains(where:{ host == $0 || host.hasSuffix("."+$0) }) { throw AccountProblem.invalid }
            if ["imap.gmail.com","smtp.gmail.com","imap.googlemail.com","smtp.googlemail.com"].contains(host) {
                throw AccountProblem.useGoogle
            }
            if ["imap.mail.me.com","smtp.mail.me.com"].contains(host) { throw AccountProblem.useApple }
        }
        return MailAccount(provider:.imap, address:address, imap:imap, smtp:smtp,
                           username:username.isEmpty ? address : username, port:port, sending:sending)
    }

    func appCredential(_ password: String) throws -> Data {
        if provider == .iCloud {
            let value = password.trimmingCharacters(in: .whitespacesAndNewlines)
            guard value.utf8.count == 19, value.range(of:#"^[a-zA-Z0-9]{4}(-[a-zA-Z0-9]{4}){3}$"#,options:.regularExpression) != nil else {
                throw AccountProblem.applePassword
            }
            return Data(value.utf8)
        }
        guard provider == .imap, !password.isEmpty, password.utf8.count <= 1024 else {
            throw AccountProblem.invalid
        }
        return Data(password.utf8)
    }
}

struct MailLogin: Codable, Sendable {
    let account: MailAccount
    let credential: Data

    func adapter() throws -> DeviceProvider {
        switch account.provider {
        case .google:
            return .google(try GoogleMailbox(address:account.address, credential:credential, sending:account.sending))
        case .iCloud,.imap:
            guard let password = String(data:credential,encoding:.utf8) else { throw AccountProblem.invalid }
            do {
                return .standard(try StandardMailbox(imap:account.imap, smtp:account.sending ? account.smtp : nil,
                                      port:account.port, address:account.address, username:account.username, password:password))
            } catch { throw AccountProblem.invalid }
        }
    }
}

enum DeviceProvider: Sendable {
    case google(GoogleMailbox)
    case standard(StandardMailbox)

    func latest(limit:Int) async throws -> InboxRead {
        switch self {
        case let .standard(client): return InboxRead(rows:try await client.latest(limit:limit),incomplete:false)
        case let .google(client): return try await client.latest(limit:limit)
        }
    }

    func read(_ id:String) async throws -> Data {
        switch self {
        case let .standard(client): return try await client.message(id:id)
        case let .google(client): return try await client.message(id:id)
        }
    }

    func send(_ data:Data, recipients:[String], parent:String?) async throws -> Bool {
        switch self {
        case let .standard(client): return try await client.send(data,recipients:recipients)
        case let .google(client): return try await client.send(data,replyTo:parent)
        }
    }
}
