/// TEST only. Compile this file with Shared/Google/*.swift. No real browser,
/// account, credential store, URLSession, service or mail transport is used.
import Foundation
import CryptoKit

#if !TEST_PROMOTIONS
struct MailPreview: Codable, Sendable {
    let key: String
    let time: Int
    let name, sender, subject, snippet, header: String
    let unread, flagged, important: Bool
    var promotion: Bool? = nil
}

enum MIMEText {
    static func decodeHeader(_ raw: String) -> String {
        raw == "=?UTF-8?B?Q2Fmw6k=?=" ? "Café" : raw
    }
}
#endif

private let client = "1234567890-testonly.apps.googleusercontent.com"
private let scheme = "com.googleusercontent.apps.1234567890-testonly"
private let email = "reader@example.test"
private let readScope = "https://www.googleapis.com/auth/gmail.readonly"
private let sendScope = "https://www.googleapis.com/auth/gmail.send"

private func configuration(_ id: String, _ reverse: String) -> GoogleConfiguration? {
    GoogleConfiguration(["GIDClientID": id, "CFBundleURLTypes": [["CFBundleURLSchemes": [reverse]]]])
}

private func arguments(_ query: String) -> [String: String] {
    let parsed = URLComponents(string: "https://test.invalid/?" + query)!
    return Dictionary(uniqueKeysWithValues: parsed.queryItems!.map { ($0.name, $0.value!) })
}

