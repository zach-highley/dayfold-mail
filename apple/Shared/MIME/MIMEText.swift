import CoreFoundation
import Foundation

enum MailFormatError: Error {
    case invalid, tooLarge, missingPart
}

/// Mail is data. Header decoding never returns control characters or changes
/// the addresses used for routing. Words are decoded only after field splitting.
enum MIMEText {
    private static let word = try! NSRegularExpression(pattern: #"=\?([A-Za-z0-9._-]{1,64})(?:\*[A-Za-z0-9-]{0,35})?\?([BbQq])\?([^\s?]{1,8192})\?="#)
    static let directions = CharacterSet(charactersIn: "\u{200B}\u{202A}\u{202B}\u{202C}\u{202D}\u{202E}\u{2066}\u{2067}\u{2068}\u{2069}\u{FEFF}")
    static let controls = directions.union(.controlCharacters).union(.newlines)
    // Preserve ligatures and emoji sequences in display text. URLs and
    // protocol fields keep the full control-character restriction.
    static let textControls = controls.subtracting(CharacterSet(charactersIn:"\u{200C}\u{200D}"))
    static func singleLine(_ raw: String, limit: Int = 1024) -> String {
        let text = raw.unicodeScalars.prefix(limit).map { textControls.contains($0) ? " " : String($0) }
        return text.joined().trimmingCharacters(in: .whitespaces)
    }

    static func string(_ bytes: Data, charset: String = "") -> String {
        let encoding = charset.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        if encoding != "", encoding != "utf-8", encoding != "us-ascii", encoding.utf8.count <= 64 {
            let cf = CFStringConvertIANACharSetNameToEncoding(encoding as CFString)
            if cf != kCFStringEncodingInvalidId {
                let code = CFStringConvertEncodingToNSStringEncoding(cf)
                if let result = String(data: bytes, encoding: .init(rawValue: code)) { return result }
            }
        }
        return String(data: bytes, encoding: .utf8)
            ?? String(data: bytes, encoding: .windowsCP1252)
            ?? String(decoding: bytes, as: UTF8.self)
    }

    static func decodeHeader(_ raw: String) -> String {
        let source = String(decoding: raw.utf8.prefix(65536), as: UTF8.self) as NSString
        let matches = word.matches(in: source as String, range: NSRange(location: 0, length: source.length))
        var start = 0, previous = false, result = ""
        for match in matches {
            let separator = source.substring(with: NSRange(location: start, length: match.range.location - start))
            let body = source.substring(with: match.range(at: 3))
            let quoted = source.substring(with: match.range(at: 2)).lowercased() == "q"
            let data = quoted ? unquote(Data(body.replacingOccurrences(of: "_", with: " ").utf8))
                              : Data(base64Encoded: body)
            if let data {
                if !previous || !separator.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { result += separator }
                result += string(data, charset: source.substring(with: match.range(at: 1)))
                previous = true
            } else {
                result += separator + source.substring(with: match.range)
                previous = false
            }
            start = NSMaxRange(match.range)
        }
        return singleLine(result + source.substring(from: start), limit: 65536)
    }

    private static func digit(_ value: UInt8) -> UInt8? {
        switch value {
        case 48...57: return value - 48
        case 65...70: return value - 55
        case 97...102: return value - 87
        default: return nil
        }
    }

    static func unquote(_ data: Data) -> Data {
        var out = Data(capacity: data.count), i = data.startIndex
        while i < data.endIndex {
            defer { i += 1 }
            if data[i] == 61, i+1 < data.endIndex {
                if data[i+1] == 10 { i += 1; continue }
                if i+2 < data.endIndex {
                    if data[i+1] == 13, data[i+2] == 10 { i += 2; continue }
                    if let a = digit(data[i+1]), let b = digit(data[i+2]) {
                        out.append((a << 4) | b)
                        i += 2
                        continue
                    }
                }
            }
            out.append(data[i])
        }
        return out
    }

    static func fields(_ text: String) -> [String: [String]] {
        var values: [String: [String]] = [:], name = "", value = ""
        func flush() {
            if !name.isEmpty { values[name, default: []].append(value.trimmingCharacters(in: .whitespaces)) }
        }
        for line in text.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n") {
            if line.first == " " || line.first == "\t" {
                value.append(" ")
                value += line.trimmingCharacters(in: .whitespaces)
                continue
            }
            flush()
            name = ""
            guard let split = line.firstIndex(of: ":"), line[..<split].utf8.count <= 100 else { continue }
            name = line[..<split].lowercased()
            value = String(line[line.index(after: split)...])
        }
        flush()
        return values
    }

