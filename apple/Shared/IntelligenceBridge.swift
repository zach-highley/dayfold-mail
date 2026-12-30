import Foundation
@preconcurrency import WebKit

/// A trusted main frame can ask about this device, but only a native confirmation
/// can enable its model. Authorization is local and bound to one server origin.
@MainActor
final class IntelligenceBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let origin: ServerOrigin
    private let defaults: UserDefaults
    private var pending: ((Any?, String?) -> Void)?
    private var work: Task<Void, Never>?
    private var active: DeviceIntelligence.Operation?
    private var generation = UUID()
    var ask: (() -> Void)?
    var openServer: (() -> Void)?
    private let appearanceKey = "DayfoldAppearance"
    private let themes = ["auto", "harbor", "nightshift", "paper"]
    static let key = "DayfoldIntelligenceOrigin"

    init(origin: ServerOrigin, defaults: UserDefaults = .standard) {
        self.origin = origin
        self.defaults = defaults
    }

    private var enabled: Bool { defaults.string(forKey: Self.key) == origin.authority }

    private func status() -> [String: Any] {
        let reason = DeviceIntelligence.unavailableReason
        return ["available": reason == nil, "enabled": enabled, "reason": reason ?? ""]
    }

    func resolve(_ allowed: Bool) {
        guard let reply = pending else { return }
        pending = nil
        if allowed && DeviceIntelligence.unavailableReason == nil {
            defaults.set(origin.authority, forKey: Self.key)
        }
        reply(status(), nil)
    }

    func cancel() {
        generation = UUID()
        work?.cancel()
        work = nil
        active = nil
        resolve(false)
    }

    private func trusted(_ message: WKScriptMessage) -> Bool {
        let frame = message.frameInfo, source = frame.securityOrigin, expected = origin.url
        let port = expected.scheme == "https" ? 443 : 80
        return frame.isMainFrame && origin.allows(frame.request.url) && origin.allows(message.webView?.url)
            && source.protocol == expected.scheme && source.host == expected.host
            && (source.port == 0 ? port : source.port) == (expected.port ?? port)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler reply: @escaping (Any?, String?) -> Void) {
        guard trusted(message), let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return reply(nil, "Unavailable") }
        switch action {
        case "appearance":
            if let value = body["value"] {
                guard let name = value as? String, themes.contains(name) else { return reply(nil, "Invalid theme") }
                defaults.set(name, forKey: appearanceKey)
            }
            let current = defaults.string(forKey: appearanceKey) ?? "auto"
            reply(["value": themes.contains(current) ? current : "auto"], nil)
        case "serverSettings":
            openServer?()
            reply([:], nil)
        case "status":
            reply(status(), nil)
        case "disable":
            cancel()
            if enabled { defaults.removeObject(forKey: Self.key) }
            reply(status(), nil)
        case "enable":
            guard !enabled, DeviceIntelligence.unavailableReason == nil else { return reply(status(), nil) }
            guard pending == nil, let ask else { return reply(nil, "Unavailable") }
            pending = reply
            ask()
        default:
            guard enabled, let operation = DeviceIntelligence.Operation(rawValue: action),
                  let rows = body["rows"] as? [[String: String]] else { return reply(nil, "Unavailable") }
            // A user-requested draft or brief takes precedence over passive sorting.
            if active != nil {
                guard active == .classify, operation != .classify else { return reply(nil, "Busy") }
                cancel()
            }
            let stamp = UUID()
            generation = stamp
            active = operation
            work = Task { [weak self] in
                defer {
                    if self?.generation == stamp { self?.active = nil; self?.work = nil }
                }
                do {
                    let result = try await DeviceIntelligence.answer(operation, rows: rows)
                    guard let self, self.enabled, self.generation == stamp, !Task.isCancelled,
                          self.trusted(message) else { return reply(nil, "Unavailable") }
                    reply(result, nil)
                } catch { reply(nil, "Unavailable") }
            }
        }
    }
}
