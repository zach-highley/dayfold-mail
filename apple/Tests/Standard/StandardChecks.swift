import Foundation

@main
struct StandardChecks {
    static func main() async {
        do {
            try previewChecks()
            try await imapChecks()
            print("TEST IMAP transcripts passed")
            try await smtpChecks()
            print("TEST SMTP transcripts passed")
            let args = Array(CommandLine.arguments.dropFirst())
            if args.first == "untrusted" {
                guard args.count == 2, let port = Int(args[1]) else { throw TestFailure.check }
                try await untrusted(port)
                print("TEST untrusted TLS rejected")
            } else if args.first == "trusted" {
                guard args.count == 4 else { throw TestFailure.check }
                try await trusted(args.dropFirst().compactMap { Int($0) })
                print("TEST IMAPS, SMTPS and STARTTLS passed")
            } else if !args.isEmpty {
                throw TestFailure.check
            }
        } catch {
            // Never print a server response or transport error.
            print("TEST standard transport failed")
            exit(1)
        }
    }

    static func account(port: Int, listener: Int) throws -> StandardMailbox {
        guard (1024...65535).contains(listener) else { throw TestFailure.check }
        return try StandardMailbox(imap: "imap.example.test", smtp: "smtp.example.test", port: port,
                                   address: Fiction.username, username: Fiction.username, password: Fiction.password,
                                   connect: { _, _ in AppleMailTransport(host: "127.0.0.1", port: listener) })
    }

    static func untrusted(_ listener: Int) async throws {
        let imap = try account(port: 465, listener: listener)
        do {
            _ = try await imap.latest(limit: 1)
            throw TestFailure.check
        } catch StandardFailure.unavailable {}
    }

    static func trusted(_ ports: [Int]) async throws {
        guard ports.count == 3 else { throw TestFailure.check }
        let imap = try account(port: 465, listener: ports[0])
        let rows = try await imap.latest(limit: 21)
        try ensure(rows.count == 21 && rows.first?.key == "99:122" && rows.last?.key == "99:102")
        try ensure(rows[0].snippet == "TEST preview" && rows[0].subject == "TEST")
        let bytes = try await imap.message(id: "99:122")
        try ensure(bytes == Data(Fiction.raw.utf8))
        let implicit = try account(port: 465, listener: ports[1])
        try await implicit.verifySending()
        let upgrade = try account(port: 587, listener: ports[2])
        let result = try await upgrade.send(Fiction.message, recipients: Fiction.recipients)
        try ensure(result)
    }
}
