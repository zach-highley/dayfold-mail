import Foundation

struct GoogleMessage: Decodable, Sendable {
    struct Header: Decodable, Sendable {
        let name: String
        let value: String
    }

    struct Payload: Decodable, Sendable {
        let headers: [Header]?
    }

    let id: String
    let threadId: String?
    let labelIds: [String]?
    let internalDate: String?
    let snippet: String?
    let payload: Payload?
    let raw: String?

    static let rawLimit = 25 * 1024 * 1024

    static func validID(_ value: String) -> Bool {
        (1...64).contains(value.utf8.count) && value.utf8.allSatisfy {
            (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0)
        }
    }

    static func validAddress(_ value: String) -> Bool {
        let parts = value.split(separator: "@", omittingEmptySubsequences: false)
        guard value.utf8.count <= 254, parts.count == 2, parts[0].utf8.count <= 64 else { return false }
        let domain = parts[1].split(separator: ".", omittingEmptySubsequences: false)
        return domain.count > 1 && domain.allSatisfy { label in
            (1...63).contains(label.utf8.count) && label.first != "-" && label.last != "-" &&
                label.utf8.allSatisfy { alpha($0) || $0 == 45 }
        } && parts[0].split(separator: ".", omittingEmptySubsequences: false).allSatisfy { atom in
            !atom.isEmpty && atom.utf8.allSatisfy { alpha($0) || "_+'%-".utf8.contains($0) }
        }
    }

    private static func alpha(_ c: UInt8) -> Bool {
        (48...57).contains(c) || (65...90).contains(c) || (97...122).contains(c)
    }

    private static func address(_ raw: String) -> (String, String) {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if validAddress(text) { return ("", text) }
        if let open = text.firstIndex(of: "<"), text.last == ">" {
            let candidate = String(text[text.index(after: open)...].dropLast())
            let name = String(text[..<open]).trimmingCharacters(in: .whitespaces)
            if validAddress(candidate), !name.contains("@"), !name.contains(">") {
                let unquoted = name.count >= 2 && name.first == "\"" && name.last == "\""
                    ? String(name.dropFirst().dropLast()) : name
                return (MIMEText.decodeHeader(unquoted), candidate)
            }
        }
        // Do not guess a recipient from an ambiguous or malformed field.
        return (MIMEText.decodeHeader(text), "")
    }

    private func header(_ key: String) -> String {
        let values = payload?.headers?.filter { $0.name.lowercased() == key } ?? []
        guard values.count == 1 else { return "" }
        return values[0].value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var messageID: String {
        var value = header("message-id")
        if value.hasPrefix("<") && value.hasSuffix(">") { value = String(value.dropFirst().dropLast()) }
        let parts = value.split(separator: "@", omittingEmptySubsequences: false)
        guard parts.count == 2, (1...450).contains(parts[0].utf8.count), (1...250).contains(parts[1].utf8.count),
              value.utf8.allSatisfy({ (33...126).contains($0) && $0 != 60 && $0 != 62 }) else { return "" }
        return value
    }

    var subject: String { MIMEText.decodeHeader(header("subject")) }

    static func saleLabels(_ labels: [String]?) -> Bool {
        guard let labels, labels.count == 2 else { return false }
        return Set(labels) == ["INBOX", "CATEGORY_PROMOTIONS"]
    }

    // Accept only unambiguous, fully specified dates. -0000 means that the
    // sender's time zone is unknown. Neither clock alone establishes age.
    private static func oldDate(_ raw: String, before cutoff: Int) -> Bool {
        let pattern = #"\A(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), )?[0-3]?[0-9] [A-Z][a-z]{2} [0-9]{4} [0-2][0-9]:[0-5][0-9]:[0-5][0-9] [+-](?:0[0-9]|1[0-3])[0-5][0-9]\z"#
        guard raw.utf8.count <= 40, !raw.hasSuffix("-0000"),
              raw.range(of: pattern, options: .regularExpression) != nil else { return false }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier:"en_US_POSIX")
        formatter.isLenient = false
        formatter.dateFormat = (raw.contains(",") ? "EEE, " : "") + "d MMM yyyy HH:mm:ss Z"
        guard let date = formatter.date(from:raw) else { return false }
        if raw.contains(",") {
            let offset = raw.suffix(5)
            guard let hours = Int(offset.dropFirst().prefix(2)), let minutes = Int(offset.suffix(2)) else { return false }
            formatter.timeZone = TimeZone(secondsFromGMT:(offset.first == "-" ? -1 : 1) * (hours * 3600 + minutes * 60))
            formatter.dateFormat = "EEE"
            guard raw.hasPrefix(formatter.string(from:date) + ",") else { return false }
        }
        return date.timeIntervalSince1970 > 0 && date.timeIntervalSince1970 < Double(cutoff)
    }