    static func parameters(_ raw: String) -> (String, [String: String]) {
        var parts = [String](), chunk = "", quoted = false, escaped = false
        for c in raw {
            if escaped { chunk.append(c); escaped = false }
            else if c == "\\" && quoted { escaped = true }
            else if c == "\"" { quoted.toggle() }
            else if c == ";" && !quoted { parts.append(chunk); chunk = "" }
            else { chunk.append(c) }
        }
        parts.append(chunk)
        var values = [String: String]()
        for entry in parts.dropFirst() {
            let pair = entry.split(separator: "=", maxSplits: 1)
            guard pair.count == 2 else { continue }
            let key = pair[0].lowercased().trimmingCharacters(in: .whitespaces)
            if values[key] == nil { values[key] = pair[1].trimmingCharacters(in: .whitespaces) }
        }
        for key in ["filename","name"] {
            let encoded = values[key + "*"] ?? values[key + "*0*"].map { head in
                (1..<32).reduce(head) { $0 + (values[key + "*\($1)*"] ?? "") }
            }
            if let encoded {
                let pieces = encoded.split(separator: "'", maxSplits: 2, omittingEmptySubsequences: false)
                if pieces.count == 3, pieces[0].lowercased() == "utf-8",
                   let decoded = pieces[2].removingPercentEncoding { values[key] = decoded }
            }
        }
        return (parts[0].trimmingCharacters(in: .whitespaces).lowercased(), values)
    }

    /// A partial parse could silently drop a recipient. Offer Reply All only
    /// for a fully recognized address list.
    static func recipients(_ list: [String]) -> [String]? {
        var emails: [String] = []
        for entry in list {
            var chunks = [String](), current = "", quoted = false, escaped = false
            for c in entry {
                if escaped { current.append(c); escaped = false }
                else if c == "\\" && quoted { escaped = true }
                else if c == "\"" { quoted.toggle(); current.append(c) }
                else if c == "," && !quoted { chunks.append(current); current = "" }
                else { current.append(c) }
            }
            guard !quoted && !escaped else { return nil }
            chunks.append(current)
            for chunk in chunks {
                var candidate = chunk.trimmingCharacters(in: .whitespaces)
                if let start = candidate.firstIndex(of: "<"), candidate.hasSuffix(">") {
                    let label = candidate[..<start]
                    guard !label.contains(">"), !label.contains("@"), !label.contains(";") else { return nil }
                    candidate = String(candidate[candidate.index(after: start)...].dropLast())
                }
                guard validAddress(candidate), emails.count < 50 else { return nil }
                emails.append(candidate)
            }
        }
        return emails
    }

    static func validAddress(_ address: String) -> Bool {
        let pair = address.split(separator: "@", omittingEmptySubsequences: false)
        guard address.utf8.count <= 254, pair.count == 2, pair[0].utf8.count <= 64,
              !pair[0].isEmpty, !pair[0].hasPrefix("."), !pair[0].hasSuffix("."), !pair[0].contains(".."),
              pair[0].utf8.allSatisfy({ ascii($0) || "_+'%.-".utf8.contains($0) }) else { return false }
        let labels = pair[1].split(separator: ".", omittingEmptySubsequences: false)
        return labels.count > 1 && labels.allSatisfy { label in
            (1...63).contains(label.utf8.count) && !label.hasPrefix("-") && !label.hasSuffix("-")
                && label.utf8.allSatisfy { ascii($0) || $0 == 45 }
        }
    }

    private static func ascii(_ value: UInt8) -> Bool {
        (48...57).contains(value) || (65...90).contains(value) || (97...122).contains(value)
    }
}
