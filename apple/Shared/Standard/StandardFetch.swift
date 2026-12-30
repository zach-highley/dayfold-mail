import Foundation

// Parse only the requested FETCH grammar. A literal is consumed immediately
// at its announced octet count, before looking for any subsequent attributes.
struct StandardFetch {
    var uid: UInt32?
    var flags: Set<String>?
    var date: String?
    var header: Data?
    var text: Data?
    var raw: Data?

    private static let attribute = try! NSRegularExpression(
        pattern: #"^(?:UID +([0-9]+)|FLAGS +\(([^()]*)\)|INTERNALDATE +"([^"]+)"|BODY\[(HEADER\.FIELDS +\([A-Z0-9 \-"]+\)|TEXT|)\](?:<([0-9]+)>)? +(?:\{([0-9]+)\}$|"((?:[^"\\]|\\["\\])*)"))"#,
        options: [.caseInsensitive]
    )

    static func read(_ initial: String, raw: Bool, wire: StandardWire) async throws -> Self {
        var record = Self()
        var tail = initial
        for _ in 0..<12 {
            let line = String(tail.drop(while: { $0 == " " }))
            if line == ")" { return record }
            guard let match = attribute.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) else {
                throw StandardFailure.malformed
            }
            func capture(_ n: Int) -> String? {
                guard let range = Range(match.range(at: n), in: line) else { return nil }
                return String(line[range])
            }
            guard let full = Range(match.range, in: line) else { throw StandardFailure.malformed }
            tail = String(line[full.upperBound...])
            if let value = capture(1) {
                guard let n = UInt32(value), n > 0, record.uid == nil else { throw StandardFailure.malformed }
                record.uid = n
            } else if let value = capture(2) {
                guard record.flags == nil else { throw StandardFailure.malformed }
                record.flags = Set(value.uppercased().split(separator: " ").map(String.init))
            } else if let value = capture(3) {
                guard record.date == nil else { throw StandardFailure.malformed }
                record.date = value
            } else if let section = capture(4)?.uppercased() {
                let partial = capture(5)
                guard raw == section.isEmpty, partial == nil || (section == "TEXT" && partial == "0") else {
                    throw StandardFailure.malformed
                }
                let limit = raw ? StandardWire.maxMessage : (section == "TEXT" ? 2048 : 65_536)
                let content: Data
                if let length = capture(6) {
                    guard tail.isEmpty, let size = Int(length), size <= limit else { throw StandardFailure.limit }
                    content = try await wire.literal(size)
                    tail = try await wire.line()
                } else if let quoted = capture(7) {
                    let unescaped = quoted.replacingOccurrences(of: "\\\"", with: "\"")
                        .replacingOccurrences(of: "\\\\", with: "\\")
                    guard unescaped.utf8.count <= limit else { throw StandardFailure.limit }
                    content = Data(unescaped.utf8)
                } else {
                    throw StandardFailure.malformed
                }
                if raw && record.raw == nil { record.raw = content }
                else if section == "TEXT" && record.text == nil { record.text = content }
                else if section.hasPrefix("HEADER.FIELDS") && record.header == nil { record.header = content }
                else { throw StandardFailure.malformed }
            } else {
                throw StandardFailure.malformed
            }
            guard tail.first == " " || tail == ")" else { throw StandardFailure.malformed }
        }
        throw StandardFailure.limit
    }
}
