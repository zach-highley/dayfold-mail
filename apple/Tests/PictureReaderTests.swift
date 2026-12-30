import AppKit
import WebKit

/// The companion TEST server is bound only to loopback. No persistent store.
@main
struct PictureReaderTests {
    @MainActor
    static func main() throws {
        _ = NSApplication.shared
        let args = CommandLine.arguments
        guard args.count == 3, let port = UInt16(args[1]), port > 0,
              let server = ServerOrigin("http://127.0.0.1:\(port)"),
              let rules = WKContentRuleListStore(url: URL(fileURLWithPath: args[2], isDirectory: true))
        else { exit(1) }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 640, height: 480), configuration: configuration)
        let bridge = PictureBridge(origin: server)
        bridge.install(on: view)
        rules.compileContentRuleList(forIdentifier: "TEST", encodedContentRuleList: try server.contentRules) { list, error in
            guard let list, error == nil else { exit(1) }
            view.configuration.userContentController.add(list)
            view.load(URLRequest(url: server.url))
        }
        let end = Date().addingTimeInterval(20)
        while Date() < end {
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
            if view.title == "TEST passed" { return }
            if view.title == "TEST failed" { break }
        }
        exit(1)
    }
}
