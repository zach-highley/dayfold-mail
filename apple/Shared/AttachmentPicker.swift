#if os(macOS)
import AppKit
import UniformTypeIdentifiers
@preconcurrency import WebKit

/// WebKit cancels HTML file inputs on macOS unless the app handles this request.
/// The open panel is the only source of file URLs. WebKit reads the selection.
@MainActor
final class AttachmentPicker: NSObject, WKUIDelegate {
    private let origin: ServerOrigin
    private var current: NSOpenPanel?

    init(origin: ServerOrigin) {
        self.origin = origin
    }

    func cancel() {
        let panel = current
        current = nil
        panel?.cancel(nil)
    }

    private func trusted(_ webView: WKWebView, _ frame: WKFrameInfo) -> Bool {
        let source = frame.securityOrigin
        return frame.webView === webView && !webView.isLoading
            && origin.allowsMainFrame(frame.isMainFrame, request: frame.request.url, page: webView.url,
                                      scheme: source.protocol, host: source.host, port: source.port)
    }

    func makePanel(multiple: Bool) -> NSOpenPanel {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.data]
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.canCreateDirectories = false
        panel.treatsFilePackagesAsDirectories = false
        panel.allowsMultipleSelection = multiple
        panel.prompt = "Attach"
        panel.message = origin.isDevice ? "Selected files are saved with your draft on this Mac."
            : "Selected files are saved with your draft on \(origin.authority)."
        return panel
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard current == nil, !parameters.allowsDirectories, trusted(webView, frame),
              let window = webView.window, window.isVisible, window.attachedSheet == nil else {
            return completionHandler(nil)
        }
        let panel = makePanel(multiple: parameters.allowsMultipleSelection)
        current = panel
        panel.beginSheetModal(for: window) { [weak self, weak webView, weak window, weak panel] result in
            guard let self, let panel, self.current === panel else { return completionHandler(nil) }
            self.current = nil
            guard result == .OK, let webView, let window, webView.window === window,
                  window.isVisible, self.trusted(webView, frame),
                  !panel.urls.isEmpty, panel.urls.allSatisfy({ $0.isFileURL && !$0.hasDirectoryPath }) else {
                return completionHandler(nil)
            }
            completionHandler(panel.urls)
        }
    }
}
#endif
