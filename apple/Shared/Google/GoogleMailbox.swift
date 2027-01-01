import Foundation

/// A verified Inbox enumeration may still have individual unavailable previews.
/// The account remains read-only and protected until a complete check.
struct InboxRead: Sendable {
    let rows: [MailPreview]
    let incomplete: Bool
}

/// One verified mailbox per actor. The only write endpoint is messages.send.
actor GoogleMailbox {
    private struct Page: Decodable {
        struct Entry: Decodable { let id: String }
        let messages: [Entry]?
        let nextPageToken: String?
    }

    private struct Receipt: Decodable {
        let id: String
        let threadId: String?
    }

    private struct ThreadInfo: Decodable {
        struct Entry: Decodable {
            let id: String
            let labelIds: [String]
        }
        let id: String
        let messages: [Entry]
    }

    private let oauth: GoogleOAuth
    private let grant: GoogleCredential
    private var access: GoogleAccess?
    private var pending: Task<GoogleAccess, Error>?
    private var cache: (history: String, limit: Int, rows: [MailPreview], expires: ContinuousClock.Instant)?

    init(address: String, credential: Data, sending: Bool,
         configuration: GoogleConfiguration? = .app, http: GoogleHTTP = .live) throws {
        guard let configuration else { throw GoogleMailError.notConfigured }
        guard credential.count <= 16_384, GoogleMessage.validAddress(address),
              let saved = try? JSONDecoder().decode(GoogleCredential.self, from: credential),
              saved.address == address.lowercased(), saved.sending == sending,
              saved.clientID == configuration.clientID, GoogleOAuth.validSecret(saved.refreshToken)
            else { throw GoogleMailError.reconnect }
        grant = saved
        oauth = GoogleOAuth(config: configuration, sending: sending, http: http)
    }

    private func authorization() async throws -> GoogleAccess {
        try Task.checkCancellation()
        if let access, access.expires > ContinuousClock().now { return access }
        if let pending { return try await pending.value }
        let renewal = Task { [oauth, grant] in try await oauth.refresh(grant) }
        pending = renewal
        defer { pending = nil }
        let verified = try await renewal.value
        access = verified
        try Task.checkCancellation()
        return verified
    }

    /// Renew an existing session once if a cached access token expires early.
    /// A refused renewal, identity mismatch or failed fresh credential never loops.
    private func read<Value: Sendable>(_ operation: (String) async throws -> Value) async throws -> Value {
        let previous = access
        let token = try await authorization()
        do { return try await operation(token.bearer) }
        catch GoogleMailError.expiredAccess {
            try Task.checkCancellation()
            invalidate(token)
            guard previous?.expires == token.expires else { throw GoogleMailError.reconnect }
            let fresh = try await authorization()
            do { return try await operation(fresh.bearer) }
            catch GoogleMailError.expiredAccess {
                invalidate(fresh)
                throw GoogleMailError.reconnect
            }
        }
    }

    private func invalidate(_ rejected: GoogleAccess) {
        if access?.expires == rejected.expires { access = nil; cache = nil }
    }

    private func ids(limit: Int, token: String) async throws -> [String] {
        var keys = [String](), seen = Set<String>(), pages = Set<String>()
        var cursor: String?
        repeat {
            let remaining = limit - keys.count
            var query = [("labelIds", "INBOX"), ("maxResults", String(remaining)),
                         ("fields", "messages(id),nextPageToken")]
            if let cursor { query.append(("pageToken", cursor)) }
            let page: Page = try await oauth.http.gmail("messages", bearer: token, query: query)
            let entries = page.messages ?? []
            guard entries.count <= remaining else { throw GoogleMailError.unavailable }
            for item in entries {
                guard GoogleMessage.validID(item.id), seen.insert(item.id).inserted else {
                    throw GoogleMailError.unavailable
                }
                keys.append(item.id)
            }
            if keys.count == limit || page.nextPageToken == nil { break }
            guard let next = page.nextPageToken, (1...2048).contains(next.utf8.count),
                  pages.insert(next).inserted, pages.count <= 8 else { throw GoogleMailError.unavailable }
            cursor = next
        } while true
        return keys
    }

    private static func metadata(_ id: String, _ token: String, _ http: GoogleHTTP,
                                 listing: Bool = false) async throws -> GoogleMessage {
        guard GoogleMessage.validID(id) else { throw GoogleMailError.invalidMessage }
        var headers = ["From", "Subject", "Message-ID"]
        if listing { headers += ["Date", "List-ID", "List-Unsubscribe", "Reply-To", "In-Reply-To", "References"] }
        let detail: GoogleMessage = try await http.gmail("messages/" + id, bearer: token, query: [
            ("format", "metadata"), ("fields", "id,threadId,labelIds,internalDate,snippet,payload/headers")
        ] + headers.map { ("metadataHeaders", $0) })
        guard detail.id == id else { throw GoogleMailError.invalidMessage }
        guard try detail.inInbox(expected: id) else { throw GoogleMailError.missing }
        return detail
    }

    // Optional thread evidence can be unavailable. Authentication failures are
    // always surfaced, even when the optional call was the first to see them.
    private static func optional<Value>(_ operation: () async throws -> Value) async throws -> Value? {
        do { return try await operation() }
        catch GoogleMailError.missing { return nil }
        catch GoogleMailError.unavailable { return nil }
    }

    private enum Detail: Sendable { case row(MailPreview), moved, unavailable }

    private static func preview(_ key: String, _ token: String, _ http: GoogleHTTP, now: Int) async throws -> Detail {
        do {
            let detail = try await metadata(key, token, http, listing:true)
            var row = try detail.preview()
            // Even a first message may have replies outside the Inbox page.
            // A failed optional lookup never prevents reading the message.
            if detail.saleCandidate(row, now:now),
               let thread: ThreadInfo = try await optional({ try await http.gmail("threads/" + key, bearer:token,
                    query:[("format","minimal"), ("fields","id,messages(id,labelIds)")]) }),
               thread.id == key, thread.messages.count == 1, let first = thread.messages.first,
               first.id == key, GoogleMessage.saleLabels(first.labelIds) {
                row.promotion = true
            }
            try Task.checkCancellation()
            return .row(row)
        } catch GoogleMailError.missing {
            return .moved
        } catch GoogleMailError.unavailable {
            try Task.checkCancellation()
            return .unavailable
        }
    }

    func latest(limit: Int) async throws -> InboxRead {
        guard (1...200).contains(limit) else { throw GoogleMailError.invalidMessage }
        return try await read { try await enumerate(limit:limit,token:$0) }
    }

    private func enumerate(limit: Int, token: String) async throws -> InboxRead {
        let http = oauth.http
        let profile = try await oauth.profile(token)
        guard profile.emailAddress.lowercased() == grant.address else {
            access = nil
            cache = nil
            throw GoogleMailError.reconnect
        }
        if let cache, cache.history == profile.historyId, cache.limit == limit,
           cache.expires > ContinuousClock().now { return InboxRead(rows:cache.rows,incomplete:false) }
        let keys = try await ids(limit: limit, token: token)
        let now = Int(Date().timeIntervalSince1970)
        var misses = 0
        var result = try await withThrowingTaskGroup(of: Detail.self) { group -> [MailPreview] in
            var rows = [MailPreview](), remaining = keys.makeIterator()
            for _ in 0..<min(4, keys.count) {
                if let key = remaining.next() { group.addTask { try await Self.preview(key, token, http, now:now) } }
            }
            while let detail = try await group.next() {
                try Task.checkCancellation()
                switch detail {
                case let .row(row): rows.append(row)
                case .moved: break
                case .unavailable: misses += 1
                }
                // Bound work when a provider is throttling the whole account.
                if misses < 4, let key = remaining.next() { group.addTask { try await Self.preview(key, token, http, now:now) } }
            }
            return rows.sorted { $0.time == $1.time ? $0.key > $1.key : $0.time > $1.time }
        }
        try Task.checkCancellation()
        if misses > 0 {
            cache = nil
            guard !result.isEmpty else { throw GoogleMailError.unavailable }
            for i in result.indices { result[i].promotion = nil }
            return InboxRead(rows:result,incomplete:true)
        }
        var stable = result.count == keys.count && (UInt64(profile.historyId ?? "") ?? 0) > 0
        if result.contains(where: { $0.promotion == true }) {
            let latest = try await Self.optional { try await oauth.profile(token) }
            try Task.checkCancellation()
            if let latest, latest.emailAddress.lowercased() != grant.address {
                access = nil
                cache = nil
                throw GoogleMailError.reconnect
            }
            stable = stable && latest?.historyId == profile.historyId
            if !stable {
                for i in result.indices { result[i].promotion = nil }
            }
        }
        if stable, let history = profile.historyId {
            // Reconsider mail crossing the age threshold even in a quiet Inbox.
            cache = (history, limit, result, ContinuousClock().now.advanced(by:.seconds(21600)))
        } else {
            cache = nil
        }
        return InboxRead(rows:result,incomplete:false)
    }

    func message(id: String) async throws -> Data {
        guard GoogleMessage.validID(id) else { throw GoogleMailError.invalidMessage }
        return try await read { try await raw(id:id,token:$0) }
    }

    private func raw(id: String, token: String) async throws -> Data {
        let message: GoogleMessage = try await oauth.http.gmail(
            "messages/" + id, bearer: token, query: [("format", "raw"), ("fields", "id,labelIds,raw")],
            limit: ((GoogleMessage.rawLimit + 2) / 3) * 4 + 65_536)
        guard try message.inInbox(expected: id) else { throw GoogleMailError.missing }
        return try message.bytes()
    }

    func send(_ message: Data, replyTo: String? = nil) async throws -> Bool {
        guard grant.sending else { throw GoogleMailError.reconnect }
        let token = try await authorization().bearer
        var parent: GoogleMessage?
        if let replyTo { parent = try await Self.metadata(replyTo, token, oauth.http) }
        let submission = try GoogleSubmission(message, address: grant.address, parent: parent)
        let bytes = try JSONEncoder().encode(submission)
        try Task.checkCancellation()
        // Never automatically retry a POST, including when its response is lost.
        let receipt: Receipt
        do {
            receipt = try await oauth.http.gmail("messages/send", bearer: token,
                                                 query: [("fields", "id,threadId")], body: bytes)
        } catch GoogleMailError.reconnect {
            access = nil
            throw GoogleMailError.reconnect
        } catch {
            throw GoogleMailError.submissionUnknown
        }
        guard GoogleMessage.validID(receipt.id), submission.threadId == nil || receipt.threadId == submission.threadId
            else { throw GoogleMailError.submissionUnknown }
        cache = nil
        return true
    }
}