private actor TestGoogle {
    private var mode = ""
    private var calls = 0
    private var submissions = 0
    private var exchanges = 0
    private var sending: Bool
    private var expectedVerifier = ""
    private var lookups = 0
    private var dropped = Set<String>()

    init(_ sending: Bool) { self.sending = sending }

    func set(_ mode: String) { self.mode = mode; dropped = [] }
    func expect(_ value: String) { expectedVerifier = value }
    func counts() -> [Int] { [calls, exchanges, submissions] }
    func threadChecks() -> Int { lookups }

    func respond(_ req: URLRequest, _ limit: Int) throws -> GoogleHTTP.Reply {
        calls += 1
        let url = req.url!, path = url.path
        precondition(url.scheme == "https" && req.value(forHTTPHeaderField: "Cookie") == nil)
        func reply(_ value: [String: Any], status: Int = 200) -> GoogleHTTP.Reply {
            GoogleHTTP.Reply(status: status, body: try! JSONSerialization.data(withJSONObject: value))
        }
        // Fail the first attempt at each address, then answer normally.
        if ["dropped","busy"].contains(mode), dropped.insert(url.absoluteString).inserted {
            if mode == "busy" { return reply([:], status:429) }
            throw URLError(.networkConnectionLost)
        }
        if mode == "offline" { throw URLError(.notConnectedToInternet) }
        if mode == "redirect" { return reply([:], status: 307) }
        if mode == "oversize" { return .init(status: 200, body: Data(repeating: 0, count: limit + 1)) }
        if url.host == "oauth2.googleapis.com" {
            precondition(url.query == nil && path == "/token" && req.httpMethod == "POST")
            let form = arguments(String(data: req.httpBody!, encoding: .utf8)!)
            precondition(form["client_secret"] == nil && form["client_id"] == client)
            var answer: [String: Any] = ["token_type":"Bearer", "expires_in":3600,
                                         "scope":sending ? sendScope + " " + readScope : readScope,
                                         "access_token":"TEST-access"]
            if form["grant_type"] == "authorization_code" {
                precondition(form["code_verifier"] == expectedVerifier && form["code"] == "TEST-code")
                precondition(form["redirect_uri"] == scheme + ":/oauth2redirect")
                if mode != "missingRefresh" { answer["refresh_token"] = "TEST-refresh" }
            } else {
                exchanges += 1
                precondition(form["grant_type"] == "refresh_token" && form["refresh_token"] == "TEST-refresh")
                if mode == "refusedRenewal" { return reply([:], status:400) }
                if mode == "expired" { return reply(["error":"invalid_grant"], status: 400) }
                if mode == "rotation" { answer["refresh_token"] = "TEST-rotated" }
            }
            if mode == "broader" { answer["scope"] = readScope + " gmail.modify" }
            if mode == "declined" { answer["scope"] = readScope }
            if mode == "invalidToken" { answer["access_token"] = "TEST\r\ninvalid" }
            return reply(answer)
        }
        precondition(url.host == "gmail.googleapis.com" && path.hasPrefix("/gmail/v1/users/me/"))
        precondition(req.value(forHTTPHeaderField: "Authorization") == "Bearer TEST-access")
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!
        func value(_ key: String) -> String? { query.first { $0.name == key }?.value }
        if path.hasSuffix("/messages/send") {
            submissions += 1
            precondition(req.httpMethod == "POST" && sending)
            let json = try JSONDecoder().decode([String: String].self, from: req.httpBody!)
            precondition(json["raw"] == outgoing(reply: true).googleBase64 && json["threadId"] == "ff01")
            if mode == "deniedSend" { return reply([:], status:401) }
            if mode == "lost" { throw URLError(.networkConnectionLost) }
            if mode == "unknown" { return reply([:]) }
            return reply(["id":"ab01","threadId":"ff01"])
        }
        precondition(req.httpMethod == "GET")
        if mode == "expiredTwice" { return reply([:], status:401) }
        if ["earlyExpiry","refusedRenewal"].contains(mode), dropped.insert("TEST-read").inserted {
            return reply([:], status:401)
        }
        if path.hasSuffix("/profile") {
            let changed = mode == "saleChanged" && lookups > 0
            return reply(["emailAddress": mode == "mismatch" ? "other@example.test" : email, "historyId":changed ? "43":"42"])
        }
        if path.hasSuffix("/threads/a1") {
            lookups += 1
            precondition(value("format") == "minimal" && value("fields") == "id,messages(id,labelIds)")
            if mode == "saleOffline" { return reply([:], status:503) }
            var labels = ["INBOX", "CATEGORY_PROMOTIONS"]
            if mode == "saleFlagged" { labels.append("STARRED") }
            var messages: [[String:Any]] = [["id":mode == "saleWrong" ? "b2":"a1", "labelIds":labels]]
            if mode == "saleReply" { messages.append(["id":"ab01","labelIds":["SENT"]]) }
            return reply(["id":"a1", "messages":messages])
        }
        if path.hasSuffix("/messages") {
            precondition(value("labelIds") == "INBOX")
            if value("pageToken") == nil {
                precondition(value("maxResults") == "2")
                return reply(["messages":[["id":"b2"]],"nextPageToken":"TEST+page/2"])
            }
            precondition(value("maxResults") == "1" && value("pageToken") == "TEST+page/2")
            return reply(["messages":[["id":"a1"]]])
        }
        let id = url.lastPathComponent
        precondition(["a1","b2"].contains(id))
        if mode == "salePartial" && id == "b2" { return reply([:],status:503) }
        if mode == "unreadable" || (mode == "oversizeDetail" && id == "b2") {
            return .init(status:200,body:Data(repeating:0,count:limit+1))
        }
        if mode == "unauthorizedDetail" && id == "b2" { return reply([:],status:401) }
        if mode == "refusedDetail" && id == "b2" { return reply([:],status:403) }
        if mode == "badDetail" && id == "b2" { return reply(["id":"deaf","labelIds":["INBOX"]]) }
        if mode == "missing" && id == "b2" { return reply([:], status:404) }
        let labels = mode == "moved" ? ["STARRED"] : ["INBOX","STARRED","IMPORTANT","UNREAD"]
        if value("format") == "raw" {
            return reply(["labelIds":labels, "id":mode == "wrong" ? "b2" : id,
                          "raw":mode == "badBody" ? "!" : outgoing(reply:false).googleBase64])
        }
        precondition(value("format") == "metadata")
        let names = Set(query.filter { $0.name == "metadataHeaders" }.compactMap(\.value))
        precondition(names == ["From","Subject","Message-ID"] ||
            names == ["From","Subject","Message-ID","List-ID","Date","List-Unsubscribe","Reply-To","In-Reply-To","References"])
        if id == "a1" && mode.hasPrefix("sale") {
            precondition(names.count == 9)
            return reply(sale(mode == "saleCritical" ? ["Subject":"Flash sale account alert"] : [:]))
        }
        let headers = [["name":"From","value":"TEST Name <test@example.test>"],
                       ["name":"Message-ID","value":"<parent@example.test>"],
                       ["name":"Subject","value":"=?UTF-8?B?Q2Fmw6k=?="]]
        if mode == "archived" && id == "b2" { return reply(["id":id, "threadId":"ff01"]) }
        return reply(["id":id, "threadId":"ff01", "labelIds":labels, "snippet":"TEST &amp; more",
                      "internalDate":id == "b2" ? "1699999999000":"1700000000000", "payload":["headers":headers]])
    }
}

