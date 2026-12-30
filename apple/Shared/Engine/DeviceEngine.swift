import CryptoKit
import Foundation
import JavaScriptCore

/// One instance per local service, shared by its windows. All JS and SQLite
/// calls run on queue. Provider work suspends independently of the VM.
final class DeviceEngine: @unchecked Sendable {
    typealias Read = (String, String) async throws -> Data
    typealias Send = (String, Data) async throws -> Bool
    private let queue = DispatchQueue(label: "org.dayfold.mail.device-engine", qos: .userInitiated)
    private let directory: URL
    private let read: Read
    private let send: Send
    private let resources: URL
    private let scripts: URL
    private var runtime: JSValue?
    private var database: EngineSQLite?
    private var pending: [String: CheckedContinuation<Data, Error>] = [:]

    init(directory: URL, read: @escaping Read, send: @escaping Send) throws {
        guard let root = Bundle.main.resourceURL, directory.isFileURL else {
            throw DeviceEngineFailure.unavailable
        }
        resources = root
        scripts = root
        self.directory = directory
        self.read = read
        self.send = send
    }

    #if DAYFOLD_ENGINE_TEST
    init(testRoot: URL, directory: URL, read: @escaping Read, send: @escaping Send) {
        resources = testRoot
        scripts = testRoot.appendingPathComponent("apple/Shared/Engine")
        self.directory = directory
        self.read = read
        self.send = send
    }
    #endif

    private func load() throws -> JSValue {
        dispatchPrecondition(condition: .onQueue(queue))
        if let runtime { return runtime }
        let names = ["assistant", "auto-flag", "categories", "choices", "delivery", "delivery-rules",
                     "draft-files", "facets", "flag-store", "flagging", "mail", "mail-rules",
                     "preferences", "snapshot", "sorting", "trips"]
        let modules = names.map { $0 + ".cjs" } + ["public/inbox-policy.js", "public/sender.js", "DevicePolicy.js"]
        // Only these fixed, signed source files can become executable code.
        // Snapshot, action and provider data always use call arguments.
        let source = try modules.map { name -> String in
            let folder = name == "DevicePolicy.js" ? scripts : resources
            let code = try String(contentsOf: folder.appendingPathComponent(name), encoding: .utf8)
            return "'./\(name)':function(module,require,Buffer,structuredClone){\n\(code)\n}"
        }.joined(separator: ",\n")
        let bootstrap = try String(contentsOf: scripts.appendingPathComponent("DeviceRuntime.js"), encoding: .utf8)
        guard let context = JSContext() else { throw DeviceEngineFailure.unavailable }
        let database = try EngineSQLite(directory: directory)
        // The service owns the database. Neither a VM retained for garbage
        // collection nor a web view extends the lifetime of SQL handles.
        let sql: @convention(block) (String, String, String, NSArray) -> NSDictionary = { [weak database] in
            database?.call($0, $1, $2, $3) ?? ["ok": false]
        }
        let uuid: @convention(block) () -> String = { UUID().uuidString.lowercased() }
        let hash: @convention(block) (String, Bool) -> String = { value, binary in
            let bytes: Data? = binary ? Data(base64Encoded: value) : Data(value.utf8)
            guard let bytes else { return "" }
            return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        }
        let size: @convention(block) (String) -> Int32 = { encoded in
            guard let bytes = Data(base64Encoded: encoded), bytes.count <= 8 * 1024 * 1024,
                  bytes.base64EncodedString() == encoded else { return -1 }
            return Int32(bytes.count)
        }
        let perform: @convention(block) (String, String, String, String) -> Void = { [weak self] in
            self?.perform($0, $1, $2, $3)
        }
        let complete: @convention(block) (String, String) -> Void = { [weak self] in
            self?.finish($0, $1)
        }
        let program = """
        (function(sql,uuid,digest,size,perform,complete) {
            return (\(bootstrap)
            )({\(source)},sql,uuid,digest,size,perform,complete);
        })
        """
        guard let factory = context.evaluateScript(program), context.exception == nil,
              let value = factory.call(withArguments: [sql, uuid, hash, size, perform, complete] as [Any]),
              context.exception == nil, value.isObject else { throw DeviceEngineFailure.unavailable }
        self.database = database
        runtime = value
        return value
    }

