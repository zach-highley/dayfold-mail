import Foundation

// Accept the app's reviewed, seven-bit RFC 5322 serialization only. The Bcc
// envelope is supplied separately. Never reconstruct it from a MIME header.
struct StandardSubmission {
    let sender: String
    let recipients: [String]
    let payload: Data

    init(_ message: Data, sender: String, recipients: [String]) throws {
        guard (1...StandardWire.maxMessage).contains(message.count),
              StandardMailbox.address(sender), (1...50).contains(recipients.count),
              recipients.allSatisfy(StandardMailbox.address),
              Set(recipients.map { $0.lowercased() }).count == recipients.count
        else { throw StandardFailure.invalid }
        var bytes = Data()
        bytes.reserveCapacity(message.count + 5)
        var header = Data()
        var inHeaders = true
        var length = 0
        var cr = false
        for c in message {
            if inHeaders {
                guard header.count < 256 * 1024 else { throw StandardFailure.limit }
                header.append(c)
            }
            if cr {
                guard c == 10 else { throw StandardFailure.invalid }
                if length == 0 { inHeaders = false }
                length = 0
                cr = false
            } else if c == 13 {
                cr = true
            } else {
                guard length < 998, c == 9 || (32...126).contains(c) else { throw StandardFailure.invalid }
                if c == 46 && length == 0 { bytes.append(c) }
                length += 1
            }
            bytes.append(c)
        }
        guard !inHeaders, !cr else { throw StandardFailure.invalid }
        try Self.checkHeaders(String(decoding: header, as: UTF8.self), sender: sender)
        if length > 0 { bytes.append(contentsOf: [13, 10]) }
        bytes.append(contentsOf: [46, 13, 10])
        self.sender = sender
        self.recipients = recipients
        payload = bytes
    }

    private static func checkHeaders(_ headers: String, sender: String) throws {
        var prior = ""
        var seen = Set<String>()
        let singletons = ["from", "to", "cc", "subject", "date", "message-id", "reply-to"]
        for line in headers.components(separatedBy: "\r\n") {
            if line.isEmpty { break }
            if line.first == " " || line.first == "\t" {
                guard !prior.isEmpty, prior != "from" else { throw StandardFailure.invalid }
                continue
            }
            guard let colon = line.firstIndex(of: ":"), colon > line.startIndex else {
                throw StandardFailure.invalid
            }
            let name = line[..<colon].lowercased()
            guard name.utf8.allSatisfy({ (33...126).contains($0) }),
                  !["bcc", "sender", "return-path"].contains(name), !name.hasPrefix("resent-"),
                  !singletons.contains(name) || seen.insert(name).inserted else { throw StandardFailure.invalid }
            if name == "from" {
                let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                let angle = "<" + sender + ">"
                let prefix = value.dropLast(angle.count)
                guard value == sender || (value.hasSuffix(angle) && !prefix.contains(where: { "<>@,;:".contains($0) }))
                else { throw StandardFailure.invalid }
            }
            prior = name
        }
        guard seen.contains("from") else { throw StandardFailure.invalid }
    }
}

final class StandardSMTP {
    private let wire: StandardWire
    init(_ wire: StandardWire) { self.wire = wire }

    // Bound multiline replies. Ignore human-readable diagnostics and never
    // include a provider response, address or authentication value in errors.
    @discardableResult
    private func reply(_ accepted: Set<Int>) async throws -> [String] {
        var lines: [String] = []
        var prior: Int?
        for _ in 0..<64 {
            let line = try await wire.line(limit: 1024)
            guard line.utf8.count >= 3, line.utf8.prefix(3).allSatisfy({ (48...57).contains($0) }),
                  let code = Int(line.prefix(3)), prior == nil || prior == code else {
                throw StandardFailure.malformed
            }
            let rest = line.dropFirst(3)
            guard rest.isEmpty || rest.first == " " || rest.first == "-" else { throw StandardFailure.malformed }
            lines.append(String(rest.dropFirst()))
            prior = code
            if rest.first == "-" { continue }
            if (400...599).contains(code) { throw StandardFailure.refused }
            guard accepted.contains(code) else { throw StandardFailure.malformed }
            return lines
        }
        throw StandardFailure.limit
    }

    private func capabilities() async throws -> [[String]] {
        try await wire.command("EHLO [127.0.0.1]")
        let lines = try await reply([250])
        return lines.dropFirst().map {
            $0.uppercased().split(whereSeparator: { $0 == "=" || $0 == " " || $0 == "\t" }).map(String.init)
        }
    }

    func open(port: Int, username: String, password: String) async throws {
        guard port == 465 || port == 587 else { throw StandardFailure.invalid }
        if port == 465 { try wire.startTLS() }
        try await reply([220])
        if port == 587 {
            let clear = try await capabilities()
            guard clear.contains(["STARTTLS"]) else { throw StandardFailure.refused }
            try await wire.command("STARTTLS")
            try await reply([220])
            try wire.startTLS()
        }
        // Only capabilities received inside TLS authorize a mechanism.
        let secured = try await capabilities()
        let methods = secured.filter { $0.first == "AUTH" }.flatMap { $0.dropFirst() }
        let plain = Data(("\0" + username + "\0" + password).utf8).base64EncodedString()
        if methods.contains("PLAIN") {
            if plain.utf8.count <= 499 {
                try await wire.command("AUTH PLAIN " + plain)
            } else {
                try await wire.command("AUTH PLAIN")
                try await reply([334])
                try await wire.command(plain)
            }
        } else if methods.contains("LOGIN") {
            try await wire.command("AUTH LOGIN")
            try await reply([334])
            try await wire.command(Data(username.utf8).base64EncodedString())
            try await reply([334])
            try await wire.command(Data(password.utf8).base64EncodedString())
        } else {
            throw StandardFailure.refused
        }
        try await reply([235])
    }

    func deliver(_ submission: StandardSubmission) async throws {
        try await wire.command("MAIL FROM:<\(submission.sender)>")
        try await reply([250])
        for address in submission.recipients {
            try await wire.command("RCPT TO:<\(address)>")
            try await reply([250, 251])
        }
        try await wire.command("DATA")
        try await reply([354])
        try await wire.write(submission.payload)
        try await reply([250])
        // A lost QUIT reply cannot change a confirmed acceptance into a retry.
        try? await wire.command("QUIT")
    }

    func quit() async throws {
        try await wire.command("QUIT")
        try await reply([221])
    }
}
