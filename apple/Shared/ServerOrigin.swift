import Foundation

/// A bare server origin. Credentials and paths are never stored in defaults.
struct ServerOrigin: Equatable {
    let url: URL
    let authority: String
    // Only an explicitly chosen device account gets the signed, bundled UI.
    // No URL, preferences string or setup link may select this private scheme.
    private init() {
        authority = "dayfold-inbox://device"
        url = URL(string: authority + "/")!
    }
    static let device = ServerOrigin()
    var isDevice: Bool { self == Self.device }

    init?(_ input: String) {
        let raw = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parts = URLComponents(string: raw),
              let scheme = parts.scheme?.lowercased(),
              let host = parts.host?.lowercased(), !host.isEmpty,
              parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil,
              ["", "/"].contains(parts.percentEncodedPath),
              (1...65535).contains(parts.port ?? 443),
              Self.validHost(host)
        else { return nil }

        #if os(macOS)
        let loopback = ["localhost", "127.0.0.1", "[::1]"].contains(host)
        guard scheme == "https" || (scheme == "http" && loopback) else { return nil }
        #else
        guard scheme == "https" else { return nil }
        #endif

        let explicit = parts.port.map { ":\($0)" } ?? ""
        let base = "\(scheme)://\(host)"
        let spelled = base + explicit
        guard [spelled, spelled + "/"].contains(raw.lowercased()) else { return nil }
        let defaultPort = scheme == "https" ? 443 : 80
        authority = parts.port == defaultPort ? base : spelled
        guard let canonical = URL(string: authority + "/") else { return nil }
        url = canonical
    }

    private static func validHost(_ host: String) -> Bool {
        if host == "[::1]" { return true }
        let name = host.hasSuffix(".") ? host.dropLast() : host[...]
        return !name.isEmpty && name.utf8.count <= 253 &&
            name.split(separator: ".", omittingEmptySubsequences: false).allSatisfy { label in
                (1...63).contains(label.utf8.count) && !label.hasPrefix("-") && !label.hasSuffix("-") &&
                    label.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
            }
    }

    func allows(_ url: URL?) -> Bool {
        guard let url, url.scheme == self.url.scheme, url.host == self.url.host,
              url.user == nil, url.password == nil else { return false }
        if isDevice { return url.port == nil && url.absoluteString.hasPrefix(authority + "/") }
        let standard = url.scheme == "https" ? 443 : 80
        return (url.port ?? standard) == (self.url.port ?? standard)
    }

    // Only the server root hosts the Dayfold UI. API responses and assets must
    // never become a new page with native privileges. Settings uses fragments.
    func allowsDocument(_ url: URL?) -> Bool {
        guard allows(url), let url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return false }
        return ["", "/"].contains(parts.percentEncodedPath) && parts.query == nil
    }

    func allowsMainFrame(_ main: Bool, request: URL?, page: URL?,
                         scheme: String, host: String, port: Int) -> Bool {
        let standard = scheme == "https" ? 443 : 80
        return main && allowsDocument(request) && allowsDocument(page)
            && scheme == url.scheme && host == url.host
            && (port == 0 ? standard : port) == (url.port ?? standard)
    }

    func allowsBlob(_ url: URL?) -> Bool {
        guard !isDevice, let url, url.scheme == "blob" else { return false }
        return allows(URL(string: String(url.absoluteString.dropFirst(5))))
    }

    // Block third-party resources as well as top-level navigations and downloads.
    var contentRules: String {
        get throws {
            let escaped = NSRegularExpression.escapedPattern(for: authority)
            let rules = [
                ["trigger": ["url-filter": ".*"], "action": ["type": "block"]],
                ["trigger": ["url-filter": "^\(escaped)/"], "action": ["type": "ignore-previous-rules"]],
                ["trigger": ["url-filter": "^blob:\(escaped)/"], "action": ["type": "ignore-previous-rules"]]
            ]
            return String(decoding: try JSONSerialization.data(withJSONObject: rules), as: UTF8.self)
        }
    }
}
