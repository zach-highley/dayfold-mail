import Foundation

// A preview is limited to a short prefix, never used as the original MIME
// body. Unsupported or binary content gets no excerpt. The full reader can
// retrieve the message by UID separately.
extension StandardFetch {
    private static let formatter: DateFormatter = {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = "d-MMM-yyyy HH:mm:ss Z"
        format.isLenient = false
        return format
    }()

    func preview(validity: UInt32) throws -> MailPreview {
        guard let uid, let flags, let date, let header, let text,
              let received = Self.formatter.date(from: date.trimmingCharacters(in: .whitespaces)),
              received.timeIntervalSince1970 > 0 else { throw StandardFailure.malformed }
        let values = Self.headers(String(decoding: header, as: UTF8.self))
        let from = values["from"] ?? ""
        var name = from
        var sender = ""
        if let left = from.lastIndex(of: "<"), from.hasSuffix(">") {
            let address = String(from[from.index(after: left)...].dropLast())
            if StandardMailbox.address(address) {
                name = String(from[..<left]).trimmingCharacters(in: CharacterSet(charactersIn: " \""))
                sender = address
            }
        } else if StandardMailbox.address(from) {
            name = ""
            sender = from
        }
        var messageID = values["message-id"] ?? ""
        if messageID.hasPrefix("<"), messageID.hasSuffix(">") {
            messageID = String(messageID.dropFirst().dropLast())
        }
        let idParts = messageID.split(separator: "@", omittingEmptySubsequences: false)
        if messageID.utf8.count > 710 || idParts.count != 2 || idParts.contains(where: { $0.isEmpty }) ||
            messageID.utf8.contains(where: { !(33...126).contains($0) || $0 == 60 || $0 == 62 }) {
            messageID = ""
        }

        return MailPreview(key: "\(validity):\(uid)", time: Int(received.timeIntervalSince1970),
                           name: Self.clean(MIMEText.decodeHeader(name)), sender: sender,
                           subject: Self.clean(MIMEText.decodeHeader(values["subject"] ?? "")),
                           snippet: Self.excerpt(text, values),
                           header: messageID, unread: !flags.contains("\\SEEN"),
                           flagged: flags.contains("\\FLAGGED"), important: flags.contains("$IMPORTANT"))
    }

    private static func clean(_ text: String) -> String {
        let words = text.split(whereSeparator: { $0.isWhitespace })
        let compact = words.joined(separator: " ").unicodeScalars.filter {
            !CharacterSet.controlCharacters.contains($0)
        }
        return String(String.UnicodeScalarView(compact.prefix(640)))
    }

    private static func headers(_ lines: String) -> [String: String] {
        var values: [String: String] = [:]
        var key = ""
        for line in lines.components(separatedBy: "\r\n") {
            if line.isEmpty { break }
            if line.first == " " || line.first == "\t" {
                if !key.isEmpty { values[key, default: ""] += " " + line.trimmingCharacters(in: .whitespaces) }
            } else if let colon = line.firstIndex(of: ":") {
                key = line[..<colon].lowercased()
                values[key] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            } else {
                key = ""
            }
        }
        return values
    }

    private static func decoded(_ bytes: Data, transfer: String) -> Data? {
        if transfer == "base64" {
            let compact = bytes.filter { ![9, 10, 13, 32].contains($0) }
            return Data(base64Encoded: Data(compact.prefix(compact.count / 4 * 4)))
        }
        if transfer == "quoted-printable" {
            let input = Array(bytes)
            var output = Data(), i = 0
            while i < input.count {
                if input[i] != 61 {
                    output.append(input[i])
                    i += 1
                } else {
                    // A prefix can end halfway through a hex pair or soft break.
                    guard i + 1 < input.count else { break }
                    if input[i + 1] == 10 {
                        i += 2
                        continue
                    }
                    guard i + 2 < input.count else { break }
                    if input[i + 1] != 13 || input[i + 2] != 10 {
                        let pair = String(decoding: input[i + 1...i + 2], as: UTF8.self)
                        guard pair.allSatisfy({ $0.isHexDigit }),
                              let value = UInt8(pair, radix: 16) else { return nil }
                        output.append(value)
                    }
                    i += 3
                }
            }
            return output
        }
        return ["", "7bit", "8bit"].contains(transfer) ? bytes : nil
    }

    private static func parameter(_ key: String, in type: String) -> String? {
        for part in type.split(separator: ";").dropFirst() {
            let pair = part.split(separator: "=", maxSplits: 1)
            if pair.count == 2, pair[0].trimmingCharacters(in: .whitespaces).lowercased() == key {
                return pair[1].trimmingCharacters(in: CharacterSet(charactersIn: " \""))
            }
        }
        return nil
    }

    private static func excerpt(_ bytes: Data, _ fields: [String: String], depth: Int = 0) -> String {
        let type = fields["content-type"] ?? "text/plain"
        let lower = type.lowercased()
        guard fields["content-disposition"]?.lowercased().hasPrefix("attachment") != true else { return "" }
        if lower.hasPrefix("multipart/"), depth < 3 {
            guard let boundary = parameter("boundary", in: type),
                  (1...70).contains(boundary.utf8.count) else { return "" }
            let parts = String(decoding: bytes, as: UTF8.self).components(separatedBy: "--" + boundary)
            for part in parts.dropFirst().prefix(8) where part.hasPrefix("\r\n") {
                let inner = String(part.dropFirst())
                guard let split = inner.range(of: "\r\n\r\n") else { continue }
                let innerHeaders = headers(String(inner[..<split.lowerBound]))
                let text = excerpt(Data(inner[split.upperBound...].utf8), innerHeaders, depth: depth + 1)
                if !text.isEmpty { return text }
            }
            return ""
        }
        guard lower.hasPrefix("text/plain") || lower.hasPrefix("text/html"),
              let data = decoded(bytes, transfer: fields["content-transfer-encoding"]?.lowercased() ?? "") else {
            return ""
        }
        var text: String
        switch parameter("charset", in: type)?.lowercased() {
        case "iso-8859-1", "latin1":
            text = String(data: data, encoding: .isoLatin1) ?? ""
        case "windows-1252":
            text = String(data: data, encoding: .windowsCP1252) ?? ""
        default:
            text = String(decoding: data, as: UTF8.self)
            if text.last == "\u{fffd}" { text.removeLast() }
        }
        if lower.hasPrefix("text/html") {
            text = text.replacingOccurrences(of: #"<[^>]*(>|$)"#, with: " ", options: .regularExpression)
                .replacingOccurrences(of: "&nbsp;", with: " ")
                .replacingOccurrences(of: "&amp;", with: "&")
        }
        return clean(text)
    }
}
