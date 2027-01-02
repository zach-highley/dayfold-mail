// TEST only. Append to a temporary copy of DeviceMailbox.swift as described
// in README.md. Uses real Apple SQLite and the bundled policy, no Keychain,
// real account, network, device installation, send or authorization request.
#if DAYFOLD_ENGINE_TEST
private actor TestInbox {
    private let interrupt: Bool
    init(interrupt:Bool) { self.interrupt = interrupt }
    private var lists = [String:Int]()
    private var waiting: CheckedContinuation<Void,Never>?
    private var broken = true
    private var bodies = 0
    private var malformed = false

    func suspended() -> Bool { waiting != nil }
    func release() { waiting?.resume(); waiting = nil }
    func repair() { broken = false }
    func checks() -> [String:Int] { lists }
    func downloads() -> Int { bodies }
    func breakNextBody() { malformed = true }

    func reply(_ request: URLRequest, name:String) async throws -> GoogleHTTP.Reply {
        let url = request.url!
        func ok(_ data:[String:Any]) throws -> GoogleHTTP.Reply {
            .init(status:200,body:try JSONSerialization.data(withJSONObject:data))
        }
        precondition(name != "refused")
        if url.host == "oauth2.googleapis.com" {
            return try ok(["token_type":"Bearer","access_token":"TEST-read","expires_in":3600,
                           "scope":"https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send"])
        }
        precondition(url.host == "gmail.googleapis.com" && request.httpMethod == "GET")
        switch url.lastPathComponent {
        case "profile":
            return try ok(["emailAddress":name+"@example.test","historyId":"123"])
        case "messages":
            lists[name,default:0] += 1
            if name == "slow", lists[name] == 1 {
                await withCheckedContinuation { waiting = $0 }
                if interrupt { return try ok(["messages":[["id":"bad id"]]]) }
            }
            return try ok(["messages":[["id":"aa"],["id":"bb"]]])
        case "aa", "bb":
            let id = url.lastPathComponent
            let query = URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems
            if query?.contains(URLQueryItem(name:"format",value:"raw")) == true {
                bodies += 1
                if id == "aa" { await withCheckedContinuation { waiting = $0 } }
                let headers = "From: sender@example.test\r\nSubject: TEST \(id)\r\nContent-Type: text/plain\r\n"
                let text = headers + (malformed ? "Content-Transfer-Encoding: base64\r\n\r\n!!!!" : "\r\nTEST body \(id)")
                malformed = false
                return try ok(["id":id,"labelIds":["INBOX"],"raw":Data(text.utf8).googleBase64])
            }
            if broken && name == "retry" && id == "bb" { return try ok(["id":id,"labelIds":["INBOX"]]) }
            let headers = [["name":"Subject","value":"TEST \(id)"],
                           ["name":"From","value":"sender@example.test"],
                           ["name":"Message-ID","value":"<\(name)\(id)@example.test>"]]
            return try ok(["id":id,"labelIds":["INBOX"],"payload":["headers":headers],
                           "internalDate":"1700000000000","snippet":"TEST preview"])
        default: preconditionFailure("Unexpected TEST request")
        }
    }
}

private extension DeviceMailbox {
    func prepare(_ provider: TestInbox, root:URL) throws {
        let prefix = "1234567890-testonly"
        let config = GoogleConfiguration(["GIDClientID":prefix+".apps.googleusercontent.com",
            "CFBundleURLTypes":[["CFBundleURLSchemes":["com.googleusercontent.apps."+prefix]]]])!
        try FileManager.default.createDirectory(at:directory,withIntermediateDirectories:true)
        service = DeviceEngine(testRoot:root,directory:directory,
            read:{_,_ in throw AccountProblem.read},send:{_,_ in throw AccountProblem.send})
        for name in ["retry","slow","refused"] {
            let account = try MailAccount.google(name+"@example.test",sending:true)
            let saved = GoogleCredential(clientID:config.clientID,address:account.address,sending:true,refreshToken:"TEST-renew")
            let http = GoogleHTTP { request, _ in try await provider.reply(request,name:name) }
            let box = try GoogleMailbox(address:account.address,credential:JSONEncoder().encode(saved),
                                        sending:true,configuration:config,http:http)
            accounts.append(account)
            clients[account.id] = .google(box)
            if name == "refused" { health.record(.reconnect,id:account.id,time:now) }
            if name == "retry" {
                health.record(.later,id:account.id,time:now)
                health.record(.later,id:account.id,time:now)
            }
        }
        failed = health.failed
        restored = true
    }

