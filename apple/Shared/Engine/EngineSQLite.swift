import Foundation
import SQLite3
import Darwin

enum DeviceEngineFailure: Error { case unavailable }

/// This object belongs exclusively to the private policy VM. SQL comes from
/// the bundled modules, and user values enter SQLite only as bound parameters.
final class EngineSQLite {
    private let directory: String
    private var handles: [String: OpaquePointer] = [:]
    private static let names = ["choices", "categories", "preferences", "delivery", "settings", "mail"]
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    init(directory: URL) throws {
        var folder = directory
        var permissions: [FileAttributeKey: Any] = [.posixPermissions: 0o700]
        #if os(iOS)
        permissions[.protectionKey] = FileProtectionType.complete
        #endif
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                attributes: permissions)
        let attributes = try FileManager.default.attributesOfItem(atPath: folder.path)
        guard attributes[.type] as? FileAttributeType == .typeDirectory else {
            throw DeviceEngineFailure.unavailable
        }
        try FileManager.default.setAttributes(permissions, ofItemAtPath: folder.path)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        // Apple sandbox roots can include /var -> /private/var. Resolve the
        // trusted parent through POSIX (Foundation can abbreviate it again).
        // The final directory and database must still be ordinary nodes.
        let parent = folder.deletingLastPathComponent().path
        guard let canonical = realpath(parent, nil) else { throw DeviceEngineFailure.unavailable }
        defer { free(canonical) }
        self.directory = String(cString: canonical) + "/" + folder.lastPathComponent
    }

    deinit {
        for db in handles.values { sqlite3_close_v2(db) }
    }

    func call(_ name: String, _ operation: String, _ sql: String, _ args: NSArray) -> NSDictionary {
        do {
            let result = try execute(name, operation, sql, args)
            return ["ok": true, "value": result]
        } catch {
            // No filenames, statements, database errors or mail cross this boundary.
            return ["ok": false]
        }
    }

    private func execute(_ name: String, _ operation: String, _ sql: String, _ args: NSArray) throws -> Any {
        let unavailable = DeviceEngineFailure.unavailable
        guard Self.names.contains(name), sql.utf8.count <= 16_384, !sql.utf8.contains(0),
              args.count <= 16 else { throw unavailable }
        if operation == "open" {
            guard handles[name] == nil else { throw unavailable }
            let file = directory + "/" + name + ".sqlite"
            let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOFOLLOW | SQLITE_OPEN_FULLMUTEX
            var handle: OpaquePointer?
            let status = sqlite3_open_v2(file, &handle, flags, nil)
            guard status == SQLITE_OK, let db = handle else {
                #if DAYFOLD_ENGINE_TEST
                print("TEST database open failed with SQLite code \(status)")
                #endif
                if let handle { sqlite3_close_v2(handle) }
                throw unavailable
            }
            handles[name] = db
            guard sqlite3_exec(db, "PRAGMA temp_store=MEMORY; PRAGMA secure_delete=ON;",
                               nil, nil, nil) == SQLITE_OK else { throw unavailable }
            return true
        }
        guard let db = handles[name] else { throw unavailable }
        switch operation {
        case "close":
            guard sqlite3_close_v2(db) == SQLITE_OK else { throw unavailable }
            handles.removeValue(forKey: name)
            return true
        case "transaction": return sqlite3_get_autocommit(db) == 0
        case "exec":
            guard args.count == 0, sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else { throw unavailable }
            return true
        case "run", "all", "get": break
        default: throw unavailable
        }
        var raw: OpaquePointer?
        let prepared = sql.withCString { text -> Bool in
            var tail: UnsafePointer<CChar>?
            return sqlite3_prepare_v2(db, text, -1, &raw, &tail) == SQLITE_OK &&
                (tail == nil || tail?.pointee == 0)
        }
        defer { if let raw { sqlite3_finalize(raw) } }
        guard prepared, let stmt = raw, Int(sqlite3_bind_parameter_count(stmt)) == args.count,
              (sqlite3_stmt_readonly(stmt) == 0) == (operation == "run") else { throw unavailable }
        for (index, value) in args.enumerated() {
            try bind(value, to: stmt, index: Int32(index + 1))
        }
        if operation == "run" {
            guard sqlite3_step(stmt) == SQLITE_DONE else { throw unavailable }
            return Int(sqlite3_changes(db))
        }
        var rows: [[String: Any]] = []
        while true {
            let status = sqlite3_step(stmt)
            if status == SQLITE_DONE { return rows }
            guard status == SQLITE_ROW else { throw unavailable }
            var row: [String: Any] = [:]
            for i in 0..<sqlite3_column_count(stmt) {
                guard let name = sqlite3_column_name(stmt, i) else { throw unavailable }
                row[String(cString: name)] = try column(stmt, index: i)
            }
            rows.append(row)
            if operation == "get" { return rows }
        }
    }

    private func bind(_ value: Any, to statement: OpaquePointer, index: Int32) throws {
        let status: Int32
        if value is NSNull {
            status = sqlite3_bind_null(statement, index)
        } else if let n = value as? NSNumber, n.doubleValue.isFinite,
                  abs(n.doubleValue) <= 9_007_199_254_740_991, Double(n.int64Value) == n.doubleValue {
            status = sqlite3_bind_int64(statement, index, n.int64Value)
        } else if let text = value as? String, let count = Int32(exactly: text.utf8.count) {
            status = text.withCString { sqlite3_bind_text(statement, index, $0, count, Self.transient) }
        } else if let blob = value as? [String: String], blob.count == 1, let base64 = blob["base64"],
                  let data = Data(base64Encoded: base64), data.count <= 8 * 1024 * 1024 {
            // A zero-length attachment must round-trip as BLOB, never NULL.
            status = data.isEmpty ? sqlite3_bind_zeroblob(statement, index, 0) : data.withUnsafeBytes {
                sqlite3_bind_blob(statement, index, $0.baseAddress, Int32(data.count), Self.transient)
            }
        } else { throw DeviceEngineFailure.unavailable }
        guard status == SQLITE_OK else { throw DeviceEngineFailure.unavailable }
    }

    private func column(_ statement: OpaquePointer, index: Int32) throws -> Any {
        switch sqlite3_column_type(statement, index) {
        case SQLITE_NULL: return NSNull()
        case SQLITE_INTEGER: return sqlite3_column_int64(statement, index)
        case SQLITE_TEXT:
            guard let bytes = sqlite3_column_text(statement, index) else { throw DeviceEngineFailure.unavailable }
            let count = Int(sqlite3_column_bytes(statement, index))
            return String(decoding: UnsafeBufferPointer(start: bytes, count: count), as: UTF8.self)
        case SQLITE_BLOB:
            let count = Int(sqlite3_column_bytes(statement, index))
            if count == 0 { return ["base64": ""] }
            guard count <= 8 * 1024 * 1024, let bytes = sqlite3_column_blob(statement, index) else {
                throw DeviceEngineFailure.unavailable
            }
            return ["base64": Data(bytes: bytes, count: count).base64EncodedString()]
        default: throw DeviceEngineFailure.unavailable
        }
    }
}
