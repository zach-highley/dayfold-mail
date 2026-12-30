import Foundation

/// A setup link carries only a server address. The caller still needs to
/// display that address, obtain confirmation and check the server protocol.
enum DeviceLink {
    private static let prefix = "dayfold://connect?server="
    private static let literal = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789.-")

    static func parse(_ url: URL) -> ServerOrigin? {
        let raw = url.absoluteString
        guard url.baseURL == nil, raw.utf8.count <= 320, raw.hasPrefix(prefix),
              let value = String(raw.dropFirst(prefix.count)).removingPercentEncoding,
              let origin = ServerOrigin(value), supported(origin),
              let encoded = origin.authority.addingPercentEncoding(withAllowedCharacters: literal),
              raw == prefix + encoded else { return nil }
        return origin
    }

    static func share(_ origin: ServerOrigin) -> URL? {
        guard supported(origin) else { return nil }
        return URL(string: origin.authority + "/connect")
    }

    private static func supported(_ origin: ServerOrigin) -> Bool {
        guard origin.url.scheme == "https", let host = origin.url.host,
              !host.hasSuffix(".") else { return false }
        // URL parsers can interpret a numeric final label as a shortened,
        // octal or hex IP. Accept only a complete dotted-decimal IPv4 here.
        let labels = host.split(separator: ".")
        guard let last = labels.last else { return false }
        if last.allSatisfy({ $0.isNumber }) ||
            (last.hasPrefix("0x") && last.dropFirst(2).allSatisfy({ $0.isHexDigit })) {
            return labels.count == 4 && labels.allSatisfy {
                guard let byte = UInt8($0) else { return false }
                return String(byte) == String($0)
            }
        }
        return true
    }
}