    private func invoke(_ method: String, _ arguments: [String] = []) throws -> Bool {
        let object = try load()
        let parent: JSContext? = object.context
        guard let context = parent else { throw DeviceEngineFailure.unavailable }
        context.exception = nil
        guard let result = object.invokeMethod(method, withArguments: arguments), context.exception == nil,
              result.isBoolean else {
            context.exception = nil
            throw DeviceEngineFailure.unavailable
        }
        return result.toBool()
    }

    private func perform(_ key: String, _ operation: String, _ id: String, _ payload: String) {
        dispatchPrecondition(condition: .onQueue(queue))
        Task {
            let value: String
            do {
                switch operation {
                case "read":
                    let data = try await read(id, payload)
                    guard data.count <= 36_000_000, let text = String(data: data, encoding: .utf8) else {
                        throw DeviceEngineFailure.unavailable
                    }
                    value = text
                case "send":
                    value = try await send(id, Data(payload.utf8)) ? "true" : "false"
                default: throw DeviceEngineFailure.unavailable
                }
            } catch {
                // Empty data rejects the private Promise. Never forward a provider error.
                value = ""
            }
            queue.async { [self] in
                if (try? invoke("answer", [key, value])) != true { failOutstanding() }
            }
        }
    }

    private func failOutstanding() {
        let outstanding = pending
        pending.removeAll()
        for reply in outstanding.values { reply.resume(throwing: DeviceEngineFailure.unavailable) }
    }

    private func finish(_ key: String, _ json: String) {
        dispatchPrecondition(condition: .onQueue(queue))
        pending.removeValue(forKey: key)?.resume(returning: Data(json.utf8))
    }

    func request(action: String, body: Data, peer: String) async throws -> Data {
        try await withCheckedThrowingContinuation { reply in
            queue.async { [self] in
                guard pending.count < 32 else {
                    reply.resume(returning: Data(#"{"status":429,"value":{}}"#.utf8))
                    return
                }
                guard body.count <= (action == "save" ? 12_400_000 : 4096) else {
                    reply.resume(returning: Data(#"{"status":413,"value":{}}"#.utf8))
                    return
                }
                guard action.utf8.count <= 48, !peer.isEmpty, peer.utf8.count <= 256,
                      let json = String(data: body, encoding: .utf8) else {
                    reply.resume(returning: Data(#"{"status":400,"value":{}}"#.utf8))
                    return
                }
                let key = UUID().uuidString
                pending[key] = reply
                if (try? invoke("request", [key, action, json, peer])) != true {
                    pending.removeValue(forKey: key)?.resume(throwing: DeviceEngineFailure.unavailable)
                }
            }
        }
    }

    func update(snapshot: Data) async throws {
        try await withCheckedThrowingContinuation { (reply: CheckedContinuation<Void, Error>) in
            queue.async { [self] in
                guard snapshot.count <= 64_000_000, let text = String(data: snapshot, encoding: .utf8),
                      (try? invoke("update", [text])) == true else {
                    reply.resume(throwing: DeviceEngineFailure.unavailable)
                    return
                }
                reply.resume()
            }
        }
    }

    func beginChange() async -> Bool {
        await withCheckedContinuation { reply in
            queue.async { [self] in reply.resume(returning: (try? invoke("beginChange")) == true) }
        }
    }

    func endChange() async {
        await withCheckedContinuation { (reply: CheckedContinuation<Void, Never>) in
            queue.async { [self] in
                _ = try? invoke("endChange")
                reply.resume()
            }
        }
    }
}