    // Narrower than the server's routine_sale. Unknown wording, currencies,
    // identifiers, requests and codes are inconclusive. Allow simple discounts.
    private static let saleWords = Set("""
        flash clearance sale shop the now today only save up to off extra on selected styles new arrivals
        last chance ends tonight soon everything sitewide our and get all your favorites favourites items
        in store online summer winter spring fall this weekend deals big final hours starts here collection
        prices days more limited time savings
        """.split(whereSeparator: { $0.isWhitespace }).map(String.init))

    private static func saleCopy(_ subject: String, _ snippet: String) -> Bool {
        let text = subject + " " + snippet
        guard text.utf8.allSatisfy({ (32...126).contains($0) }),
              subject.range(of: #"\b(flash sale|clearance sale)\b"#, options:[.caseInsensitive,.regularExpression]) != nil,
              snippet.range(of: #"\bshop (now|the sale)\b"#, options:[.caseInsensitive,.regularExpression]) != nil
        else { return false }
        return text.lowercased().split(whereSeparator: { " ,.!-".contains($0) }).allSatisfy {
            saleWords.contains(String($0)) ||
                String($0).range(of: #"\A[1-9][0-9]?%\z"#,options:.regularExpression) != nil
        }
    }

    func saleCandidate(_ row: MailPreview, now: Int) -> Bool {
        let cutoff = now - 30 * 86400
        let source = row.name + " " + row.sender + " " + header("list-id")
        let sensitive = #"account|security|password|support|transaction|billing|invoice|payment|order|receipt|fraud|legal|renew|refund|shipping|alert|verify|verification|authenticat|sign.in|login|urgent|code|bank|health"#
        guard id == threadId, id == row.key, Self.saleLabels(labelIds), row.time < cutoff,
              !row.header.isEmpty, row.subject == header("subject"), row.snippet == snippet,
              !row.sender.isEmpty, let headers = payload?.headers,
              !headers.contains(where: { ["references","in-reply-to","reply-to"].contains($0.name.lowercased()) }),
              !header("list-id").isEmpty, !header("list-unsubscribe").isEmpty,
              source.range(of:sensitive,options:[.caseInsensitive,.regularExpression]) == nil,
              row.sender.lowercased().range(of: #"\Ano-?reply@[a-z0-9.-]+\.[a-z]{2,}\z"#,options:.regularExpression) != nil,
              header("from").range(of: #"\A(?:[a-zA-Z .'-]{1,96} )?<[^<> ]+>\z|\A[^<> ]+\z"#,
                                     options:.regularExpression) != nil,
              Self.saleCopy(row.subject, row.snippet) else { return false }
        return Self.oldDate(header("date"),before:cutoff)
    }

    func inInbox(expected: String) throws -> Bool {
        guard expected == id else { throw GoogleMailError.unavailable }
        // Gmail omits the field once a message has no labels left, such as
        // one archived during this check. It is simply no longer in Inbox.
        let labels = labelIds ?? []
        return labels.contains("INBOX") && !labels.contains(where: { ["TRASH", "SPAM", "DRAFT"].contains($0) })
    }

    func preview() throws -> MailPreview {
        guard let ms = Int(internalDate ?? ""), ms >= 1000, ms < 100_000_000_000_000,
              let labels = labelIds, payload != nil else { throw GoogleMailError.unavailable }
        let (name, sender) = Self.address(header("from"))
        func clean(_ value: String) -> String {
            String(value.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }
                   .prefix(640).map(Character.init))
        }
        let summary = (snippet ?? "").replacingOccurrences(of: "&#39;", with: "'")
            .replacingOccurrences(of: "&quot;", with: "\"").replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">").replacingOccurrences(of: "&amp;", with: "&")
        return MailPreview(key: id, time: ms / 1000, name: clean(name), sender: sender,
                           subject: clean(subject), snippet: clean(summary), header: messageID,
                           unread: labels.contains("UNREAD"), flagged: labels.contains("STARRED"),
                           important: labels.contains("IMPORTANT"))
    }

    func bytes() throws -> Data {
        guard let raw, !raw.isEmpty, raw.utf8.count <= ((Self.rawLimit + 2) / 3) * 4 else {
            throw GoogleMailError.invalidMessage
        }
        var text = raw.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        text += String(repeating: "=", count: (4 - text.utf8.count % 4) % 4)
        guard let bytes = Data(base64Encoded: text), (1...Self.rawLimit).contains(bytes.count) else {
            throw GoogleMailError.invalidMessage
        }
        return bytes
    }
}

/// The composer has already reviewed an RFC 822 message. Preserve its exact
/// bytes (including Bcc) and bind reply headers to the original Gmail thread.
struct GoogleSubmission: Encodable {
    let raw: String
    let threadId: String?

    init(_ message: Data, address: String, parent: GoogleMessage?) throws {
        guard message.count <= GoogleMessage.rawLimit,
              let boundary = message.prefix(65_536).range(of: Data([13, 10, 13, 10])),
              let head = String(data: message[..<boundary.lowerBound], encoding: .utf8)
            else { throw GoogleMailError.invalidMessage }
        var headers = [String: String]()
        let unfolded = head.replacingOccurrences(of: #"\r\n[ \t]+"#, with: " ", options: .regularExpression)
        for line in unfolded.components(separatedBy: "\r\n") {
            guard let colon = line.firstIndex(of: ":"), !line.contains("\n"), !line.contains("\r") else {
                throw GoogleMailError.invalidMessage
            }
            let key = line[..<colon].lowercased()
            guard ["from", "to", "cc", "bcc", "in-reply-to", "references", "subject"].contains(key) else { continue }
            guard headers[key] == nil else { throw GoogleMailError.invalidMessage }
            headers[key] = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
        }
        let from = headers["from"]?.lowercased()
        guard from == address || from == "<" + address + ">",
              ["to","cc","bcc"].contains(where: { headers[$0]?.isEmpty == false }),
              let rawSubject = headers["subject"], !rawSubject.isEmpty else { throw GoogleMailError.invalidMessage }
        if let parent {
            let original = parent.subject, sent = MIMEText.decodeHeader(rawSubject)
            let reference = "<" + parent.messageID + ">"
            guard !parent.messageID.isEmpty, !original.isEmpty,
                  let id = parent.threadId, GoogleMessage.validID(id),
                  headers["in-reply-to"] == reference,
                  headers["references"]?.split(whereSeparator: { $0.isWhitespace }).last.map(String.init) == reference,
                  sent == original || sent == "Re: " + original else { throw GoogleMailError.invalidMessage }
            threadId = id
        } else {
            guard headers["in-reply-to"] == nil, headers["references"] == nil
                else { throw GoogleMailError.invalidMessage }
            threadId = nil
        }
        raw = message.googleBase64
    }
}
