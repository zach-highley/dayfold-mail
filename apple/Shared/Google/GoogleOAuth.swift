import Foundation
import CryptoKit

extension Data {
    var googleBase64: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

struct GoogleConfiguration: Sendable {
    let clientID: String
    let scheme: String
    var redirect: String { scheme + ":/oauth2redirect" }

    init?(_ info: [String: Any]?) {
        guard let id = info?["GIDClientID"] as? String, id.utf8.count <= 128,
              id.range(of: #"\A[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com\z"#,
                       options: .regularExpression) != nil,
              let entries = info?["CFBundleURLTypes"] as? [[String: Any]] else { return nil }
        let reversed = id.split(separator: ".").reversed().joined(separator: ".")
        let schemes = entries.flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] }
        guard schemes.filter({ $0 == reversed }).count == 1 else { return nil }
        clientID = id
        scheme = reversed
    }

    static var app: Self? { Self(Bundle.main.infoDictionary) }
}

struct GoogleProfile: Decodable, Sendable {
    let emailAddress: String
    let historyId: String?
}

struct GoogleCredential: Codable, Sendable {
    let clientID: String
    let address: String
    let sending: Bool
    let refreshToken: String
}

struct GoogleAccess: Sendable {
    let bearer: String
    let expires: ContinuousClock.Instant
    let profile: GoogleProfile
}

struct GoogleOAuth: Sendable {
    private struct Token: Decodable {
        let access_token: String
        let refresh_token: String?
        let token_type: String
        let expires_in: Int
        let scope: String
    }

    let config: GoogleConfiguration
    let sending: Bool
    let http: GoogleHTTP
    private var scopes: [String] {
        ["https://www.googleapis.com/auth/gmail.readonly"] +
            (sending ? ["https://www.googleapis.com/auth/gmail.send"] : [])
    }

    struct Request: Sendable {
        let url: URL
        let state: String
        let verifier: String
    }

    func request() throws -> Request {
        func random() -> String {
            SymmetricKey(size: .bits256).withUnsafeBytes { Data($0).googleBase64 }
        }
        let state = random(), verifier = random()
        let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).googleBase64
        let query = try GoogleHTTP.form([
            ("client_id", config.clientID), ("redirect_uri", config.redirect), ("response_type", "code"),
            ("scope", scopes.joined(separator: " ")), ("access_type", "offline"),
            ("include_granted_scopes", "false"), ("prompt", "select_account consent"),
            ("state", state), ("code_challenge", challenge), ("code_challenge_method", "S256")
        ])
        guard let url = URL(string: "https://accounts.google.com/o/oauth2/v2/auth?" + query)
            else { throw GoogleMailError.notConfigured }
        return Request(url: url, state: state, verifier: verifier)
    }

    func connect(_ request: Request, callback: URL) async throws -> (address: String, credential: Data) {
        guard callback.absoluteString.utf8.count <= 16_384,
              callback.absoluteString.hasPrefix(config.redirect + "?"), callback.fragment == nil,
              let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems,
              items.count <= 24, Set(items.map(\.name)).count == items.count else {
            throw GoogleMailError.reconnect
        }
        let values = Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
        guard values["state"] == request.state,
              values["iss"] == nil || values["iss"] == "https://accounts.google.com" else {
            throw GoogleMailError.reconnect
        }
        if values["error"] == "access_denied" { throw CancellationError() }
        guard values["error"] == nil, let code = values["code"], Self.validSecret(code)
            else { throw GoogleMailError.reconnect }
        let token: Token = try await http.token([
            ("client_id", config.clientID), ("code", code), ("redirect_uri", config.redirect),
            ("code_verifier", request.verifier), ("grant_type", "authorization_code")
        ])
        guard let refresh = token.refresh_token, Self.validSecret(refresh) else { throw GoogleMailError.reconnect }
        let access = try await verify(token)
        let address = access.profile.emailAddress.lowercased()
        let credentials = GoogleCredential(clientID: config.clientID, address: address,
                                           sending: sending, refreshToken: refresh)
        return (address, try JSONEncoder().encode(credentials))
    }

    func refresh(_ credential: GoogleCredential) async throws -> GoogleAccess {
        guard credential.clientID == config.clientID, credential.sending == sending,
              Self.validSecret(credential.refreshToken) else { throw GoogleMailError.reconnect }
        let token: Token = try await http.token([
            ("client_id", config.clientID), ("grant_type", "refresh_token"),
            ("refresh_token", credential.refreshToken)
        ])
        // No write access to Keychain here. Do not silently discard a replacement grant.
        guard token.refresh_token == nil || token.refresh_token == credential.refreshToken
            else { throw GoogleMailError.reconnect }
        let access = try await verify(token)
        guard access.profile.emailAddress.lowercased() == credential.address else { throw GoogleMailError.reconnect }
        return access
    }

    static func validSecret(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.count <= 8192 && value.utf8.allSatisfy { (33...126).contains($0) }
    }

    func profile(_ bearer: String) async throws -> GoogleProfile {
        let value: GoogleProfile = try await http.gmail("profile", bearer: bearer,
                                                       query: [("fields", "emailAddress,historyId")])
        guard GoogleMessage.validAddress(value.emailAddress) else { throw GoogleMailError.reconnect }
        return value
    }

    private func verify(_ token: Token) async throws -> GoogleAccess {
        guard token.token_type.lowercased() == "bearer", Self.validSecret(token.access_token),
              (61...86_400).contains(token.expires_in),
              token.scope.split(separator: " ").map(String.init).sorted() == scopes.sorted()
            else { throw GoogleMailError.reconnect }
        let expires = ContinuousClock().now.advanced(by: .seconds(token.expires_in - 60))
        let identity: GoogleProfile
        do { identity = try await profile(token.access_token) }
        catch GoogleMailError.expiredAccess { throw GoogleMailError.reconnect }
        return GoogleAccess(bearer: token.access_token, expires: expires, profile: identity)
    }
}
