import Foundation

// A single stream consumes this immutable TEST dialogue in order. Cancellation
// is idempotent and does not alter script progress. No socket is created.
final class Transcript: StandardTransport, @unchecked Sendable {
    enum Step {
        case tls
        case receive(String)
        case expect(String)
    }

    private var steps: [Step]
    private var bytes = Data()
    private var mismatch = false
    var complete: Bool { !mismatch && bytes.isEmpty && steps.isEmpty }

    init(_ steps: [Step]) { self.steps = steps }

    func startTLS() {
        guard bytes.isEmpty, case .tls = steps.first else { mismatch = true; return }
        steps.removeFirst()
    }

    func write(_ data: Data, timeout: TimeInterval) async throws {
        guard bytes.isEmpty, case .expect(let expected) = steps.first, data == Data(expected.utf8) else {
            mismatch = true
            throw StandardFailure.malformed
        }
        steps.removeFirst()
    }

    func read(timeout: TimeInterval) async throws -> Data {
        if bytes.isEmpty {
            guard case .receive(let value) = steps.first else {
                mismatch = true
                throw StandardFailure.malformed
            }
            bytes = Data(value.utf8)
            steps.removeFirst()
        }
        let chunk = Data(bytes.prefix(3))
        bytes.removeFirst(chunk.count)
        return chunk
    }

    func cancel() {}
}

enum TestFailure: Error { case check }

func ensure(_ ok: Bool) throws {
    if !ok { throw TestFailure.check }
}

func rejects(_ work: () async throws -> Void) async throws {
    do { try await work() } catch is StandardFailure { return }
    throw TestFailure.check
}

enum Fiction {
    static let username = "test@example.test"
    static let password = "TEST-only"
    static let recipients = ["one@example.test", "two@example.test"]
    static let headers = "From: test@example.test\r\nTo: one@example.test\r\nSubject: TEST\r\n"
    static let message = Data((headers + "\r\n.Test\r\n.").utf8)
    static let submitted = headers + "\r\n..Test\r\n..\r\n.\r\n"
    static let raw = "From: sender@example.test\r\n\r\nA3 OK fake end\r\n{777}\r\n)\r\nTEST ✓"
    static let fields = "FROM SUBJECT MESSAGE-ID CONTENT-TYPE CONTENT-TRANSFER-ENCODING CONTENT-DISPOSITION"
    static let auth = Data(("\0" + username + "\0" + password).utf8).base64EncodedString()
    static let ehlo = "EHLO [127.0.0.1]\r\n"

    static func account(_ script: Transcript, port: Int = 465) throws -> StandardMailbox {
        try StandardMailbox(imap: "imap.example.test", smtp: "smtp.example.test", port: port,
                            address: username, username: username, password: password,
                            connect: { _, _ in script })
    }
}

