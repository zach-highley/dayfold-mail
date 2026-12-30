import Foundation

/// A mail link is always inspectable. Only a narrowly parsed public web address
/// can be opened. No request, prefetch or DNS lookup occurs during inspection.
struct BrowserAddress: Identifiable {
    let id = UUID()
    let text: String
    let destination: URL?

    init(_ text: String, server: ServerOrigin) {
        self.text = text
        destination = Self.parse(text, server: server)
    }

    private static func parse(_ raw: String, server: ServerOrigin) -> URL? {
        guard raw.utf8.count <= 8192,
              raw.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
              let decoded = raw.removingPercentEncoding,
              decoded.rangeOfCharacter(from: .controlCharacters) == nil,
              !decoded.contains("\\"), !decoded.contains("\u{2028}"), !decoded.contains("\u{2029}"),
              let parts = URLComponents(string: raw),
              let scheme = parts.scheme?.lowercased(), ["http", "https"].contains(scheme),
              raw.lowercased().hasPrefix(scheme + "://"),
              parts.user == nil, parts.password == nil,
              let host = parts.host?.lowercased(), host.count <= 253,
              host != server.url.host?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".")) else { return nil }

        let authority = raw.dropFirst(scheme.count + 3).prefix { !"/?#".contains($0) }
        let standard = scheme == "https" ? 443 : 80
        guard authority.utf8.allSatisfy({ $0 < 128 }),
              [host, host + ":\(standard)"].contains(authority.lowercased()),
              parts.port == nil || parts.port == standard else { return nil }

        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.count >= 2, let suffix = labels.last, suffix.count >= 2,
              suffix.utf8.allSatisfy({ (97...122).contains($0) }),
              labels.allSatisfy({ label in
                  (1...63).contains(label.count) && !label.hasPrefix("xn--")
                    && !label.hasPrefix("-") && !label.hasSuffix("-")
                    && label.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
              }) else { return nil }
        let restricted = ["localhost", "localdomain", "local", "internal", "lan", "home", "corp", "private",
                          "intranet", "onion", "arpa", "invalid", "example", "test", "alt", "ts.net",
                          "tailscale.net", "nip.io", "sslip.io", "localtest.me", "lvh.me"]
        guard !restricted.contains(where: { host == $0 || host.hasSuffix("." + $0) }),
              let url = parts.url, url.host?.lowercased() == host else { return nil }
        return url
    }
}

/// Check every address returned by the system resolver after the person approves.
/// The system browser controls subsequent lookups and redirects.
enum BrowserNetwork {
    static func isPublic(_ bytes: [UInt8]) -> Bool {
        if bytes.count == 4 {
            let a = bytes[0], b = bytes[1], c = bytes[2]
            if [0, 10, 127].contains(a) || a >= 224 { return false }
            if a == 100 && (64...127).contains(b) { return false }
            if a == 169 && b == 254 || a == 172 && (16...31).contains(b) { return false }
            if a == 192 && (b == 168 || b == 0 && (c == 0 || c == 2) || b == 88 && c == 99) { return false }
            if a == 198 && (b == 18 || b == 19 || b == 51 && c == 100) { return false }
            return !(a == 203 && b == 0 && c == 113)
        }
        guard bytes.count == 16 else { return false }
        if bytes.starts(with: [0, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0]) {
            return isPublic(Array(bytes.suffix(4))) // NAT64
        }
        guard bytes[0] & 0xe0 == 0x20 else { return false }
        if bytes.starts(with: [0x20, 1]), bytes[2] <= 1 || bytes.starts(with: [0x20, 1, 0x0d, 0xb8]) {
            return false
        }
        return !bytes.starts(with: [0x20, 2]) && !(bytes.starts(with: [0x3f, 0xff]) && bytes[2] < 16)
    }

    static func resolvesPublicly(_ host: String) -> Bool {
        publicAddress(host) != nil
    }

    static func publicAddress(_ host: String) -> [UInt8]? {
        var hints = addrinfo()
        hints.ai_family = AF_UNSPEC
        hints.ai_socktype = SOCK_STREAM
        var first: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(host + ".", nil, &hints, &first) == 0, let first else { return nil }
        defer { freeaddrinfo(first) }
        var chosen: [UInt8]?
        var next: UnsafeMutablePointer<addrinfo>? = first
        while let entry = next?.pointee {
            guard let address = entry.ai_addr else { return nil }
            let bytes: [UInt8]
            switch entry.ai_family {
            case AF_INET:
                let value = UnsafeRawPointer(address).load(as: sockaddr_in.self).sin_addr
                bytes = withUnsafeBytes(of: value) { Array($0) }
            case AF_INET6:
                let value = UnsafeRawPointer(address).load(as: sockaddr_in6.self).sin6_addr
                bytes = withUnsafeBytes(of: value) { Array($0) }
            default: return nil
            }
            guard isPublic(bytes) else { return nil }
            if chosen == nil { chosen = bytes }
            next = entry.ai_next
        }
        return chosen
    }
}
