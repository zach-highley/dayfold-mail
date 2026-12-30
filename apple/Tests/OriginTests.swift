import Foundation

/// Offline checks for the URL boundary shared by navigation and downloads.
@main
struct OriginTests {
    static func main() throws {
        let origin = ServerOrigin(" https://MAIL.example.test:443/ ")!
        precondition(origin.authority == "https://mail.example.test")
        let inputs = [
            "https://.", "https://..", "https://-host.example", "https://host..example",
            "https://mail-" + String(repeating: "a", count: 64) + ".test",
            "file:///etc", "http://mail.example.test", "https://", "https://example.test/mail",
            "https://mail.example.test/#inbox", "https://mail.example.test?account=any",
            "https://user@example.test", "https://user:pass@example.test", "https://example.test:0",
            "https://example.test:65536", "https://example.test:443@third.example.test",
            "http://localhost.example.test", "http://127.0.0.1.example.test", "javascript:alert(1)"
        ]
        for input in inputs { precondition(ServerOrigin(input) == nil) }
        #if os(macOS)
        precondition(ServerOrigin("http://127.0.0.1:9191") != nil)
        precondition(ServerOrigin("http://localhost:9191") != nil)
        #else
        precondition(ServerOrigin("http://127.0.0.1:9191") == nil)
        #endif
        precondition(origin.allows(URL(string: "https://mail.example.test/api/page?start=1")))
        precondition(!origin.allows(URL(string: "https://mail.example.test:8080/")))
        precondition(!origin.allows(URL(string: "https://mail.example.test.evil.test/")))
        precondition(!origin.allows(URL(string: "https://user@mail.example.test/")))
        precondition(!origin.allows(URL(string: "message://test")))
        precondition(origin.allowsBlob(URL(string: "blob:https://mail.example.test/abc")))
        precondition(!origin.allowsBlob(URL(string: "blob:https://outside.example.test/abc")))
        for location in ["https://mail.example.test", "https://mail.example.test/",
                         "https://mail.example.test:443/#connections"] {
            precondition(origin.allowsDocument(URL(string: location)))
        }
        for location in ["https://mail.example.test//", "https://mail.example.test/api/message",
                         "https://mail.example.test/?setup", "https://mail.example.test/%2F",
                         "https://mail.example.test/%2e", "https://mail.example.test:444/",
                         "file:///tmp/TEST", "blob:https://mail.example.test/file", "about:srcdoc"] {
            precondition(!origin.allowsDocument(URL(string: location)))
        }
        let custom = ServerOrigin("https://mail.example.test:8443")!
        func permitted(_ main: Bool = true, _ scheme: String = "https", _ host: String = "mail.example.test",
                       _ port: Int = 8443, request: String = "/", page: String = "/") -> Bool {
            custom.allowsMainFrame(main, request: URL(string: custom.authority + request),
                                  page: URL(string: custom.authority + page), scheme: scheme, host: host, port: port)
        }
        precondition(permitted() && permitted(page: "/#connections"))
        precondition(!permitted(false) && !permitted(true, "http") && !permitted(true, "https", "outside.test"))
        precondition(!permitted(true, "https", "mail.example.test", 0))
        precondition(!permitted(request: "/api/inbox") && !permitted(page: "/index.html"))
        precondition(origin.allowsMainFrame(true, request: origin.url, page: origin.url,
                                            scheme: "https", host: "mail.example.test", port: 0))
        precondition(!origin.allowsMainFrame(true, request: nil, page: origin.url,
                                             scheme: "https", host: "mail.example.test", port: 443))
        let json = try JSONSerialization.jsonObject(with: Data(origin.contentRules.utf8))
        precondition((json as? [Any])?.count == 3)
        print("TEST origin validation, navigation and download boundaries passed")
    }
}
