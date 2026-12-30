import Foundation

/// Offline by default. A port argument is used by the isolated loopback fixture only.
@main
struct ServerCheckTests {
    static func main() async {
        let origin = ServerOrigin("https://mail.example.test")!
        func response(_ status: Int, _ version: String? = nil, url: URL? = nil) -> HTTPURLResponse {
            let headers = version.map { ["X-Dayfold-Protocol": $0] }
            return HTTPURLResponse(url: url ?? origin.url, statusCode: status,
                                   httpVersion: "HTTP/1.1", headerFields: headers)!
        }
        let cases: [(HTTPURLResponse, ServerCheck)] = [
            (response(200,"1"), .supported), (response(200,"2"), .unsupported),
            (response(200,"1",url: URL(string:"https://other.test")), .redirect),
            (response(200), .legacy), (response(401), .forbidden), (response(403), .forbidden),
            (response(302), .redirect), (response(404), .unsupported), (response(503), .unavailable)
        ]
        for (reply, expected) in cases {
            precondition(ServerCheck.classify(reply, from: origin) == expected)
        }
        for code in [200,403,404,405,501] {
            precondition(ServerCheck.needsPage(response(code), from: origin))
            precondition(!ServerCheck.needsPage(response(code,"1"), from: origin))
        }
        precondition(!ServerCheck.needsPage(response(302), from: origin))
        let markup = #"<title>Dayfold Mail</title><div id="rows"></div><button id="sync"></button><button id="settings"></button><script src="/app.js"></script>"#
        precondition(ServerCheck.matchesLegacyPage(Data(markup.utf8)))
        precondition(!ServerCheck.matchesLegacyPage(Data("<title>Dayfold Mail</title>".utf8)))
        precondition(!ServerCheck.matchesLegacyPage(Data((markup + String(repeating:" ",count:32768)).utf8)))
        precondition(ServerCheck.failure(URLError(.notConnectedToInternet)) == .offline)
        precondition(ServerCheck.failure(URLError(.serverCertificateUntrusted)) == .certificate)
        precondition(ServerCheck.failure(URLError(.userAuthenticationRequired)) == .forbidden)
        print("TEST compatible, legacy, denied, redirect, offline and unsupported classifications passed")

        if CommandLine.arguments.count == 2 {
            guard let port = UInt16(CommandLine.arguments[1]), port > 0,
                  let host = ServerOrigin("http://127.0.0.1:\(port)") else { exit(1) }
            let checks: [ServerCheck] = [.supported, .legacy, .forbidden, .redirect, .unsupported, .unsupported]
            for expected in checks {
                let actual = await ServerCheck.verify(host)
                guard actual == expected else { print("TEST failed: expected \(expected), got \(actual)"); exit(1) }
            }
            print("TEST anonymous compatibility probe passed")
        }
    }
}
