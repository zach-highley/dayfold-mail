import SwiftUI
@preconcurrency import WebKit

@MainActor
final class BrowserLinks: NSObject, ObservableObject, WKScriptMessageHandler {
    private let origin: ServerOrigin
    private weak var webView: WKWebView?
    @Published var selection: BrowserAddress?
    @Published var pairing: SetupCode?
    @Published private(set) var checking = false
    @Published private(set) var failure: String?

    init(origin: ServerOrigin) {
        self.origin = origin
    }

    func install(on webView: WKWebView) {
        self.webView = webView
        let controller = webView.configuration.userContentController
        // Only the app's isolated script can send this message. Native navigation
        // callbacks alone do not expose rel or distinguish synthetic anchor clicks.
        let script = """
        window.addEventListener('click', event => {
            if (!event.isTrusted || event.defaultPrevented || event.button !== 0) return;
            const a = event.composedPath().find(item => item instanceof HTMLAnchorElement);
            if (!a || a.target !== '_blank' || !a.relList.contains('noreferrer') ||
                !a.relList.contains('noopener') || a.hasAttribute('download') || a.hasAttribute('ping')) return;
            event.preventDefault();
            const address = a.getAttribute('href');
            if (address && address.length <= 32768)
                window.webkit.messageHandlers.dayfoldBrowser.postMessage(address);
        }, true);
        """
        controller.add(self, contentWorld: .defaultClient, name: "dayfoldBrowser")
        controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart,
                                               forMainFrameOnly: true, in: .defaultClient))
        let signal = "Object.defineProperty(globalThis, 'dayfoldExternalLinks', {value:true});"
        controller.addUserScript(WKUserScript(source: signal, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let frame = message.frameInfo, source = frame.securityOrigin
        guard let webView, webView === message.webView, !webView.isLoading, webView.window != nil,
              selection == nil, pairing == nil, let raw = message.body as? String,
              origin.allowsMainFrame(frame.isMainFrame, request: frame.request.url, page: webView.url,
                                     scheme: source.protocol, host: source.host, port: source.port) else { return }
        if !origin.isDevice, raw == "/connect" {
            pairing = SetupCode(origin)
            return
        }
        if !origin.isDevice, raw == "/#connections", let settings = URL(string: origin.authority + "/#connections") {
            // A fixed, relative account-setup action on the user's own server.
            open(settings)
            return
        }
        failure = nil
        checking = false
        selection = BrowserAddress(raw, server: origin)
    }

    func cancel() {
        selection = nil
        pairing = nil
        checking = false
        failure = nil
    }

    func confirm(_ link: BrowserAddress) {
        guard selection?.id == link.id, !checking, failure == nil,
              let url = link.destination, let host = url.host else { return }
        checking = true
        Task { [weak self] in
            let allowed = await Task.detached(priority: .userInitiated) {
                BrowserNetwork.resolvesPublicly(host)
            }.value
            guard let self, self.selection?.id == link.id else { return }
            self.checking = false
            guard allowed, self.webView?.window != nil, self.webView?.isLoading == false,
                  self.origin.allowsDocument(self.webView?.url) else {
                self.failure = "Couldn’t verify a public destination. Check the address and your connection."
                return
            }
            self.open(url)
        }
    }

    private func open(_ url: URL) {
        #if os(macOS)
        if NSWorkspace.shared.open(url) { cancel() }
        else { failure = "Couldn’t open the browser." }
        #else
        let id = selection?.id
        UIApplication.shared.open(url) { [weak self] opened in
            guard let self, self.selection?.id == id else { return }
            if opened { self.cancel() }
            else { self.failure = "Couldn’t open the browser." }
        }
        #endif
    }
}

struct BrowserPrompt: View {
    @ObservedObject var links: BrowserLinks

    var body: some View {
        Color.clear.frame(width: 0, height: 0)
            .sheet(item: $links.selection) { link in
                BrowserSheet(links: links, link: link)
            }
            .sheet(item: $links.pairing) { code in
                SetupCodeSheet(code:code)
            }
    }
}

private struct BrowserSheet: View {
    @ObservedObject var links: BrowserLinks
    let link: BrowserAddress
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Label("Web address", systemImage: "link").font(.headline)
                Spacer()
                Button("Cancel") { links.cancel() }.keyboardShortcut(.cancelAction)
            }
            if let host = link.destination?.host {
                Text(verbatim: host).font(.title3.bold()).textSelection(.enabled)
            }
            ScrollView {
                Text(verbatim: link.text.components(separatedBy: .controlCharacters).joined(separator: "�"))
                    .font(.callout.monospaced()).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(12).background(.quaternary, in: RoundedRectangle(cornerRadius: 10))
            if let error = links.failure {
                Text(error).font(.callout)
            } else if link.destination == nil {
                Text("Dayfold opens public web links only. You can still copy this address.").font(.callout)
            } else if link.destination?.scheme?.lowercased() == "http" {
                Text("This link uses HTTP. Your connection won’t be encrypted.").font(.callout)
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 14) { actions }
                VStack(spacing: 14) { actions }
            }
        }
        .padding(22)
        #if os(macOS)
        .frame(width: 490, height: 360)
        #else
        .presentationDetents([.medium, .large])
        #endif
    }

    @ViewBuilder private var actions: some View {
        Button(copied ? "Copied" : "Copy address") {
            #if os(macOS)
            NSPasteboard.general.clearContents()
            copied = NSPasteboard.general.setString(link.text, forType: .string)
            #else
            UIPasteboard.general.setItems([["public.utf8-plain-text": link.text]], options: [.localOnly: true])
            copied = true
            #endif
        }
        if link.destination != nil && links.failure == nil {
            Button(links.checking ? "Checking…" : "Open in browser") { links.confirm(link) }
                .buttonStyle(.borderedProminent).disabled(links.checking)
        }
    }
}
