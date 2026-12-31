import AuthenticationServices
#if os(macOS)
import AppKit
#else
import UIKit
#endif

@MainActor
private final class GooglePresentation: NSObject, ASWebAuthenticationPresentationContextProviding {
    let window: ASPresentationAnchor

    static func current() -> GooglePresentation? {
        #if os(macOS)
        let window = NSApplication.shared.keyWindow ?? NSApplication.shared.mainWindow
        #else
        let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .first(where: { $0.activationState == .foregroundActive })?.keyWindow
        #endif
        guard let window else { return nil }
        return GooglePresentation(window: window)
    }

    private init(window: ASPresentationAnchor) {
        self.window = window
        super.init()
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { window }
}

@MainActor
final class GoogleAuthorization {
    static var available: Bool { GoogleConfiguration.app != nil }

    private var identity: UUID?
    private var presentation: GooglePresentation?
    private var session: ASWebAuthenticationSession?
    private var continuation: CheckedContinuation<URL, Error>?
    private var exchange: Task<(address: String, credential: Data), Error>?

    func connect(sending: Bool) async throws -> (address: String, credential: Data) {
        try Task.checkCancellation()
        guard let config = GoogleConfiguration.app else { throw GoogleMailError.notConfigured }
        guard identity == nil, let context = GooglePresentation.current() else { throw GoogleMailError.unavailable }
        let oauth = GoogleOAuth(config: config, sending: sending, http: .live)
        let request = try oauth.request()
        let id = UUID()
        identity = id
        defer { if identity == id { clear() } }
        return try await withTaskCancellationHandler {
            let callback: URL = try await withCheckedThrowingContinuation { resume in
                continuation = resume
                let auth = ASWebAuthenticationSession(url: request.url, callbackURLScheme: config.scheme) {
                    [weak self] url, error in
                    let cancelled = (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin
                    let accepted = error == nil ? url : nil
                    Task { @MainActor in
                        self?.finish(id, callback: accepted, cancelled: cancelled)
                    }
                }
                presentation = context
                session = auth
                auth.presentationContextProvider = presentation
                // Use the browser's own Google sign-ins, so adding several
                // accounts doesn't ask for each password again. The request
                // still makes Google show its account chooser every time.
                auth.prefersEphemeralWebBrowserSession = false
                if Task.isCancelled { cancel() }
                else if !auth.start() { finish(id, callback: nil, cancelled: false) }
            }
            guard identity == id, !Task.isCancelled else { throw CancellationError() }
            let grant = Task { try await oauth.connect(request, callback: callback) }
            exchange = grant
            let value = try await grant.value
            guard identity == id, !Task.isCancelled else { throw CancellationError() }
            return value
        } onCancel: {
            Task { @MainActor [weak self] in
                if self?.identity == id { self?.cancel() }
            }
        }
    }

    func cancel() {
        let auth = session, pending = continuation
        exchange?.cancel()
        clear()
        auth?.cancel()
        pending?.resume(throwing: CancellationError())
    }

    private func finish(_ id: UUID, callback: URL?, cancelled: Bool) {
        guard identity == id, let pending = continuation else { return }
        continuation = nil
        session = nil
        presentation = nil
        if cancelled { pending.resume(throwing: CancellationError()) }
        else if let callback { pending.resume(returning: callback) }
        else { pending.resume(throwing: GoogleMailError.unavailable) }
    }

    private func clear() {
        identity = nil
        continuation = nil
        exchange = nil
        session = nil
        presentation = nil
    }
}
