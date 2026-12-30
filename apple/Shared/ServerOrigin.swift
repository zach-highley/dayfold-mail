import Foundation

/// A bare server origin. Credentials and paths are never stored in defaults.
struct ServerOrigin: Equatable {
    let url: URL
    let authority: String

    init?(_ input: String) {
        let raw = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parts = URLComponents(string: raw),
              let scheme = parts.scheme?.lowercased(),
              let host = parts.host?.lowercased(), !host.isEmpty,
              parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil,
              ["", "/"].contains(parts.percentEncodedPath),
              (1...65535).contains(parts.port ?? 443),
              host == "[::1]" || host.range(of: #"^[a-z0-9.-]+$"#, options: .regularExpression) != nil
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

    func allows(_ url: URL?) -> Bool {
        guard let url, url.scheme == self.url.scheme, url.host == self.url.host,
              url.user == nil, url.password == nil else { return false }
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
        guard let url, url.scheme == "blob" else { return false }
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
