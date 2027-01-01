import Foundation

/// Provider bodies, URLs and transport diagnostics never become UI errors.
enum GoogleMailError: Error, Equatable {
    case notConfigured, reconnect, unavailable, invalidMessage, submissionUnknown
    case missing, expiredAccess, forbidden
}

struct GoogleHTTP: Sendable {
    struct Reply: Sendable {
        let status: Int
        let body: Data
    }

    // The only injection point used by the offline test executable.
    let exchange: @Sendable (URLRequest, Int) async throws -> Reply

    private static let session: URLSession = {
        let options = URLSessionConfiguration.ephemeral
        options.httpCookieStorage = nil
        options.httpShouldSetCookies = false
        options.urlCredentialStorage = nil
        options.urlCache = nil
        options.requestCachePolicy = .reloadIgnoringLocalCacheData
        options.timeoutIntervalForRequest = 25
        options.timeoutIntervalForResource = 75
        options.httpMaximumConnectionsPerHost = 4
        return URLSession(configuration: options, delegate: GoogleResponsePolicy(), delegateQueue: nil)
    }()

    static let live = GoogleHTTP { request, limit in
        let (bytes, response) = try await session.bytes(for: request)
        defer { bytes.task.cancel() }
        guard let http = response as? HTTPURLResponse, http.url == request.url,
              http.expectedContentLength <= Int64(limit) else { throw GoogleMailError.unavailable }
        guard http.statusCode == 200 else { return Reply(status: http.statusCode, body: Data()) }
        guard http.mimeType == "application/json" else { throw GoogleMailError.unavailable }
        var data = Data()
        data.reserveCapacity(max(0, Int(http.expectedContentLength)))
        for try await byte in bytes {
            guard data.count < limit else { throw GoogleMailError.unavailable }
            data.append(byte)
        }
        return Reply(status: http.statusCode, body: data)
    }

    static func form(_ parameters: [(String, String)]) throws -> String {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        return try parameters.map { key, value in
            guard let encoded = value.addingPercentEncoding(withAllowedCharacters: allowed) else {
                throw GoogleMailError.unavailable
            }
            return key + "=" + encoded
        }.joined(separator: "&")
    }

    func token<T: Decodable>(_ parameters: [(String, String)]) async throws -> T {
        guard let url = URL(string: "https://oauth2.googleapis.com/token") else { throw GoogleMailError.unavailable }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.httpBody = Data(try Self.form(parameters).utf8)
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        // An authorization code works once. Only a renewal can be repeated.
        let renewal = parameters.contains { $0 == ("grant_type", "refresh_token") }
        return try await receive(request, limit: 32_768, grant: true, again: renewal)
    }

    func gmail<T: Decodable>(_ path: String, bearer: String, query: [(String, String)] = [],
                             body: Data? = nil, limit: Int = 65_536) async throws -> T {
        let suffix = query.isEmpty ? "" : "?" + (try Self.form(query))
        guard let url = URL(string: "https://gmail.googleapis.com/gmail/v1/users/me/" + path + suffix),
              url.host == "gmail.googleapis.com" else { throw GoogleMailError.unavailable }
        var request = URLRequest(url: url)
        request.setValue("Bearer " + bearer, forHTTPHeaderField: "Authorization")
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        return try await receive(request, limit: limit, grant: false, again: body == nil)
    }

    /// Leaving the app or changing networks drops requests in progress. One
    /// repeat of a read keeps that from failing the whole mailbox. A send is
    /// never repeated.
    private func receive<T: Decodable>(_ request: URLRequest, limit: Int, grant: Bool, again: Bool) async throws -> T {
        try Task.checkCancellation()
        var reply: Reply?
        do { reply = try await exchange(request, limit) }
        catch {
            try Task.checkCancellation()
            guard again, error is URLError else { throw GoogleMailError.unavailable }
        }
        if again, reply.map({ $0.status == 429 || (500...599).contains($0.status) }) ?? true {
            try await Task.sleep(for: .seconds(1))
            do { reply = try await exchange(request, limit) }
            catch {
                try Task.checkCancellation()
                throw GoogleMailError.unavailable
            }
        }
        try Task.checkCancellation()
        guard let reply else { throw GoogleMailError.unavailable }
        // Only a read with a previously accepted access token can be renewed.
        if !grant && request.httpMethod == "GET" {
            if reply.status == 401 { throw GoogleMailError.expiredAccess }
            if reply.status == 403 { throw GoogleMailError.forbidden }
        }
        if reply.status == 401 || (grant && reply.status == 400) { throw GoogleMailError.reconnect }
        if reply.status == 404 && !grant { throw GoogleMailError.missing }
        guard reply.status == 200, reply.body.count <= limit,
              let result = try? JSONDecoder().decode(T.self, from: reply.body) else {
            throw GoogleMailError.unavailable
        }
        return result
    }
}

private final class GoogleResponsePolicy: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let trust = challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
        completionHandler(trust ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
    }
}
