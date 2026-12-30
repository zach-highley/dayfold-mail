import Foundation

/// The only input is the envelope reserved by the original Dayfold send
/// review. Keep SMTP's blind recipients off the wire headers.
struct OutgoingMessage: Decodable, Sendable {
    struct File: Decodable, Sendable {
        let name: String
        let type: String
        let base64: String
    }
    let from: String, to: [String], cc: [String], bcc: [String]
    let subject: String, text: String
    let replyId: String?
    let attachments: [File]?
    var recipients: [String] { to + cc + bcc }

    func wire(sender: String, parent: String?, gmail: Bool) throws -> Data {
        let targets = recipients
        guard sender == from, MIMEText.validAddress(from), (1...50).contains(targets.count),
              targets.allSatisfy(MIMEText.validAddress),
              Set(targets.map { $0.lowercased() }).count == targets.count,
              subject.utf16.count <= 400, subject.rangeOfCharacter(from: MIMEText.textControls) == nil,
              !subject.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.utf16.count <= 100000,
              !text.contains("\u{0}"), (replyId == nil) == (parent == nil),
              (attachments?.count ?? 0) <= 5 else { throw MailFormatError.invalid }
        let date = DateFormatter()
        date.locale = Locale(identifier: "en_US_POSIX")
        date.timeZone = TimeZone(secondsFromGMT: 0)
        date.dateFormat = "EEE, dd MMM yyyy HH:mm:ss Z"
        var headers = ["From: " + sender, "Date: " + date.string(from: Date()),
                       "Message-ID: <\(UUID().uuidString.lowercased())@\(sender.split(separator:"@")[1])>"]
        for (key, addresses) in [("To", to),("Cc", cc),("Bcc", gmail ? bcc : [])] where !addresses.isEmpty {
            headers.append(key + ": " + addresses.joined(separator: ",\r\n "))
        }
        if to.isEmpty && cc.isEmpty { headers.append("To: undisclosed-recipients:;") }
        headers.append("Subject: " + Self.subjectField(subject))
        if let parent {
            guard Self.validHeaderID(parent) else { throw MailFormatError.invalid }
            headers += ["In-Reply-To: <\(parent)>", "References: <\(parent)>"]
        }
        headers.append("MIME-Version: 1.0")
        let contents = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
            .replacingOccurrences(of: "\n", with: "\r\n")
        let textPart = ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64",
                        "", Self.base64(Data(contents.utf8))]
        if let files = attachments, !files.isEmpty {
            let boundary = "dayfold_" + UUID().uuidString
            headers += ["Content-Type: multipart/mixed; boundary=\"\(boundary)\"", "", "--" + boundary]
            headers += textPart
            var budget = 8 * 1024 * 1024
            for file in files {
                let names = CharacterSet(charactersIn: "\\/:").union(MIMEText.textControls)
                guard !file.name.isEmpty, file.name.utf16.count <= 360,
                      file.name.rangeOfCharacter(from: names) == nil, !file.name.hasPrefix("."),
                      file.type.range(of: #"^[a-z0-9.+_-]{1,64}/[a-z0-9.+_-]{1,64}$"#, options: .regularExpression) != nil,
                      !file.type.hasPrefix("message/"), !file.type.hasPrefix("multipart/"),
                      file.type.rangeOfCharacter(from: MIMEText.controls) == nil,
                      file.base64.utf8.count <= (budget + 2) / 3 * 4,
                      let bytes = Data(base64Encoded: file.base64), bytes.count <= budget else { throw MailFormatError.invalid }
                budget -= bytes.count
                headers += ["--" + boundary, "Content-Type: " + file.type, "Content-Transfer-Encoding: base64",
                            "Content-Disposition: attachment;", Self.parameter(file.name), "", Self.base64(bytes)]
            }
            headers.append("--" + boundary + "--")
        } else {
            headers += textPart
        }
        return Data((headers.joined(separator: "\r\n") + "\r\n").utf8)
    }

    static func validHeaderID(_ header: String) -> Bool {
        let parts = header.split(separator: "@", omittingEmptySubsequences: false)
        return parts.count == 2 && header.utf8.count <= 700 && parts.allSatisfy { piece in
            !piece.isEmpty && piece.utf8.allSatisfy { (33...126).contains($0) && $0 != 60 && $0 != 62 }
        }
    }

    private static func subjectField(_ value: String) -> String {
        if value.utf8.count <= 65, value.utf8.allSatisfy({ (32...126).contains($0) }),
           !value.contains("=?") { return value }
        var chunks = [String](), bytes = Data()
        func append() {
            if !bytes.isEmpty { chunks.append("=?UTF-8?B?" + bytes.base64EncodedString() + "?=") }
            bytes.removeAll(keepingCapacity:true)
        }
        for scalar in value.unicodeScalars {
            let next = String(scalar).utf8
            if bytes.count + next.count > 42 { append() }
            bytes.append(contentsOf:next)
        }
        append()
        return chunks.joined(separator:"\r\n ")
    }

    private static func parameter(_ value: String) -> String {
        var segments: [String] = [], current = ""
        for ch in value.unicodeScalars {
            let encoded = String(ch).utf8.map { String(format:"%%%02X",$0) }.joined()
            if current.utf8.count + encoded.count > 54 { segments.append(current); current = "" }
            current += encoded
        }
        segments.append(current)
        if segments.count == 1 { return " filename*=UTF-8''" + segments[0] }
        return segments.enumerated().map { index, segment in
            " filename*\(index)*=" + (index == 0 ? "UTF-8''" : "") + segment
        }.joined(separator:";\r\n")
    }

    private static func base64(_ data: Data) -> String {
        data.base64EncodedString(options:[.lineLength76Characters,.endLineWithCarriageReturn,.endLineWithLineFeed])
    }
}
