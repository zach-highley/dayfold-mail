import Foundation

actor StandardMailbox {
    typealias Factory = @Sendable (String, Int) -> any StandardTransport
    private let imap: String
    private let smtp: String?
    private let port: Int
    private let address: String
    private let imapUsername: String
    private let smtpUsername: String
    private let password: String
    private let connect: Factory

    init(imap: String, smtp: String?, port: Int, address: String, username: String? = nil,
         password: String, smtpUsername: String? = nil,
         connect: @escaping Factory = { AppleMailTransport(host: $0, port: $1) }) throws {
        guard Self.host(imap), smtp.map(Self.host) ?? true,
              smtp == nil || port == 465 || port == 587, Self.address(address),
              Self.credential(username ?? address), Self.credential(smtpUsername ?? address),
              Self.credential(password) else { throw StandardFailure.invalid }
        self.imap = imap
        self.smtp = smtp
        self.port = port
        self.address = address
        imapUsername = username ?? address
        self.smtpUsername = smtpUsername ?? address
        self.password = password
        self.connect = connect
    }

    static func address(_ value: String) -> Bool {
        let parts = value.split(separator: "@", omittingEmptySubsequences: false)
        guard value.utf8.count <= 254, parts.count == 2, parts[0].utf8.count <= 64,
              host(String(parts[1])) else { return false }
        return parts[0].split(separator: ".", omittingEmptySubsequences: false).allSatisfy {
            !$0.isEmpty && $0.utf8.allSatisfy { alphaNumeric($0) || "_+'%-".utf8.contains($0) }
        }
    }

    private static func alphaNumeric(_ c: UInt8) -> Bool {
        (48...57).contains(c) || (65...90).contains(c) || (97...122).contains(c)
    }

    private static func credential(_ value: String) -> Bool {
        (1...1024).contains(value.utf8.count) && !value.unicodeScalars.contains {
            CharacterSet.controlCharacters.contains($0)
        }
    }

    static func host(_ value: String) -> Bool {
        let labels = value.split(separator: ".", omittingEmptySubsequences: false)
        guard value.utf8.count <= 253, labels.count > 1,
              labels.last?.utf8.contains(where: { (65...90).contains($0) || (97...122).contains($0) }) == true
        else { return false }
        return labels.allSatisfy { part in
            (1...63).contains(part.utf8.count) && part.first != "-" && part.last != "-" &&
                part.utf8.allSatisfy { alphaNumeric($0) || $0 == 45 }
        }
    }

    private func session<T: Sendable>(_ host: String, _ port: Int,
                                      run: (StandardWire) async throws -> T) async throws -> T {
        guard !Task.isCancelled else { throw StandardFailure.cancelled }
        let stream = connect(host, port)
        defer { stream.cancel() }
        return try await withTaskCancellationHandler {
            try await run(StandardWire(stream))
        } onCancel: {
            stream.cancel()
        }
    }

    func latest(limit: Int) async throws -> [MailPreview] {
        guard (1...200).contains(limit) else { throw StandardFailure.invalid }
        return try await session(imap, 993) { wire in
            let client = StandardIMAP(wire)
            try await client.open(username: imapUsername, password: password)
            return try await client.latest(limit: limit)
        }
    }

    func message(id: String) async throws -> Data {
        let key = id.split(separator: ":", omittingEmptySubsequences: false)
        guard id.utf8.count <= 21, key.count == 2, let validity = UInt32(key[0]), validity > 0,
              let uid = UInt32(key[1]), uid > 0, id == "\(validity):\(uid)" else { throw StandardFailure.invalid }
        return try await session(imap, 993) { wire in
            let client = StandardIMAP(wire)
            try await client.open(username: imapUsername, password: password)
            return try await client.message(validity: validity, uid: uid)
        }
    }

    func verifySending() async throws {
        guard let smtp else { throw StandardFailure.invalid }
        try await session(smtp, port) { wire in
            let client = StandardSMTP(wire)
            try await client.open(port: port, username: smtpUsername, password: password)
            try await client.quit()
        }
    }

    func send(_ message: Data, recipients: [String]) async throws -> Bool {
        guard let smtp else { throw StandardFailure.invalid }
        let prepared = try StandardSubmission(message, sender: address, recipients: recipients)
        do {
            return try await session(smtp, port) { wire in
                let client = StandardSMTP(wire)
                try await client.open(port: port, username: smtpUsername, password: password)
                try await client.deliver(prepared)
                return true
            }
        } catch StandardFailure.refused {
            return false
        }
    }
}