private func outgoing(reply: Bool) -> Data {
    let references = reply ? "In-Reply-To: <parent@example.test>\r\nReferences: <parent@example.test>\r\n" : ""
    let raw = "From: reader@example.test\r\nTo: to@example.test\r\nBcc: private@example.test\r\n" +
        references + "Subject: Re: Café\r\n\r\nTEST body\r\n"
    return Data(raw.utf8)
}

private func rejected(_ error: GoogleMailError, _ operation: () async throws -> Void) async {
    do { try await operation(); preconditionFailure("Unexpected TEST success") }
    catch let caught as GoogleMailError { precondition(caught == error) }
    catch { preconditionFailure("Unexpected TEST error") }
}

@main
enum GoogleTests {
    static func main() async throws {
        precondition(configuration(client, "wrong") == nil)
        precondition(configuration("TEST", scheme) == nil)
        precondition(GoogleConfiguration(nil) == nil)
        precondition(GoogleConfiguration(["GIDClientID": client,
            "CFBundleURLTypes": [["CFBundleURLSchemes": [scheme, scheme]]]]) == nil)
        let config = configuration(client, scheme)!
        let fixture = TestGoogle(true)
        let http = GoogleHTTP { try await fixture.respond($0, $1) }
        let auth = GoogleOAuth(config: config, sending: true, http: http)
        let start = try auth.request(), other = try auth.request()
        precondition(start.state != other.state && start.verifier != other.verifier && start.state != start.verifier)
        let query = arguments(start.url.query!)
        precondition(query["state"] == start.state && query["code_challenge_method"] == "S256")
        precondition(query["code_challenge"] == Data(SHA256.hash(data: Data(start.verifier.utf8))).googleBase64)
        precondition(query["scope"] == readScope + " " + sendScope && query["include_granted_scopes"] == "false")
        precondition(start.url.host == "accounts.google.com" && query["code_verifier"] == nil)
        await fixture.expect(start.verifier)
        let callback = config.redirect + "?code=TEST-code&state=" + start.state
        for url in [callback + "&state=another", callback + "#extra", config.redirect + "?code=TEST-code",
                    callback.replacingOccurrences(of: "/oauth2redirect", with: "/elsewhere")] {
            await rejected(.reconnect) { _ = try await auth.connect(start, callback: URL(string: url)!) }
        }
        let cancel = URL(string: config.redirect + "?state=" + start.state + "&error=access_denied")!
        do { _ = try await auth.connect(start, callback: cancel); preconditionFailure() }
        catch is CancellationError {}
        let zero = await fixture.counts()
        precondition(zero == [0,0,0])
        for mode in ["missingRefresh","broader","declined","invalidToken","oversize","redirect"] {
            await fixture.set(mode)
            let failure: GoogleMailError = ["oversize","redirect"].contains(mode) ? .unavailable : .reconnect
            await rejected(failure) { _ = try await auth.connect(start, callback: URL(string: callback)!) }
        }
        await fixture.set("")
        let grant = try await auth.connect(start, callback: URL(string: callback)!)
        precondition(grant.address == email && !String(decoding: grant.credential, as: UTF8.self).contains("TEST-access"))
        func mailbox() throws -> GoogleMailbox {
            try GoogleMailbox(address: email, credential: grant.credential, sending: true, configuration: config, http: http)
        }
        await rejected(.reconnect) {
            _ = try GoogleMailbox(address: "other@example.test", credential: grant.credential, sending: true,
                                  configuration: config, http: http)
        }
        for mode in ["mismatch","expired","rotation","broader"] {
            await fixture.set(mode)
            await rejected(.reconnect) { _ = try await mailbox().latest(limit: 2) }
        }
        await fixture.set("")
        let box = try mailbox()
        await rejected(.invalidMessage) { _ = try await box.latest(limit: 201) }
        let rows = try await box.latest(limit: 2).rows
        precondition(rows.map(\.key) == ["a1","b2"] && rows[0].sender == "test@example.test")
        precondition(rows[0].subject == "Café" && rows[0].time == 1700000000 && rows[0].snippet == "TEST & more")
        precondition(rows[0].unread && rows[0].flagged && rows[0].important && rows[0].header == "parent@example.test")
        let before = await fixture.counts()
        _ = try await box.latest(limit: 2)
        let cached = await fixture.counts()
        precondition(cached[0] == before[0] + 1 && cached[1] == before[1])
        for raw in [false,true] {
            let initial = await fixture.counts()
            await fixture.set("earlyExpiry")
            if raw {
                let data = try await box.message(id:"a1")
                precondition(data == outgoing(reply:false))
            } else {
                let check = try await box.latest(limit:2)
                precondition(!check.incomplete && check.rows.count == 2)
            }
            let renewed = await fixture.counts()
            precondition(renewed[1] == initial[1] + 1 && renewed[2] == initial[2])
        }
        for mode in ["refusedRenewal","expiredTwice","mismatch"] {
            await fixture.set("")
            let cached = try mailbox()
            _ = try await cached.latest(limit:2)
            let initial = await fixture.counts()
            await fixture.set(mode)
            await rejected(.reconnect) { _ = try await cached.latest(limit:2) }
            let stopped = await fixture.counts()
            precondition(stopped[1] == initial[1] + (mode == "mismatch" ? 0 : 1))
        }
        for mode in ["salePartial","oversizeDetail"] {
            await fixture.set(mode)
            let broken = try mailbox()
            let partial = try await broken.latest(limit:2)
            precondition(partial.incomplete && partial.rows.map(\.key) == ["a1"])
            precondition(partial.rows[0].promotion != true)
            await fixture.set("")
            let complete = try await broken.latest(limit:2)
            precondition(!complete.incomplete && complete.rows.count == 2)
        }
        for (mode,error) in [("badDetail",GoogleMailError.invalidMessage),
                             ("unauthorizedDetail",.reconnect),("refusedDetail",.forbidden),
                             ("unreadable",.unavailable)] {
            await fixture.set(mode)
            await rejected(error) { _ = try await mailbox().latest(limit:2) }
        }
        print("TEST early expiry, rejected renewal, partial mailbox, identity checks and recovery passed")
        await fixture.set("")
        let data = try await box.message(id: "a1")
        precondition(data == outgoing(reply: false))
        await fixture.set("missing")
        let removed = try await mailbox().latest(limit: 2).rows
        precondition(removed.map(\.key) == ["a1"])
        await fixture.set("archived")
        let archived = try await mailbox().latest(limit: 2).rows
        precondition(archived.map(\.key) == ["a1"])
        for mode in ["dropped","busy"] {
            await fixture.set(mode)
            let recovered = try await mailbox().latest(limit: 2).rows
            precondition(recovered.map(\.key) == ["a1","b2"])
        }
        await fixture.set("offline")
        let initial = await fixture.counts()
        await rejected(.unavailable) { _ = try await mailbox().latest(limit: 2) }
        let stopped = await fixture.counts()
        precondition(stopped[0] == initial[0] + 2)
        // A dropped authorization code is never submitted twice.
        await fixture.set("dropped")
        await rejected(.unavailable) { _ = try await auth.connect(start, callback: URL(string: callback)!) }
        let once = await fixture.counts()
        precondition(once[0] == stopped[0] + 1)
        await fixture.set("moved")
        await rejected(.missing) { _ = try await box.message(id: "a1") }
        await fixture.set("wrong")
        await rejected(.unavailable) { _ = try await box.message(id: "a1") }
        await fixture.set("badBody")
        await rejected(.invalidMessage) { _ = try await box.message(id: "a1") }
        await rejected(.invalidMessage) { _ = try await box.message(id: "../invalid") }
        await rejected(.invalidMessage) { _ = try await box.send(outgoing(reply: true)) }
        await rejected(.invalidMessage) { _ = try await box.send(outgoing(reply: false), replyTo: "a1") }
        await fixture.set("")
        let sent = try await box.send(outgoing(reply: true), replyTo: "a1")
        precondition(sent)
        for mode in ["lost","unknown"] {
            await fixture.set(mode)
            await rejected(.submissionUnknown) { _ = try await box.send(outgoing(reply: true), replyTo: "a1") }
        }
        let totals = await fixture.counts()
        precondition(totals[2] == 3)
        await fixture.set("deniedSend")
        await rejected(.reconnect) { _ = try await box.send(outgoing(reply:true),replyTo:"a1") }
        let denied = await fixture.counts()
        precondition(denied[2] == totals[2] + 1 && denied[1] == totals[1])
        await fixture.set("")

        let read = TestGoogle(false), readonly = GoogleHTTP { try await read.respond($0, $1) }
        let reader = GoogleOAuth(config: config, sending: false, http: readonly)
        let req = try reader.request()
        precondition(arguments(req.url.query!)["scope"] == readScope)
        await read.expect(req.verifier)
        let result = try await reader.connect(req, callback: URL(string: config.redirect + "?code=TEST-code&state=" + req.state)!)
        let account = try GoogleMailbox(address: email, credential: result.credential, sending: false,
                                        configuration: config, http: readonly)
        await rejected(.reconnect) { _ = try await account.send(outgoing(reply:false)) }
        let noSend = await read.counts()
        precondition(noSend[2] == 0)
        try await promotionChecks(config, result.credential)
        print("TEST Google OAuth, profile binding, refresh, Inbox, reply headers and submission guards passed")
    }
}