func imapChecks() async throws {
    let open: [Transcript.Step] = [
        .tls, .receive("* OK TEST\r\n"),
        .expect("A1 LOGIN \"test@example.test\" \"TEST-only\"\r\n"), .receive("A1 OK logged in\r\n"),
        .expect("A2 EXAMINE INBOX\r\n"),
        .receive("* 2 EXISTS\r\n* OK [UIDVALIDITY 99] stable\r\nA2 OK [READ-ONLY] done\r\n")
    ]
    let refused = Transcript(Array(open.dropLast()) + [
        .receive("* 2 EXISTS\r\n* OK [UIDVALIDITY 99] stable\r\nA2 OK [READ-WRITE] done\r\n")
    ])
    try await rejects { _ = try await Fiction.account(refused).latest(limit: 1) }
    try ensure(refused.complete)
    // No retries. The first three transcript steps include exactly one LOGIN.
    for reply in ["A1 NO [AUTHENTICATIONFAILED] rejected", "A1 no [authenticationfailed]"] {
        let denied = Transcript(Array(open.prefix(3)) + [.receive(reply + "\r\n")])
        do {
            _ = try await Fiction.account(denied).latest(limit: 1)
            throw TestFailure.check
        } catch StandardFailure.authentication {}
        try ensure(denied.complete)
    }
    for reply in ["A1 NO invalid password", "A1 NO [UNAVAILABLE] temporarily offline",
                  "A1 NO [AUTHORIZATIONFAILED] denied", "A1 NO [PRIVACYREQUIRED] denied",
                  "A1 NO [AUTHENTICATIONFAILED]extra", "A1 NO later [AUTHENTICATIONFAILED]",
                  "A1 BAD [AUTHENTICATIONFAILED] syntax", "* NO [AUTHENTICATIONFAILED] notice",
                  "A2 NO [AUTHENTICATIONFAILED] wrong tag"] {
        let failed = Transcript(Array(open.prefix(3)) + [.receive(reply + "\r\n")])
        do {
            _ = try await Fiction.account(failed).latest(limit: 1)
            throw TestFailure.check
        } catch StandardFailure.refused {}
        try ensure(failed.complete)
    }
    let examine = Transcript(Array(open.dropLast()) + [.receive("A2 NO [AUTHENTICATIONFAILED] denied\r\n")])
    do {
        _ = try await Fiction.account(examine).message(id: "99:55")
        throw TestFailure.check
    } catch StandardFailure.refused {}
    try ensure(examine.complete)
    let alternate = Transcript([
        .tls, .receive("* OK TEST\r\n"),
        .expect("A1 LOGIN \"test\" \"TEST-only\"\r\n"), .receive("A1 OK logged in\r\n"),
        .expect("A2 EXAMINE INBOX\r\n"),
        .receive("* 0 EXISTS\r\n* OK [UIDVALIDITY 99] stable\r\nA2 OK [READ-ONLY] done\r\n"),
        .tls, .receive("220 TEST\r\n"), .expect(Fiction.ehlo),
        .receive("250-TEST\r\n250 AUTH PLAIN\r\n"), .expect("AUTH PLAIN " + Fiction.auth + "\r\n"),
        .receive("235 OK\r\n"), .expect("QUIT\r\n"), .receive("221 Bye\r\n")
    ])
    let mailbox = try StandardMailbox(imap: "imap.example.test", smtp: "smtp.example.test", port: 465,
                                      address: Fiction.username, username: "test", password: Fiction.password,
                                      connect: { _, _ in alternate })
    let emptyInbox = try await mailbox.latest(limit: 1)
    try await mailbox.verifySending()
    try ensure(emptyInbox.isEmpty && alternate.complete)
    let fetch = "FETCH 2:2 (UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (\(Fiction.fields))] BODY.PEEK[TEXT]<0.2048>)"
    let header = "From: TEST Writer <writer@example.test>\r\nSubject: =?UTF-8?B?VEVTVA==?=\r\nMessage-ID: <test@example.test>\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n"
    let text = "TEST=20mail"
    let info = "* 2 FETCH (INTERNALDATE \" 1-Feb-2026 01:02:03 +0000\" FLAGS (\\Flagged $Important) " +
        "BODY[HEADER.FIELDS (\(Fiction.fields))] {\(header.utf8.count)}\r\n" + header +
        " BODY[TEXT]<0> {\(text.utf8.count)}\r\n" + text + " UID 55)\r\nA3 OK complete\r\n"
    let inbox = Transcript(open + [.expect("A3 \(fetch)\r\n"), .receive(info)])
    let rows = try await Fiction.account(inbox).latest(limit: 1)
    try ensure(inbox.complete && rows.count == 1)
    let row = rows[0]
    try ensure(row.key == "99:55" && row.sender == "writer@example.test" && row.name == "TEST Writer")
    try ensure(row.header == "test@example.test" && row.subject == "TEST" && row.snippet == "TEST mail")
    try ensure(row.flagged && row.important && row.unread && row.time == 1769907723)
    let read = Transcript.Step.expect("A3 UID FETCH 55 (UID BODY.PEEK[])\r\n")
    let literal = "{\(Fiction.raw.utf8.count)}\r\n" + Fiction.raw
    let raw = Transcript(open + [read, .receive("* 2 FETCH (BODY[] \(literal) UID 55)\r\nA3 OK done\r\n")])
    let bytes = try await Fiction.account(raw).message(id: "99:55")
    try ensure(raw.complete && bytes == Data(Fiction.raw.utf8))
    let stale = Transcript(open)
    try await rejects { _ = try await Fiction.account(stale).message(id: "88:55") }
    try ensure(stale.complete)
    let missing = Transcript(open + [.expect("A3 \(fetch)\r\n"), .receive("A3 OK done\r\n")])
    try await rejects { _ = try await Fiction.account(missing).latest(limit: 1) }
    try ensure(missing.complete)
    for bad in ["* 2 FETCH (UID 54 BODY[] \(literal))\r\n",
                "* 2 FETCH (UID 55 BODY[] {26214401}\r\n",
                "* 2 FETCH (UID 55 UID 56 BODY[] {0}\r\n",
                "* 2 EXPUNGE\r\n"] {
        let script = Transcript(open + [read, .receive(bad)])
        try await rejects { _ = try await Fiction.account(script).message(id: "99:55") }
    }
    let empty = Transcript([])
    for key in ["0:1", "1:0", "1:02", "1:*", "1:1\r\nTEST", "4294967296:1"] {
        try await rejects { _ = try await Fiction.account(empty).message(id: key) }
    }
    for limit in [0,201] {
        try await rejects { _ = try await Fiction.account(empty).latest(limit: limit) }
    }
    try ensure(empty.complete)
}

