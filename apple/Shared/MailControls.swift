import Foundation
@preconcurrency import WebKit

/// No send, delete, navigation or arbitrary element IDs are available to commands.
enum MailControl: String, CaseIterable {
    case today, commands, compose, settings, sync, reply, replyAll, forward
}

/// WebKit reports button availability only. Recheck it at the moment of the action,
/// including after a change in message, device orientation or editor state.
@MainActor
final class MailControls: NSObject, WKScriptMessageHandler {
    private let origin: ServerOrigin
    private weak var view: WKWebView?
    var changed: ((Set<MailControl>?) -> Void)?

    init(origin: ServerOrigin) {
        self.origin = origin
    }

    func install(on webView: WKWebView) {
        view = webView
        let controller = webView.configuration.userContentController
        controller.add(self, contentWorld: .defaultClient, name: "dayfoldControls")
        controller.addUserScript(WKUserScript(source: Self.observer, injectionTime: .atDocumentEnd,
                                              forMainFrameOnly: true, in: .defaultClient))
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let frame = message.frameInfo, source = frame.securityOrigin
        guard let view, view === message.webView,
              origin.allowsMainFrame(frame.isMainFrame, request: frame.request.url, page: view.url,
                                     scheme: source.protocol, host: source.host, port: source.port),
              let body = message.body as? [String], body.count <= MailControl.allCases.count else { return }
        if body == ["noMailbox"] { changed?(nil); return }
        let buttons = Set(body.compactMap(MailControl.init(rawValue:)))
        if buttons.count == body.count { changed?(buttons) }
    }

    func activate(_ control: MailControl) {
        guard let view, !view.isLoading, origin.allowsDocument(view.url) else { return }
        view.callAsyncJavaScript(Self.action, arguments: ["expected": origin.authority, "control": control.rawValue],
                                 in: nil, in: .defaultClient, completionHandler: nil)
    }

    private static let availability = """
    const available = () => {
      if (!document.querySelector('main #rows') || !document.querySelector('main button#sync') ||
          !document.querySelector('main button#settings')) return ['noMailbox'];
      if (document.hidden || document.querySelector('dialog[open]')) return [];
      const reading = !matchMedia('(max-width:740px)').matches || document.body.classList.contains('reading');
      return ['today','commands','compose','settings','sync','reply','replyAll','forward'].filter(id => {
        const button = document.getElementById(id);
        if (!(button instanceof HTMLButtonElement) || button.form || button.matches(':disabled')) return false;
        return !['reply','replyAll','forward'].includes(id) || (reading && button.closest('#tools'));
      });
    };
    """

    static let observer = """
    (() => {
      \(availability)
      let last;
      const update = () => {
        const ids = available();
        if (last === ids.join(',')) return;
        last = ids.join(',');
        window.webkit.messageHandlers.dayfoldControls.postMessage(ids);
      };
      const watch = new MutationObserver(update);
      watch.observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:['open','disabled']});
      new MutationObserver(update).observe(document.body, {attributes:true, attributeFilter:['class']});
      document.addEventListener('visibilitychange', update);
      matchMedia('(max-width:740px)').addEventListener('change', update);
      update();
    })();
    """

    static let action = """
    \(availability)
    const local = expected === 'dayfold-inbox://device' &&
      location.protocol === 'dayfold-inbox:' && location.host === 'device';
    if ((!local && location.origin !== expected) || location.pathname !== '/' || location.search ||
        !available().includes(control)) return;
    document.body.classList.remove('drawer');
    document.getElementById(control).click();
    """
}