private func sale(_ updates:[String:String] = [:], removing:String = "", duplicate:String = "") -> [String:Any] {
    var headers = [
        "From":"Studio <no-reply@shop.example.test>", "Subject":"Flash sale",
        "Message-ID":"<sale@example.test>", "Date":"Fri, 01 Jan 2021 10:00:00 +0000",
        "List-ID":"<shop.example.test>", "List-Unsubscribe":"<mailto:leave@shop.example.test>"
    ]
    headers.merge(updates) { _, new in new }
    headers[removing] = nil
    var fields = headers.map { ["name": $0.key, "value": $0.value] }
    if let value = headers[duplicate] { fields.append(["name":duplicate.lowercased(),"value":value]) }
    return ["id":"a1","threadId":"a1","internalDate":"1609495200000",
            "labelIds":["INBOX","CATEGORY_PROMOTIONS"], "snippet":"Shop now and save 20%!",
            "payload":["headers":fields]]
}

private func promotionChecks(_ config:GoogleConfiguration, _ credential:Data) async throws {
    let now = 1_609_495_200 + 30 * 86400 + 1
    func eligible(_ value:[String:Any], at:Int? = nil) -> Bool {
        let bytes = try! JSONSerialization.data(withJSONObject:value)
        let detail = try! JSONDecoder().decode(GoogleMessage.self,from:bytes)
        return detail.saleCandidate(try! detail.preview(),now:at ?? now)
    }
    precondition(eligible(sale()) && eligible(sale(["Subject":"Clearance sale"])))
    precondition(!eligible(sale(),at:now - 1))
    for key in ["From","Subject","Message-ID","Date","List-ID","List-Unsubscribe"] {
        precondition(!eligible(sale(removing:key)) && !eligible(sale(duplicate:key)))
    }
    for key in ["Reply-To","In-Reply-To","References"] { precondition(!eligible(sale([key:""]))) }
    for date in ["Fri, 01 Jan 2021 10:00:01 +0000","Fri, 01 Jan 2021 10:00:00 -0000",
                 "01 Jan 2021 10:00:00", "01 Jan 2021 10:00:00 -0100", "31 Feb 2021 10:00:00 +0000",
                 "Mon, 01 Jan 2021 10:00:00 +0000"] {
        precondition(!eligible(sale(["Date":date])))
    }
    for subject in ["Flash sale?", "Re: Flash sale", "Flash sale – urgent", "Flash sale invoice",
                    "Flash sale code", "Flash sale 123456", "Flash sale order", "Flash sale refund"] {
        precondition(!eligible(sale(["Subject":subject])))
    }
    for address in ["alex@example.test","noreply@example.test, no-reply@shop.example.test",
                    "Account Security <no-reply@shop.example.test>", "noreply@billing.example.test"] {
        precondition(!eligible(sale(["From":address])))
    }
    for extra in ["IMPORTANT","UNREAD","STARRED","SENT","CUSTOM","INBOX"] {
        var row = sale()
        row["labelIds"] = ["INBOX","CATEGORY_PROMOTIONS",extra]
        precondition(!eligible(row))
    }
    for (field, value) in [("threadId","b2"),("internalDate","1609495201000"), ("snippet","Shop now?"),
                           ("snippet","Shop now and verify your account"),("snippet","No action"),
                           ("snippet","Shop now. Security notice."), ("snippet","Shop now USD 45")] {
        var row = sale()
        row[field] = value
        precondition(!eligible(row))
    }
    for mode in ["sale","saleCritical","saleChanged","saleReply","saleWrong","saleFlagged","saleOffline"] {
        let fixture = TestGoogle(false)
        await fixture.set(mode)
        let http = GoogleHTTP { try await fixture.respond($0,$1) }
        let mailbox = try GoogleMailbox(address:email,credential:credential,sending:false,configuration:config,http:http)
        let rows = try await mailbox.latest(limit:2).rows
        let checks = await fixture.threadChecks()
        precondition(rows.count == 2 && checks == (mode == "saleCritical" ? 0 : mode == "saleOffline" ? 2 : 1))
        let promotions = rows.filter { $0.promotion == true }
        precondition(promotions.map(\.key) == (mode == "sale" ? ["a1"] : []))
        #if TEST_PROMOTIONS
        if let row = promotions.first { try snapshotChecks(row) }
        #endif
    }
    print("TEST Gmail promotion evidence, age, labels and thread checks passed")
}