    func verify(_ state:State, incomplete:Bool) async throws {
        let retry = accounts[0].id, slow = accounts[1].id, refused = accounts[2].id
        precondition(state.reconnect == [refused])
        precondition(state.failed == (incomplete ? [retry,refused] : [refused]))
        precondition(state.partial == (incomplete ? [retry] : []))
        let response = try await request("inbox",data:Data("{}".utf8),peer:"TEST")
        let payload = try JSONSerialization.jsonObject(with:response) as! [String:Any]
        let inbox = payload["value"] as! [String:Any]
        let rows = inbox["items"] as! [[String:Any]]
        let affected = rows.filter { $0["account"] as? String == retry }
        precondition(affected.count == (incomplete ? 1 : 2))
        if incomplete { precondition(affected.allSatisfy { $0["protected"] as? Bool == true }) }
        precondition(Set(inbox["senders"] as! [String]) == (incomplete ? [slow] : [slow,retry]))
        precondition(Set(inbox["partialAccounts"] as! [String]) == state.partial)
        precondition(Set(inbox["reconnectAccounts"] as! [String]) == state.reconnect)
    }

    func verifyReader(_ provider:TestInbox) async throws {
        let account = accounts[1].id
        let (id,ref) = references.first { $0.value.account == account && $0.value.key == "aa" }!
        let next = references.first { $0.value.account == account && $0.value.key == "bb" }!.key
        for transition in ["next","background","cancel","replace","retry","reconnect"] {
            clearOpenMessage()
            let first = Task { try await self.read(id,part:"") }
            try await provider.waitUntilPaused()
            switch transition {
            case "next":
                let body = try await read(next,part:"")
                let result = try JSONSerialization.jsonObject(with:body) as! [String:Any]
                precondition(result["text"] as? String == "TEST body bb")
            case "background": clearOpenMessage()
            case "cancel": first.cancel()
            case "replace":
                references[id] = .init(account:account,key:ref.key,header:ref.header,subject:"TEST changed")
            case "retry":
                await provider.breakNextBody()
                let invalid = try? await read(next,part:"")
                precondition(invalid == nil && opened == nil)
                let valid = try await read(next,part:"")
                precondition(!valid.isEmpty && opened?.id == next)
            default: health.record(.reconnect,id:account,time:now)
            }
            await provider.release()
            let response = try? await first.value
            if transition == "next" || transition == "retry" {
                precondition(response != nil && opened?.id == next)
                let count = await provider.downloads()
                _ = try await read(next,part:"")
                let total = await provider.downloads()
                precondition(total == count)
            } else {
                precondition(response == nil && opened == nil)
            }
            references[id] = ref
        }
    }
}

private extension TestInbox {
    func waitUntilPaused() async throws {
        for _ in 0..<300 {
            if suspended() { return }
            try await Task.sleep(for:.milliseconds(10))
        }
        preconditionFailure("TEST timeout waiting for a suspended request")
    }
}

@main private enum ConcurrentRefreshTests {
    static func main() async throws {
        try await check(resuming:false)
        try await check(resuming:true)
        print("TEST coalesced Get Mail, resumed read, refused account, partial previews, sender gating and recovery passed")
        print("TEST newer selection, background, cancellation, replacement, decode retry and reconnect passed")
    }

    static func check(resuming:Bool) async throws {
        let root = URL(fileURLWithPath:CommandLine.arguments[1],isDirectory:true)
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("Dayfold-TEST-\(UUID())")
        defer { try? FileManager.default.removeItem(at:tmp) }
        let store = DeviceMailbox(installation:UUID(),parent:tmp), provider = TestInbox(interrupt:resuming)
        try await store.prepare(provider,root:root)
        let scheduled = Task { try await store.refresh(force:false) }
        try await provider.waitUntilPaused()
        let first = Task { try await store.refresh(force:true) }
        let second = Task { try await store.refresh(force:true) }
        let resume = resuming ? Task { try await store.refresh(force:false,resumed:true) } : nil
        try await Task.sleep(for:.milliseconds(100))
        await provider.release()
        _ = try await scheduled.value
        try await store.verify(first.value,incomplete:true)
        try await store.verify(second.value,incomplete:true)
        if let resume { try await store.verify(resume.value,incomplete:true) }
        let slowReads = resuming ? 2 : 1
        let partial = await provider.checks()
        precondition(partial == ["slow":slowReads,"retry":1])
        await provider.repair()
        let repaired = try await store.refresh(force:true)
        try await store.verify(repaired,incomplete:false)
        let complete = await provider.checks()
        precondition(complete == ["slow":slowReads,"retry":2])
        if !resuming { try await store.verifyReader(provider) }
    }
}
#endif
