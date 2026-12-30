import SwiftUI
import UniformTypeIdentifiers
@preconcurrency import WebKit

struct Attachment: FileDocument {
    static var readableContentTypes: [UTType] { [.data] }
    let bytes: Data
    init(bytes: Data) { self.bytes = bytes }
    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        bytes = data
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: bytes)
    }
}

@MainActor
final class MailSession: NSObject, ObservableObject, WKNavigationDelegate, WKDownloadDelegate {
    let webView: WKWebView
    let origin: ServerOrigin
    let intelligence: IntelligenceBridge
    let browser: BrowserLinks
    private let pictures: PictureBridge
    #if os(macOS)
    private let picker: AttachmentPicker
    #endif
    @Published var askForAI = false
    @Published var showServer = false
    private let temporary = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    private let maxSize = 25 * 1024 * 1024
    private var store: WKContentRuleListStore?
    private var configured = false
    private var pending: (id: ObjectIdentifier, url: URL)?
    @Published var loading = true
    @Published var problem: String?
    @Published var exporting = false
    @Published var downloadFailed = false
    var document: Attachment?
    var filename = "Attachment"

    init(origin: ServerOrigin) {
        self.origin = origin
        intelligence = IntelligenceBridge(origin: origin)
        browser = BrowserLinks(origin: origin)
        pictures = PictureBridge(origin: origin)
        #if os(macOS)
        picker = AttachmentPicker(origin: origin)
        #endif
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addScriptMessageHandler(intelligence, contentWorld: .page, name: "dayfoldAI")
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        intelligence.ask = { [weak self] in self?.askForAI = true }
        intelligence.openServer = { [weak self] in self?.showServer = true }
        webView.navigationDelegate = self
        browser.install(on: webView)
        pictures.install(on: webView)
        #if os(macOS)
        // iOS already handles file inputs with Safari's native picker.
        webView.uiDelegate = picker
        #endif
        webView.allowsLinkPreview = false
        load()
    }

    deinit {
        try? FileManager.default.removeItem(at: temporary)
    }

    enum Control: String {
        case today, commands, compose, settings
    }

    var ready: Bool { !loading && problem == nil }

    func activate(_ control: Control) {
        guard ready, origin.allowsDocument(webView.url) else { return }
        // Run in an isolated world, with no message data crossing the bridge.
        let script = """
        if (location.origin !== expected || document.querySelector('dialog[open]')) return;
        const button = document.getElementById(control);
        if (!(button instanceof HTMLButtonElement) || button.disabled) return;
        document.body.classList.remove('drawer');
        button.click();
        """
        webView.callAsyncJavaScript(script, arguments: ["expected": origin.authority, "control": control.rawValue],
                                    in: nil, in: .defaultClient, completionHandler: nil)
    }

    enum EditState { case clear, composing, busy, unknown }

    func checkEditor(_ completion: @escaping (EditState) -> Void) {
        guard let url = webView.url else { return completion(.clear) }
        guard origin.allowsDocument(url) else { return completion(.unknown) }
        let script = """
        if (location.origin !== expected) return 'unknown';
        const editor = document.querySelector('dialog.composer[open]');
        if (!editor) return 'clear';
        return editor.querySelector('#save:disabled, #confirm:disabled') ? 'busy' : 'composing';
        """
        webView.callAsyncJavaScript(script, arguments: ["expected": origin.authority],
                                    in: nil, in: .defaultClient) { result in
            switch (try? result.get()) as? String {
            case "clear": completion(.clear)
            case "composing": completion(.composing)
            case "busy": completion(.busy)
            default: completion(.unknown)
            }
        }
    }

    func reload() {
        load()
    }

    private func load() {
        problem = nil
        loading = true
        if configured {
            webView.load(URLRequest(url: origin.url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30))
            return
        }
        do {
            try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
            guard let rules = WKContentRuleListStore(url: temporary) else { throw CocoaError(.fileReadUnknown) }
            store = rules
            rules.compileContentRuleList(forIdentifier: "Dayfold", encodedContentRuleList: try origin.contentRules) {
                [weak self] list, error in
                guard let self else { return }
                guard let list, error == nil else {
                    self.problem = "Couldn’t enable private browsing rules."
                    return
                }
                self.webView.configuration.userContentController.add(list)
                self.configured = true
                self.load()
            }
        } catch {
            problem = "Couldn’t prepare a private session."
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let target = action.request.url
        // BrowserLinks handles trusted anchor taps separately. No new window
        // or cross-origin navigation is ever permitted inside the web view.
        if action.shouldPerformDownload && action.sourceFrame.isMainFrame
            && origin.allowsDocument(action.sourceFrame.request.url)
            && (origin.allows(target) || origin.allowsBlob(target)) {
            decisionHandler(.download)
        } else if action.targetFrame?.isMainFrame == true && origin.allowsDocument(target) {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard response.isForMainFrame && origin.allowsDocument(response.response.url) else {
            problem = "The server returned an address outside this connection."
            return decisionHandler(.cancel)
        }
        if let http = response.response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            problem = "Check the server address and your network access, then try again."
            return decisionHandler(.cancel)
        }
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        browser.cancel()
        pictures.cancel()
        #if os(macOS)
        picker.cancel()
        #endif
        intelligence.cancel()
        askForAI = false
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loading = false
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        fail(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        fail(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        browser.cancel()
        pictures.cancel()
        #if os(macOS)
        picker.cancel()
        #endif
        problem = "The mail view stopped responding. Reload to reconnect."
    }

    private func fail(_ error: Error) {
        guard (error as? URLError)?.code != .cancelled else { return }
        problem = "Check your private network and server address, then try again."
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) {
        decisionHandler(origin.allows(request.url) ? .allow : .cancel)
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let source = download.originalRequest?.url
        guard pending == nil, !exporting, response.expectedContentLength <= Int64(maxSize),
              origin.allows(response.url) || origin.allowsBlob(source) else {
            downloadFailed = true
            return completionHandler(nil)
        }
        let unsafe = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/\\:"))
        let safe = suggestedFilename.components(separatedBy: unsafe).joined(separator: "_")
            .trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        filename = safe.isEmpty ? "Attachment" : String(safe.prefix(160))
        let destination = temporary.appendingPathComponent(UUID().uuidString)
        pending = (ObjectIdentifier(download), destination)
        completionHandler(destination)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let item = pending, item.id == ObjectIdentifier(download) else { return }
        defer {
            pending = nil
            try? FileManager.default.removeItem(at: item.url)
        }
        do {
            let values = try item.url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
            guard values.isRegularFile == true, let size = values.fileSize, size <= maxSize else {
                throw CocoaError(.fileReadTooLarge)
            }
            document = try Attachment(bytes: Data(contentsOf: item.url))
            exporting = true
        } catch {
            downloadFailed = true
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let item = pending, item.id == ObjectIdentifier(download) {
            try? FileManager.default.removeItem(at: item.url)
            pending = nil
        }
        downloadFailed = true
    }
}
