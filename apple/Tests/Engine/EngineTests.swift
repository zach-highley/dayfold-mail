// TEST standalone executable. Build with -D DAYFOLD_ENGINE_TEST.
// Uses an isolated directory, synthetic fixtures and a memory-only transport.
#if DAYFOLD_ENGINE_TEST
import Foundation

private typealias Object = [String: Any]
private let account = String(repeating: "1", count: 32)
private let message = String(repeating: "a", count: 32)
private let address = "reader@example.test"
private enum Failure: Error { case unexpected }

private func encode(_ value: Any) throws -> Data {
    try JSONSerialization.data(withJSONObject: value)
}
private func check(_ good: Bool, line: Int = #line) throws {
    if !good {
        print("TEST failed at line \(line)")
        throw Failure.unexpected
    }
}
private actor Transport {
    var count = 0
    var open = false
    func accept(_ sender: String, _ data: Data) async throws -> Bool {
        let wire = try JSONSerialization.jsonObject(with: data) as? Object
        let files = wire?["attachments"] as? [Object]
        guard sender == account, wire?["from"] as? String == address,
              wire?["replyId"] as? String == message, files?.count == 2,
              files?.first?["base64"] as? String == "YWJj",
              files?.last?["base64"] as? String == "" else { throw Failure.unexpected }
        count += 1
        for _ in 0..<200 {
            if open { return true }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        return false
    }
    func release() { open = true }
}

@main
enum EngineTests {
    static func main() async throws {
        guard CommandLine.arguments.count == 2 else { throw Failure.unexpected }
        let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("TEST-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let transport = Transport()
        let engine = DeviceEngine(testRoot: root, directory: dir, read: { id, part in
            guard id == message else { throw Failure.unexpected }
            if part == "1" { return try encode(["base64":"YWJj", "name":"TEST.bin"]) }
            return try encode(["text":"TEST body", "replyTo":"billing@example.test",
                               "to":[address], "cc":[String](), "attachments":[["part":"1","name":"TEST.bin","size":3]]])
        }, send: { sender, data in try await transport.accept(sender, data) })
        @discardableResult
        func request(_ action: String, _ payload: Object = [:], _ status: Int = 200,
                     peer: String = "TEST-window") async throws -> Object {
            let reply = try await engine.request(action: action, body: encode(payload), peer: peer)
            let response = try JSONSerialization.jsonObject(with: reply) as? Object
            guard response?["status"] as? Int == status else {
                print("TEST unexpected response for \(action)")
                throw Failure.unexpected
            }
            return response?["value"] as? Object ?? [:]
        }
        try await request("inbox", [:], 428)
        let now = Int(Date().timeIntervalSince1970)
        let row: Object = ["id":message, "account":account, "sender":"billing@example.test", "name":"TEST",
                           "subject":"Payment failed", "snippet":"Please update your payment method to restore service.",
                           "reason":"", "time":now, "header":"TEST@example.test", "flagged":false, "unread":true,
                           "important":false, "old":false, "routine":false, "priority":false]
        let snapshot = try encode(["at":now, "indexTime":now, "generation":1, "senders":[account],
                                   "richSenders":[account], "items":[row],
                                   "accounts":[["id":account, "address":address, "provider":"TEST"]]])
        try await engine.update(snapshot: snapshot)
        let inbox = try await request("inbox")
        try check((inbox["choices"] as? [Object])?.first?["autoFlag"] as? String == "payment")
        try check((inbox["items"] as? [Object])?.first?["category"] as? String == "finance")
        try await request("category", ["id":message, "rev":0, "category":"personal"])
        try await request("replyState", ["id":message, "rev":0, "state":"open"])
        try await request("mark", ["id":message, "rev":0, "state":"read"])
        try await request("delivery", ["revision":0, "category":"finance", "filterOnly":true])
        try await request("choice", ["id":message, "rev":1, "star":false, "later":0, "done":true])
        try await request("undo", ["id":message, "rev":2])
        let again = try await request("inbox")
        try check((again["marks"] as? [Object])?.first?["state"] as? String == "read")
        try check((again["items"] as? [Object])?.first?["needsReply"] as? Bool == true)
        try await request("settings", ["ai":true, "cleanup":false], 403)
        try await request("display", ["revision":0, "seasonal":false, "markOpened":true])
        try await request("brief")
        try await request("message", ["id":message])
        let part = try await request("message", ["id":message,"part":"1"])
        try check(part["base64"] as? String == "YWJj")
        let draft = UUID().uuidString.lowercased()
        let content: Object = ["id":draft, "rev":0, "replyId":message, "from":address, "to":["desk@example.test"],
                               "cc":[], "bcc":[], "subject":"Re: Payment failed", "text":"TEST café",
                               "attachments":[["name":"TEST.bin", "type":"application/octet-stream", "base64":"YWJj"],
                                              ["name":"empty.txt", "type":"text/plain", "base64":""]]]
        let receipt = try await request("save", content)
        try await request("save", content, 409)
        let file = (receipt["attachments"] as? [Object])?.first
        try check(file?["digest"] as? String == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        try await request("draftFile", ["id":draft, "rev":1, "file":file?["id"] as? String ?? ""])
        let review = try await request("review", ["id":draft, "rev":1])
        guard let token = review["token"] as? String else { throw Failure.unexpected }
        let submission = ["token":token, "confirm":"send-once"]
        try await request("submit", submission, 409, peer:"TEST-other")
        let body = try encode(submission)
        let send = Task { try await engine.request(action:"submit", body:body, peer:"TEST-window") }
        for _ in 0..<100 {
            if await transport.count == 1 { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        try check(await transport.count == 1)
        try check(await engine.beginChange() == false)
        await transport.release()
        let response = try await send.value
        let envelope = try JSONSerialization.jsonObject(with: response) as? Object
        try check((envelope?["value"] as? Object)?["state"] as? String == "accepted")
        try await request("submit", submission, 409)
        try check(await engine.beginChange())
        try await request("inbox", [:], 409)
        await engine.endChange()
        try await request("status", [:], 428)
        try await engine.update(snapshot: snapshot)
        try await request("status")
        try check(await transport.count == 1)
        try await restart(root, dir.appendingPathComponent("relaunch"), snapshot)
        print("TEST DeviceEngine SQLite, policy, mailbox, revisions, attachments, single-use send and restart passed")
    }

    // A fresh VM reopens actual SQLite files. It must recover unsent work and
    // explicit user state, but never authorization from the old session.
    private static func restart(_ root: URL, _ dir: URL, _ snapshot: Data) async throws {
        func open() -> DeviceEngine {
            DeviceEngine(testRoot:root, directory:dir, read:{ _,_ in throw Failure.unexpected },
                         send:{ _,_ in throw Failure.unexpected })
        }
        func call(_ device: DeviceEngine, _ action: String, _ input: Object = [:], _ status: Int = 200) async throws -> Any {
            let reply = try await device.request(action:action, body:encode(input), peer:"TEST-relaunch")
            let response = try JSONSerialization.jsonObject(with: reply) as? Object
            guard response?["status"] as? Int == status, let value = response?["value"] else {
                throw Failure.unexpected
            }
            return value
        }
        let draft = UUID().uuidString.lowercased()
        let file: String, approval: String
        do {
            let first = open()
            try await first.update(snapshot:snapshot)
            _ = try await call(first, "mark", ["id":message, "rev":0, "state":"read"])
            _ = try await call(first, "choice", ["id":message, "rev":1, "star":false, "done":false, "later":0])
            _ = try await call(first, "choice", ["id":message, "rev":2, "star":true, "done":false, "later":0])
            let saved = try await call(first, "save", ["id":draft, "rev":0, "from":address, "to":["desk@example.test"],
                "cc":[], "bcc":[], "subject":"TEST unsent", "text":"TEST offline résumé",
                "attachments":[["name":"TEST.txt", "type":"text/plain", "base64":"YWJj"]]]) as? Object
            let review = try await call(first, "review", ["id":draft,"rev":1]) as? Object
            guard let handle = (saved?["attachments"] as? [Object])?.first?["id"] as? String,
                  let token = review?["token"] as? String else { throw Failure.unexpected }
            file = handle
            approval = token
        }
        let second = open()
        _ = try await call(second, "status", [:], 428)
        try await second.update(snapshot:snapshot)
        _ = try await call(second, "submit", ["token":approval, "confirm":"send-once"], 409)
        let state = try await call(second, "inbox") as? Object
        let flag = (state?["choices"] as? [Object])?.first
        try check(flag?["rev"] as? Int == 3 && flag?["star"] as? Int == 1 && flag?["autoFlag"] == nil)
        try check((state?["marks"] as? [Object])?.first?["state"] as? String == "read")
        let drafts = try await call(second, "drafts") as? [Object]
        try check(drafts?.first?["id"] as? String == draft && drafts?.first?["text"] as? String == "TEST offline résumé")
        let data = try await call(second, "draftFile", ["id":draft,"rev":1,"file":file]) as? Object
        try check(data?["base64"] as? String == "YWJj")
    }
}
#endif