#if TEST_PROMOTIONS
private func snapshotChecks(_ row:MailPreview) throws {
    let now = 1_800_000_000
    let account = try MailAccount.google(email,sending:false)
    let imap = MailAccount(provider:.imap,address:email,imap:"imap.example.test",smtp:"",
                           username:email,port:465,sending:false)
    func routine(_ rows:[MailPreview], source:MailAccount? = nil, failed:Bool = false, age:Int = 0) throws -> Bool {
        let owner = source ?? account
        let summary = MailSummary(checked:now-age,rows:rows)
        let snapshot = try InboxSnapshot(accounts:[owner],summaries:[owner.id:summary],generation:1,
                                          failed:failed ? [owner.id] : [], now:now)
        let result = try JSONSerialization.jsonObject(with:snapshot.data) as! [String:Any]
        let items = result["items"] as! [[String:Any]]
        return items.contains { $0["routine"] as? Bool == true }
    }
    let eligible = try routine([row])
    precondition(eligible)
    let cached = try JSONDecoder().decode(MailPreview.self,from:JSONEncoder().encode(row))
    precondition(cached.promotion == nil)
    let duplicate = MailPreview(key:"ff",time:row.time,name:row.name,sender:row.sender,subject:row.subject,
                                snippet:row.snippet,header:row.header,unread:false,flagged:false,important:false)
    let disallowed = try [routine([cached]),routine([row],source:imap),routine([row],failed:true),
                          routine([row],age:120),routine([row,duplicate])]
    precondition(!disallowed.contains(true))
    for state in ["unread","flagged","important","priority","new"] {
        let item = MailPreview(key:row.key,time:state == "new" ? now : row.time,name:row.name,sender:row.sender,
                               subject:state == "priority" ? "Urgent" : row.subject,snippet:row.snippet,
                               header:row.header,unread:state == "unread",flagged:state == "flagged",
                               important:state == "important",promotion:true)
        let allowed = try routine([item])
        precondition(!allowed)
    }
    print("TEST Inbox projection, cache reset, IMAP and protection checks passed")
}
#endif
