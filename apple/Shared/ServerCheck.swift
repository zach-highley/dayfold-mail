import Foundation

/// Checks compatibility, never identity. Only the user can decide to trust an operator.
enum ServerCheck: Equatable {
    case supported, legacy, unsupported, offline, forbidden, certificate, redirect, unavailable

    var detail: String {
        switch self {
        case .supported:
            return "Dayfold is available."
        case .legacy:
            return "This looks like an older Dayfold server. Some features may be unavailable."
        case .unsupported:
            return "This address didn’t return a compatible Dayfold page. Check the address and server version."
        case .offline:
            return "Can’t reach the server. Check your network, the address and port, and that Dayfold is running."
        case .forbidden:
            return "The server denied access. Check your private network access or ask the server operator."
        case .certificate:
            return "The secure connection failed. Check the address and ask the server operator to verify its certificate."
        case .redirect:
            return "The server tried to redirect the app. Enter the final Dayfold address with no sign-in path."
        case .unavailable:
            return "The service is temporarily unavailable. Try again in a moment."
        }
    }

    static func failure(_ error: Error) -> Self {
        switch (error as? URLError)?.code {
        case .secureConnectionFailed, .serverCertificateHasBadDate, .serverCertificateUntrusted,
             .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid,
             .clientCertificateRejected, .clientCertificateRequired, .appTransportSecurityRequiresSecureConnection:
            return .certificate
        case .userAuthenticationRequired, .userCancelledAuthentication:
            return .forbidden
        case .httpTooManyRedirects, .redirectToNonExistentLocation:
            return .redirect
        default:
            return .offline
        }
    }

    static func classify(_ response: HTTPURLResponse, from origin: ServerOrigin) -> Self {
        guard origin.allowsDocument(response.url) else { return .redirect }
        switch response.statusCode {
        case 200:
            if let version = response.value(forHTTPHeaderField: "X-Dayfold-Protocol") {
                return version == "1" ? .supported : .unsupported
            }
            return .legacy
        case 300...399: return .redirect
        case 401, 403, 407: return .forbidden
        case 408, 429, 500...599: return .unavailable
        default: return .unsupported
        }
    }

    static func needsPage(_ head: HTTPURLResponse, from origin: ServerOrigin) -> Bool {
        guard origin.allowsDocument(head.url),
              head.value(forHTTPHeaderField: "X-Dayfold-Protocol") == nil else { return false }
        // Old servers may answer HEAD with 403 even when GET is available.
        return [200, 403, 404, 405, 501].contains(head.statusCode)
    }

    static func matchesLegacyPage(_ data: Data) -> Bool {
        guard data.count <= 32768, let page = String(data: data, encoding: .utf8) else { return false }
        return ["<title>Dayfold", "id=\"rows\"", "id=\"sync\"", "id=\"settings\"", "src=\"/app.js\""]
            .allSatisfy { page.contains($0) }
    }

    static func verify(_ origin: ServerOrigin) async -> Self {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 6
        config.timeoutIntervalForResource = 9
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        let session = URLSession(configuration: config, delegate: ProbeDelegate(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }

        var request = URLRequest(url: origin.url)
        request.httpShouldHandleCookies = false
        request.httpMethod = "HEAD"
        do {
            let (_, head) = try await session.data(for: request)
            guard let header = head as? HTTPURLResponse else { return .unsupported }
            guard needsPage(header, from: origin) else { return classify(header, from: origin) }

            try Task.checkCancellation()
            request.httpMethod = "GET"
            let (bytes, page) = try await session.bytes(for: request)
            guard let response = page as? HTTPURLResponse else { return .unsupported }
            let status = classify(response, from: origin)
            guard status == .legacy else { return status }
            guard response.mimeType == "text/html", response.expectedContentLength <= 32768 else { return .unsupported }
            var data = Data()
            for try await byte in bytes {
                guard data.count < 32768 else { return .unsupported }
                data.append(byte)
            }
            return matchesLegacyPage(data) ? .legacy : .unsupported
        } catch {
            return failure(error)
        }
    }
}

/// Do not follow any redirect, ask the user for credentials, or override TLS verification.
private final class ProbeDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let trust = challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
        completionHandler(trust ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
    }
}
