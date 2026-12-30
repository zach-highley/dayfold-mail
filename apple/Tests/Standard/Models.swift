import Foundation

// Compile only with Shared/Standard/*.swift in the standalone TEST executable.
struct MailPreview: Codable, Sendable {
    let key: String
    let time: Int
    let name: String
    let sender: String
    let subject: String
    let snippet: String
    let header: String
    let unread: Bool
    let flagged: Bool
    let important: Bool
}

enum MIMEText {
    static func decodeHeader(_ raw: String) -> String {
        raw == "=?UTF-8?B?VEVTVA==?=" ? "TEST" : raw
    }
}
