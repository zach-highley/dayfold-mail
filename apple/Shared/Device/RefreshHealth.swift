import Foundation

/// Persist only opaque account IDs, timing and failure counts. No passwords,
/// tokens, addresses or provider responses are stored in this record.
struct RefreshHealth: Codable, Sendable {
    enum Result: Sendable {
        case success([MailPreview]), partial([MailPreview]), reconnect, later

        static func checked(_ read: InboxRead) -> Self {
            read.incomplete ? .partial(read.rows) : .success(read.rows)
        }

        static func classify(_ error: Error) -> Self {
            switch error {
            case StandardFailure.authentication, GoogleMailError.reconnect: return .reconnect
            default: return .later
            }
        }
    }
    private struct Failure: Codable, Sendable {
        let count: Int
        let after: Int?
        var partial: Bool? = nil
    }
    private var failures = [String:Failure]()
    var failed: Set<String> { Set(failures.keys) }
    var partial: Set<String> { Set(failures.compactMap { $0.value.partial == true ? $0.key : nil }) }
    var retryable: Set<String> { failed.subtracting(reconnect) }
    var reconnect: Set<String> { Set(failures.compactMap { $0.value.after == nil ? $0.key : nil }) }

    /// A check that failed without a refusal, such as one cut off when the
    /// app left the screen. Opening the app again retries it immediately.
    var interrupted: Bool { failures.values.contains { $0.after != nil } }

    func allows(_ id:String, time:Int, manual:Bool) -> Bool {
        guard let failure = failures[id] else { return true }
        guard let retry = failure.after else { return false }
        // Manual Get Mail may retry a network interruption. A provider
        // rejection needs an explicit reconnect with fresh credentials.
        return manual || time >= retry || retry - time > 3600
    }

    mutating func record(_ outcome: Result, id:String, time:Int) {
        switch outcome {
        case .success: clear(id)
        case .reconnect: failures[id] = Failure(count:1,after:nil)
        case .later, .partial:
            let count = min(6, max(0, failures[id]?.count ?? 0) + 1)
            let delay = min(3600,120 << (count - 1))
            let partial: Bool
            if case .partial = outcome { partial = true } else { partial = false }
            failures[id] = Failure(count:count,after:time + delay,partial:partial)
        }
    }

    mutating func clear(_ id:String) { failures.removeValue(forKey:id) }
    mutating func retain(_ ids:Set<String>) { failures = failures.filter { ids.contains($0.key) } }
}
