import CryptoKit
import Foundation
@preconcurrency import WebKit

/// Local-only asset and data channels. A network server never gets a
/// registered handler, even if it claims to use the same interface.
@MainActor
final class DeviceBridge: NSObject, WKURLSchemeHandler, WKScriptMessageHandlerWithReply {
    private static let scripts = Set("accounts app client compose-files compose inbox-policy mail-list mail-settings ondevice original reader reading recipients refine search seasons sender settings".split(separator:" ").map(String.init))
    private static let styles = Set("accounts compose filters paper reader seasons settings style terminal".split(separator:" ").map(String.init))
    private let root = ServerOrigin.device
    private let accounts: DeviceAccounts
    private let generation: UUID
    private weak var view: WKWebView?
    private var peer = UUID()
    private let content: URL
    private let boot: String?
    var manage: (() -> Void)?
    var export: ((String,Data) -> Bool)?

    init(_ accounts: DeviceAccounts) {
        self.accounts = accounts
        generation = accounts.membership
        let resources = Bundle.main.resourceURL ?? Bundle.main.bundleURL
        content = resources.appendingPathComponent("public",isDirectory:true)
        boot = try? String(contentsOf:resources.appendingPathComponent("DeviceUI.js"),encoding:.utf8)
    }

    func configure(_ config: WKWebViewConfiguration) {
        config.setURLSchemeHandler(self,forURLScheme:"dayfold-inbox")
        guard let boot else { return }
        let controller = config.userContentController
        controller.addScriptMessageHandler(self,contentWorld:.page,name:"dayfoldDevice")
        controller.addUserScript(WKUserScript(source:boot,injectionTime:.atDocumentStart,forMainFrameOnly:true))
    }

    func attach(_ view: WKWebView) { self.view = view }
    func reset() { peer = UUID() }

    static func resource(_ path:String) -> (name:String, type:String)? {
        switch path {
        case "/": return ("index.html", "text/html")
        case "/icon.png": return ("icon.png","image/png")
        case "/icon.svg": return ("icon.svg","image/svg+xml")
        case "/manifest.webmanifest": return ("manifest.webmanifest","application/manifest+json")
        default:
            guard path.hasPrefix("/") else { return nil }
            let name = String(path.dropFirst())
            if name.hasSuffix(".js"), scripts.contains(String(name.dropLast(3))) { return (name,"text/javascript") }
            if name.hasSuffix(".css"), styles.contains(String(name.dropLast(4))) { return (name,"text/css") }
            return nil
        }
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard view === webView, boot != nil, accounts.membership == generation,
              task.request.httpMethod == "GET", let url = task.request.url,
              root.allows(url), url.query == nil, url.fragment == nil,
              let path = URLComponents(url:url,resolvingAgainstBaseURL:false)?.percentEncodedPath,
              let file = Self.resource(path), let data = try? Data(contentsOf: content.appendingPathComponent(file.name)),
              data.count <= 2_000_000 else {
            task.didFailWithError(URLError(.resourceUnavailable))
            return
        }
        let csp = "default-src 'none'; base-uri 'none'; form-action 'none'; script-src dayfold-inbox:; style-src dayfold-inbox:; img-src dayfold-inbox: blob:; connect-src 'none'"
        let headers = ["Content-Type":file.type, "Content-Length":String(data.count),
                       "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff",
                       "Content-Security-Policy":csp, "Referrer-Policy":"no-referrer"]
        guard let response = HTTPURLResponse(url:url,statusCode:200,httpVersion:nil,headerFields:headers) else {
            task.didFailWithError(URLError(.badServerResponse))
            return
        }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    // File reads complete synchronously on the main actor before stop can run.
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

    private func trusted(_ message: WKScriptMessage) -> Bool {
        let frame = message.frameInfo, source = frame.securityOrigin
        guard let view, view === message.webView, accounts.membership == generation else { return false }
        return root.allowsMainFrame(frame.isMainFrame,request:frame.request.url,page:view.url,
                                    scheme:source.protocol,host:source.host,port:source.port)
    }

    private func json(_ value:[String:Any]) throws -> String {
        String(decoding:try JSONSerialization.data(withJSONObject:["status":200,"value":value]),as:UTF8.self)
    }

    private func respond(_ action:String, _ payload:[String:Any], peer:UUID) async throws -> String {
        switch action {
        case "manage":
            guard payload.isEmpty, let manage, view?.window != nil else { throw AccountProblem.invalid }
            manage()
            return try json([:])
        case "refresh":
            guard payload.isEmpty else { throw AccountProblem.invalid }
            return try json(["failedAccounts":try await accounts.refresh(force:true)])
        case "export","digest":
            let exporting = action == "export"
            let limit = (exporting ? 25 : 8) * 1024 * 1024
            guard payload.count == (exporting ? 2 : 1), let encoded = payload["base64"] as? String,
                  encoded.utf8.count <= ((limit + 2) / 3 * 4), let bytes = Data(base64Encoded:encoded),
                  bytes.count <= limit else { throw AccountProblem.invalid }
            if exporting {
                guard let name = payload["name"] as? String, name.utf8.count <= 2048, view?.window != nil,
                      export?(name,bytes) == true else { throw AccountProblem.invalid }
                return try json([:])
            }
            let digest = SHA256.hash(data:bytes).map { String(format:"%02x",$0) }.joined()
            return try json(["hex":digest])
        default:
            let request = try JSONSerialization.data(withJSONObject:payload)
            let data = try await accounts.local().request(action,data:request,peer:peer.uuidString)
            guard let text = String(data:data,encoding:.utf8) else { throw AccountProblem.unavailable }
            return text
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler reply: @escaping (Any?, String?) -> Void) {
        guard trusted(message), let input = message.body as? [String:Any], input.count == 2,
              let action = input["action"] as? String, let payload = input["payload"] as? [String:Any] else {
            return reply(nil,"Unavailable")
        }
        let id = peer
        Task { @MainActor [weak self] in
            guard let self, self.peer == id, self.trusted(message),
                  let value = try? await self.respond(action,payload,peer:id),
                  self.peer == id, self.trusted(message) else { return reply(nil,"Unavailable") }
            reply(value,nil)
        }
    }
}
