import Foundation

/// A bounded MIME reader. Raw markup reaches only the isolated original view. Only a user-opened message
/// is loaded, and the selected part is the only downloadable data returned.
struct MessageReader {
    private typealias Fields = [String: [String]]
    private var count = 0
    private var plain = "", html = ""
    private var cids: [String:String] = [:], ambiguous = Set<String>()
    private var top = Fields()
    private var files = [[String:Any]]()
    private var selected: [String:Any]?
    private var requested = ""

    static func read(_ source: Data, part: String = "") throws -> Data {
        guard !source.isEmpty, source.count <= 25 * 1024 * 1024 else { throw MailFormatError.tooLarge }
        var reader = MessageReader()
        reader.requested = part
        try reader.parse(source, key: "", depth: 0)
        if !part.isEmpty {
            guard let result = reader.selected else { throw MailFormatError.missingPart }
            return try JSONSerialization.data(withJSONObject: result)
        }
        return try reader.project()
    }

    private func project() throws -> Data {
        let rendered = MessageHTML.read(html, cids: cids)
        let text = plain.trimmingCharacters(in: .whitespacesAndNewlines)
        var result: [String:Any] = ["attachments":files, "text":text.isEmpty ? rendered.text : text]
        if !rendered.blocks.isEmpty { result["blocks"] = rendered.blocks }
        // Untrusted markup for original.js, which rebuilds allowed elements only.
        if !html.isEmpty, html.utf8.count <= 1_048_576 {
            result["html"] = html
            result["cids"] = cids.filter { !ambiguous.contains($0.key) }
        }
        if let reply = MIMEText.recipients(top["reply-to"] ?? top["from"] ?? []), reply.count == 1 {
            result["replyTo"] = reply[0]
            if let to = MIMEText.recipients(top["to"] ?? []), let cc = MIMEText.recipients(top["cc"] ?? []),
               to.count + cc.count <= 49 {
                result["to"] = to
                result["cc"] = cc
            }
        }
        return try JSONSerialization.data(withJSONObject: result)
    }

    private mutating func parse(_ source: Data, key: String, depth: Int) throws {
        count += 1
        guard depth < 22, count <= 512 else { throw MailFormatError.tooLarge }
        let (fields, body) = try Self.split(source)
        if depth == 0 { top = fields }
        let (mime, type) = MIMEText.parameters(fields["content-type"]?.first ?? "text/plain")
        let (disposition, props) = MIMEText.parameters(fields["content-disposition"]?.first ?? "")
        let filename = props["filename"] ?? type["name"]
        let isFile = disposition == "attachment" || filename?.isEmpty == false
        if mime.hasPrefix("multipart/"), !isFile, let separator = type["boundary"] {
            let ranges = try Self.children(body, boundary: separator)
            for (i, range) in ranges.enumerated() {
                let child = (key.isEmpty ? "" : key + ".") + String(i + 1)
                try parse(body[range], key: child, depth: depth + 1)
            }
            return
        }

        let handle = key.isEmpty ? "1" : key
        if !requested.isEmpty && requested != handle { return }
        let encoding = fields["content-transfer-encoding"]?.first?.lowercased() ?? ""
        let data: Data
        switch encoding {
        case "base64":
            let flat = body.filter { $0 != 9 && $0 != 10 && $0 != 13 && $0 != 32 }
            guard let bytes = Data(base64Encoded: flat) else { throw MailFormatError.invalid }
            data = bytes
        case "quoted-printable": data = MIMEText.unquote(body)
        case "7bit","8bit","binary","": data = body
        default: throw MailFormatError.invalid
        }
        if !isFile, mime == "text/plain" || mime == "text/html" {
            guard requested.isEmpty else { throw MailFormatError.missingPart }
            let content = MIMEText.string(Data(data.prefix(1_048_576)), charset: type["charset"] ?? "")
            let clipped = data.count > 1_048_576 ? "\n[Message clipped]" : ""
            if mime == "text/plain", plain.utf8.count < 1_048_576 {
                if !plain.isEmpty { plain += "\n\n" }
                plain += content + clipped
            } else if mime == "text/html", html.utf8.count < 1_048_576 {
                html += content
            }
            return
        }
        let name = Self.filename(filename, index: handle, type: mime)
        if !requested.isEmpty {
            selected = ["name":name, "base64":data.base64EncodedString()]
            return
        }
        files.append(["part": handle, "name":name, "size":data.count])
        if ["image/png","image/jpeg","image/gif","image/webp"].contains(mime),
           let list = fields["content-id"], list.count == 1 {
            let cid = list[0].trimmingCharacters(in: CharacterSet(charactersIn: "<> "))
            if !cid.isEmpty, cid.utf8.count <= 512 {
                if cids[cid] == nil && !ambiguous.contains(cid) { cids[cid] = handle }
                else { ambiguous.insert(cid); cids[cid] = nil }
            }
        }
    }

    private static func filename(_ value: String?, index: String, type: String) -> String {
        let base = MIMEText.decodeHeader(value ?? "").components(separatedBy: CharacterSet(charactersIn: "\\/:")).last ?? ""
        let name = MIMEText.singleLine(base, limit: 180).trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        let ext = ["image/png":".png","image/jpeg":".jpg","image/gif":".gif","image/webp":".webp",
                   "application/pdf":".pdf","message/rfc822":".eml"][type] ?? ""
        return name.isEmpty ? "Attachment \(index)" + ext : name
    }

    private static func split(_ source: Data) throws -> (Fields,Data) {
        let head = source.prefix(131072)
        let cuts = [head.range(of: Data([13,10,13,10])),head.range(of: Data([10,10]))].compactMap { $0 }
        guard let cut = cuts.min(by: { $0.lowerBound < $1.lowerBound }) else { throw MailFormatError.invalid }
        let raw = MIMEText.string(source[..<cut.lowerBound])
        return (MIMEText.fields(raw),source[cut.upperBound...])
    }

    private static func children(_ data: Data, boundary: String) throws -> [Range<Int>] {
        guard (1...200).contains(boundary.utf8.count), boundary.utf8.allSatisfy({ (32...126).contains($0) })
        else { throw MailFormatError.invalid }
        let marker = Data(("--" + boundary).utf8)
        var start: Int?, cursor = data.startIndex, parts = [Range<Int>]()
        while cursor < data.endIndex,
              let found = data.range(of: marker, in: cursor..<data.endIndex) {
            cursor = found.upperBound
            guard found.lowerBound == data.startIndex || data[found.lowerBound-1] == 10 else { continue }
            let last = data[cursor...].starts(with: [45,45])
            if last { cursor += 2 }
            while cursor < data.endIndex && (data[cursor] == 32 || data[cursor] == 9) { cursor += 1 }
            if cursor < data.endIndex && data[cursor] == 13 { cursor += 1 }
            guard cursor == data.endIndex || data[cursor] == 10 else { continue }
            if let start {
                var end = found.lowerBound
                if end > start && data[end - 1] == 10 { end -= 1 }
                if end > start && data[end - 1] == 13 { end -= 1 }
                guard end > start, parts.count < 512 else { throw MailFormatError.invalid }
                parts.append(start..<end)
            }
            if last { return parts }
            cursor = min(cursor + 1, data.endIndex)
            start = cursor
        }
        guard let start, start < data.endIndex else { throw MailFormatError.invalid }
        parts.append(start..<data.endIndex)
        return parts
    }
}
