import Foundation

final class StandardIMAP {
    private let wire: StandardWire
    private var sequence = 0
    private var validity: UInt32 = 0
    private var count = 0

    init(_ wire: StandardWire) { self.wire = wire }

    private func command(_ value: String, login: Bool = false,
                         receive: (String) async throws -> Void) async throws {
        sequence += 1
        let tag = "A\(sequence)"
        try await wire.command("\(tag) \(value)")
        for _ in 0..<512 {
            let line = try await wire.line()
            let parts = line.split(separator: " ", maxSplits: 2)
            guard parts.count >= 2 else { throw StandardFailure.malformed }
            if parts.count == 3, parts[2].uppercased().hasPrefix("[READ-WRITE]") {
                throw StandardFailure.refused
            }
            if parts[0] == tag {
                // RFC 5530. Only the matching LOGIN completion can establish
                // rejected credentials. Never infer this from human text,
                // a temporary refusal, or lack of access to a mailbox.
                if login, parts[1].uppercased() == "NO", parts.count == 3,
                   parts[2].prefix(while: { $0 != " " }).uppercased() == "[AUTHENTICATIONFAILED]" {
                    throw StandardFailure.authentication
                }
                guard parts[1].uppercased() == "OK" else { throw StandardFailure.refused }
                return
            }
            guard parts[0] == "*", !["BYE", "BAD", "NO"].contains(parts[1].uppercased()) else {
                throw StandardFailure.refused
            }
            try await receive(line)
        }
        throw StandardFailure.limit
    }

    func open(username: String, password: String) async throws {
        try wire.startTLS()
        let greeting = try await wire.line()
        guard greeting.uppercased().hasPrefix("* OK ") else { throw StandardFailure.refused }
        func quote(_ value: String) -> String {
            let escaped = value.replacingOccurrences(of: "\\", with: "\\\\")
                .replacingOccurrences(of: "\"", with: "\\\"")
            return "\"" + escaped + "\""
        }
        try await command("LOGIN \(quote(username)) \(quote(password))", login: true) { line in
            let kind = line.split(separator: " ", maxSplits: 2)[1].uppercased()
            guard ["CAPABILITY", "OK"].contains(kind) else { throw StandardFailure.malformed }
        }

        var exists: Int?
        try await command("EXAMINE INBOX") { line in
            let parts = line.uppercased().split(separator: " ", maxSplits: 3)
            if parts.count == 3, parts[2] == "EXISTS" {
                guard let n = UInt32(parts[1]), exists == nil else { throw StandardFailure.malformed }
                exists = Int(n)
            } else if parts.count == 4, parts[1] == "OK", parts[2] == "[UIDVALIDITY" {
                guard let end = parts[3].firstIndex(of: "]"),
                      let n = UInt32(parts[3][..<end]), n > 0, validity == 0 else { throw StandardFailure.malformed }
                validity = n
            } else {
                guard ["OK", "FLAGS", "CAPABILITY"].contains(parts[1]) ||
                        (parts.count == 3 && parts[2] == "RECENT") else { throw StandardFailure.malformed }
            }
        }
        guard let exists, validity > 0 else { throw StandardFailure.malformed }
        count = exists
    }

    private func fetch(_ command: String, raw: Bool,
                       consume: (Int, StandardFetch) throws -> Void) async throws {
        try await self.command(command) { line in
            let parts = line.split(separator: " ", maxSplits: 3)
            if parts[1].uppercased() == "OK" { return }
            // A changing sequence map cannot establish a complete ordered
            // batch. Abort this snapshot if the mailbox changes mid-fetch.
            guard parts.count == 4, let index = UInt32(parts[1]), index > 0, Int(index) <= count,
                  parts[2].uppercased() == "FETCH", parts[3].first == "(" else {
                throw StandardFailure.malformed
            }
            let entry = try await StandardFetch.read(String(parts[3].dropFirst()), raw: raw, wire: wire)
            if entry.flags != nil && entry.header == nil && entry.text == nil && entry.raw == nil && entry.date == nil {
                return // unsolicited flag update, never counted as a complete row
            }
            try consume(Int(index), entry)
        }
    }

    func latest(limit: Int) async throws -> [MailPreview] {
        let fields = "FROM SUBJECT MESSAGE-ID CONTENT-TYPE CONTENT-TRANSFER-ENCODING CONTENT-DISPOSITION"
        let items = "UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (\(fields))] BODY.PEEK[TEXT]<0.2048>"
        let first = max(1, count - limit + 1)
        var upper = count
        var result: [MailPreview] = []
        var prior: UInt32?
        while upper >= first {
            let lower = max(first, upper - 19)
            var batch: [Int: StandardFetch] = [:]
            try await fetch("FETCH \(lower):\(upper) (\(items))", raw: false) { index, entry in
                guard (lower...upper).contains(index), batch[index] == nil else { throw StandardFailure.malformed }
                batch[index] = entry
            }
            for index in stride(from: upper, through: lower, by: -1) {
                guard let row = batch[index], let uid = row.uid,
                      prior.map({ uid < $0 }) ?? true else { throw StandardFailure.malformed }
                result.append(try row.preview(validity: validity))
                prior = uid
            }
            upper = lower - 1
        }
        return result
    }

    func message(validity expected: UInt32, uid: UInt32) async throws -> Data {
        guard expected == validity, count > 0 else { throw StandardFailure.unavailable }
        var found: Data?
        try await fetch("UID FETCH \(uid) (UID BODY.PEEK[])", raw: true) { _, entry in
            guard found == nil, entry.uid == uid, let bytes = entry.raw, !bytes.isEmpty else {
                throw StandardFailure.malformed
            }
            found = bytes
        }
        guard let found else { throw StandardFailure.unavailable }
        return found
    }
}
