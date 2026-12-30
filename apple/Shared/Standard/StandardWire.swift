import Foundation
import Security

enum StandardFailure: Error {
    case invalid, unavailable, refused, authentication, malformed, limit, cancelled
}

// Each operation gets its own ephemeral stream. The only concurrent access
// is cancellation, which cancels the task and the owning URLSession.
protocol StandardTransport: Sendable {
    func startTLS()
    func read(timeout: TimeInterval) async throws -> Data
    func write(_ bytes: Data, timeout: TimeInterval) async throws
    func cancel()
}

final class AppleMailTransport: StandardTransport {
    private let session: URLSession
    private let task: URLSessionStreamTask

    init(host: String, port: Int) {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.httpShouldSetCookies = false
        config.tlsMinimumSupportedProtocolVersion = .TLSv12
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 100
        // Use the host name and Apple's default trust handling. There is no
        // trust override, client certificate or credential challenge delegate.
        let session = URLSession(configuration: config)
        self.session = session
        task = session.streamTask(withHostName: host, port: port)
        task.resume()
    }

    func startTLS() {
        task.startSecureConnection()
    }

    func read(timeout: TimeInterval) async throws -> Data {
        try await withCheckedThrowingContinuation { continuation in
            task.readData(ofMinLength: 1, maxLength: 65_536, timeout: timeout) { bytes, _, error in
                guard error == nil, let bytes, !bytes.isEmpty else {
                    return continuation.resume(throwing: StandardFailure.unavailable)
                }
                continuation.resume(returning: bytes)
            }
        }
    }

    func write(_ bytes: Data, timeout: TimeInterval) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            task.write(bytes, timeout: timeout) { error in
                if error == nil { continuation.resume() }
                else { continuation.resume(throwing: StandardFailure.unavailable) }
            }
        }
    }

    func cancel() {
        task.cancel()
        session.invalidateAndCancel()
    }
}

// Single consumer. Response lines and counted literals share a buffer, so
// CRLF, braces and apparent tagged replies inside a literal stay data.
final class StandardWire {
    static let maxMessage = 25 * 1024 * 1024
    private let stream: any StandardTransport
    private let deadline = ContinuousClock.now + .seconds(100)
    private var buffer = Data()
    private var remaining = maxMessage + 2 * 1024 * 1024
    private static let crlf = Data([13, 10])

    init(_ stream: any StandardTransport) {
        self.stream = stream
    }

    func startTLS() throws {
        guard buffer.isEmpty else { throw StandardFailure.malformed }
        stream.startTLS()
    }

    private func timeout() throws -> TimeInterval {
        if Task.isCancelled { throw StandardFailure.cancelled }
        let remaining = ContinuousClock.now.duration(to: deadline).components
        let seconds = Double(remaining.seconds) + Double(remaining.attoseconds) / 1e18
        guard seconds > 0 else { throw StandardFailure.unavailable }
        return min(20, seconds)
    }

    func write(_ data: Data) async throws {
        try await stream.write(data, timeout: timeout())
    }

    func command(_ text: String) async throws {
        guard !text.utf8.contains(where: { $0 < 32 || $0 == 127 }) else { throw StandardFailure.invalid }
        try await write(Data((text + "\r\n").utf8))
    }

    private func refill() async throws {
        let bytes = try await stream.read(timeout: timeout())
        guard !bytes.isEmpty, bytes.count <= remaining else { throw StandardFailure.limit }
        remaining -= bytes.count
        buffer.append(bytes)
    }

    func line(limit: Int = 8192) async throws -> String {
        while true {
            if let end = buffer.range(of: Self.crlf) {
                let bytes = buffer[..<end.lowerBound]
                guard bytes.count <= limit,
                      !bytes.contains(where: { $0 < 32 && $0 != 9 || $0 == 127 }),
                      let result = String(data: bytes, encoding: .utf8) else { throw StandardFailure.malformed }
                buffer.removeSubrange(..<end.upperBound)
                return result
            }
            guard buffer.count <= limit + 1 else { throw StandardFailure.limit }
            try await refill()
        }
    }

    func literal(_ size: Int) async throws -> Data {
        guard (0...Self.maxMessage).contains(size) else { throw StandardFailure.limit }
        var bytes = Data()
        bytes.reserveCapacity(size)
        while bytes.count < size {
            if buffer.isEmpty { try await refill() }
            let count = min(buffer.count, size - bytes.count)
            bytes.append(buffer.prefix(count))
            buffer.removeFirst(count)
        }
        return bytes
    }
}