func smtpChecks() async throws {
    let greeting: [Transcript.Step] = [.receive("220 TEST\r\n"), .expect(Fiction.ehlo)]
    let upgrade: [Transcript.Step] = greeting + [
        .receive("250-TEST\r\n250-AUTH PLAIN\r\n250 STARTTLS\r\n"),
        .expect("STARTTLS\r\n"), .receive("220 Go ahead\r\n"), .tls, .expect(Fiction.ehlo)
    ]
    let login = Transcript(upgrade + [
        .receive("250-TEST\r\n250 AUTH LOGIN\r\n"), .expect("AUTH LOGIN\r\n"),
        .receive("334 user\r\n"), .expect(Data(Fiction.username.utf8).base64EncodedString() + "\r\n"),
        .receive("334 password\r\n"), .expect(Data(Fiction.password.utf8).base64EncodedString() + "\r\n"),
        .receive("235 OK\r\n"), .expect("QUIT\r\n"), .receive("221 Bye\r\n")
    ])
    try await Fiction.account(login, port: 587).verifySending()
    try ensure(login.complete)
    for steps in [greeting + [.receive("250-TEST\r\n250 AUTH PLAIN\r\n")],
                  greeting + [.receive("250-TEST\r\n250 STARTTLS\r\n"), .expect("STARTTLS\r\n"), .receive("454 no\r\n")],
                  upgrade + [.receive("250 TEST\r\n")]] {
        let unsafe = Transcript(steps)
        try await rejects { try await Fiction.account(unsafe, port: 587).verifySending() }
        try ensure(unsafe.complete)
    }
    // No reauthentication with LOGIN after AUTH PLAIN fails, even when
    // both mechanisms are advertised among other EHLO extensions.
    let mechanisms = "250-TEST\r\n250-PIPELINING\r\n250-AUTH LOGIN PLAIN\r\n" +
        "250-AUTH=PLAIN LOGIN\r\n250-8BITMIME\r\n250 SIZE 28311552\r\n"
    let denied = Transcript(upgrade + [
        .receive(mechanisms), .expect("AUTH PLAIN " + Fiction.auth + "\r\n"),
        .receive("535 5.7.8 denied\r\n")
    ])
    try await rejects { try await Fiction.account(denied, port: 587).verifySending() }
    try ensure(denied.complete)
    let setup: [Transcript.Step] = [.tls] + greeting + [
        .receive("250-TEST\r\n250 AUTH PLAIN\r\n"), .expect("AUTH PLAIN " + Fiction.auth + "\r\n"),
        .receive("235 OK\r\n"), .expect("MAIL FROM:<test@example.test>\r\n"), .receive("250 OK\r\n"),
        .expect("RCPT TO:<one@example.test>\r\n"), .receive("250 OK\r\n"),
        .expect("RCPT TO:<two@example.test>\r\n")
    ]
    let refused = Transcript(setup + [.receive("550 rejected\r\n")])
    let accepted = try await Fiction.account(refused).send(Fiction.message, recipients: Fiction.recipients)
    try ensure(!accepted && refused.complete)
    let body: [Transcript.Step] = setup + [
        .receive("250 OK\r\n"), .expect("DATA\r\n"), .receive("354 continue\r\n"), .expect(Fiction.submitted)
    ]
    let ok = Transcript(body + [.receive("250 accepted\r\n"), .expect("QUIT\r\n")])
    let sent = try await Fiction.account(ok).send(Fiction.message, recipients: Fiction.recipients)
    try ensure(sent && ok.complete)
    let uncertain = Transcript(body)
    try await rejects { _ = try await Fiction.account(uncertain).send(Fiction.message, recipients: Fiction.recipients) }
    let empty = Transcript([])
    for value in ["Bcc: hidden@example.test", "Resent-Bcc: hidden@example.test",
                  "From: alias@example.test", "Bad field: TEST", "X: TEST\nBcc: TEST"] {
        let bad = Data((Fiction.headers + value + "\r\n\r\nTEST").utf8)
        try await rejects { _ = try await Fiction.account(empty).send(bad, recipients: Fiction.recipients) }
    }
    for list in [[], ["bad@example.test\r\nTEST"], ["x@example.test", "X@example.test"]] {
        try await rejects { _ = try await Fiction.account(empty).send(Fiction.message, recipients: list) }
    }
    try ensure(empty.complete)
}
