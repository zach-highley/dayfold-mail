import Foundation
@preconcurrency import WebKit

/// The page can declare picture slots. Only a real click in the isolated
/// main-frame listener can start an anonymous load of this message's URL list.
@MainActor
final class PictureBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let origin: ServerOrigin
    private weak var webView: WKWebView?
    private var batch: PictureLoader?

    init(origin: ServerOrigin) {
        self.origin = origin
    }

    func install(on webView: WKWebView) {
        self.webView = webView
        let controller = webView.configuration.userContentController
        controller.addScriptMessageHandler(self, contentWorld: .defaultClient, name: "dayfoldPictures")
        controller.addUserScript(WKUserScript(source: Self.script, injectionTime: .atDocumentStart,
                                               forMainFrameOnly: true, in: .defaultClient))
        let signal = "Object.defineProperty(globalThis, 'dayfoldPictures', {value:true});"
        controller.addUserScript(WKUserScript(source: signal, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    func cancel() {
        batch?.stop()
        batch = nil
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler reply: @escaping (Any?, String?) -> Void) {
        let frame = message.frameInfo, source = frame.securityOrigin
        guard let webView, webView === message.webView, webView.window != nil, !webView.isLoading,
              origin.allowsMainFrame(frame.isMainFrame, request: frame.request.url, page: webView.url,
                                     scheme: source.protocol, host: source.host, port: source.port),
              let urls = message.body as? [String], urls.count <= 8, urls.allSatisfy({ $0.utf8.count <= 8192 }) else {
            return reply([], nil)
        }
        cancel()
        guard !urls.isEmpty else { return reply([], nil) }
        let pending = PictureLoader(addresses: urls, origin: origin)
        batch = pending
        pending.run { [weak self, weak pending] values in
            if self?.batch === pending { self?.batch = nil }
            reply(values, nil)
        }
    }

    static let script = """
    (() => {
      const send = urls => window.webkit.messageHandlers.dayfoldPictures.postMessage(urls);
      let active;
      window.addEventListener('click', event => {
        if (!event.isTrusted || event.defaultPrevented || event.button !== 0 || document.hidden) return;
        const button = event.target.closest?.('button#loadPictures');
        if (!button || button.disabled || button.innerText.trim() !== 'Load Pictures' ||
            !button.getClientRects().length) return;
        const story = button.closest('.mail-story');
        if (!story?.closest('.preview')) return;

        const slots = Array.from(story.querySelectorAll('.picture-slot[data-picture]')).slice(0,80)
          .map(slot => ({slot, address:slot.dataset.picture}));
        const ticket = {};
        active = ticket;
        setTimeout(async () => {
          if (active !== ticket || !story.isConnected || document.hidden) return;
          const targets = slots.filter(item => {
            const {slot, address} = item;
            item.img = slot.querySelector(':scope > img.mail-picture:not([src]):not([srcset])');
            return item.img && slot.dataset.picture === address && story.contains(slot) && !slot.hidden;
          });
          const urls = Array.from(new Set(targets.map(item => item.address)
            .filter(url => url && url.length <= 8192))).slice(0,8);
          const watch = new MutationObserver(() => {
            if (active === ticket && !story.isConnected) {
              active = null;
              send([]).catch(() => {});
            }
          });
          watch.observe(document.body,{subtree:true,childList:true});
          let images = [];
          try {
            const values = await send(urls);
            images = values.map(value => value ?
              new Blob([Uint8Array.from(atob(value), c => c.charCodeAt(0))], {type:'image/png'}) : null);
          } catch {} finally { watch.disconnect(); }
          if (active !== ticket || !story.isConnected) return;
          active = null;
          for (const {slot, address, img} of targets) {
            if (!story.contains(slot) || slot.dataset.picture !== address || !slot.contains(img)) continue;
            const fallback = () => {
              if (slot.contains(img)) {
                slot.classList.remove('loaded');
                slot.textContent = img.alt || 'Picture unavailable';
              }
            };
            const blob = images[urls.indexOf(address)];
            if (!blob) { fallback(); continue; }
            const url = URL.createObjectURL(blob);
            const release = () => URL.revokeObjectURL(url);
            img.addEventListener('load', release, {once:true});
            img.addEventListener('error', () => { release(); fallback(); }, {once:true});
            slot.classList.add('loaded');
            img.src = url;
            setTimeout(release, 30000);
          }
        }, 0);
      }, true);
    })();
    """
}
