import Foundation
@preconcurrency import Network
import Security

/// Short-lived, cookie-free, single-request TLS connections to validated addresses.
/// There is no URL loading session, HTTP authentication, redirect or cache layer.
@MainActor
final class PictureLoader {
    private static let processing: OperationQueue = {
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 2
        queue.qualityOfService = .userInitiated
        return queue
    }()

    private let urls: [URL?]
    private var next = 0
    private var pending = Set<Int>()
    private var sockets = [Int: NWConnection]()
    private var buffers = [Int: Data]()
    private var result: [String]
    private var completion: (([String]) -> Void)?

    init(addresses: [String], origin: ServerOrigin) {
        urls = addresses.prefix(8).map { raw in
            guard let url = BrowserAddress(raw, server: origin).destination,
                  url.scheme?.lowercased() == "https" else { return nil }
            return url
        }
        result = Array(repeating: "", count: urls.count)
    }

    func run(_ reply: @escaping ([String]) -> Void) {
        completion = reply
        DispatchQueue.main.asyncAfter(deadline: .now() + 12) { [weak self] in self?.stop() }
        advance()
    }

    func stop() {
        let reply = completion
        completion = nil
        pending.removeAll()
        for socket in sockets.values { socket.cancel() }
        sockets.removeAll()
        buffers.removeAll()
        reply?(result)
    }

    private func advance() {
        guard completion != nil else { return }
        while pending.count < 2 && next < urls.count {
            let index = next
            next += 1
            guard let url = urls[index], let host = url.host else { continue }
            pending.insert(index)
            DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in self?.finish(index) }
            Self.processing.addOperation { [weak self] in
                let address = BrowserNetwork.publicAddress(host)
                DispatchQueue.main.async { [weak self] in
                    self?.connect(index, host: host, bytes: address)
                }
            }
        }
        if pending.isEmpty { stop() }
    }

    private func finish(_ index: Int, data: Data? = nil) {
        guard pending.remove(index) != nil else { return }
        sockets.removeValue(forKey: index)?.cancel()
        buffers.removeValue(forKey: index)
        result[index] = data?.base64EncodedString() ?? ""
        advance()
    }

    private func connect(_ index: Int, host: String, bytes: [UInt8]?) {
        guard pending.contains(index) else { return }
        guard let bytes, BrowserNetwork.isPublic(bytes) else { return finish(index) }
        let endpoint: NWEndpoint.Host
        if let ip = IPv4Address(Data(bytes)) { endpoint = .ipv4(ip) }
        else if let ip = IPv6Address(Data(bytes)) { endpoint = .ipv6(ip) }
        else { return finish(index) }

        // Pin the numeric destination. Security.framework still checks the real
        // HTTPS hostname and the system certificate chain. No client identity.
        let tls = NWProtocolTLS.Options()
        let options = tls.securityProtocolOptions
        sec_protocol_options_set_tls_server_name(options, host)
        sec_protocol_options_set_min_tls_protocol_version(options, .TLSv12)
        sec_protocol_options_set_peer_authentication_required(options, true)
        sec_protocol_options_set_tls_tickets_enabled(options, false)
        sec_protocol_options_set_tls_resumption_enabled(options, false)
        sec_protocol_options_set_challenge_block(options, { _, complete in complete(nil) }, .main)
        let parameters = NWParameters(tls: tls, tcp: NWProtocolTCP.Options())
        let socket = NWConnection(host: endpoint, port: .https, using: parameters)
        sockets[index] = socket
        socket.stateUpdateHandler = { [weak self] state in
            Task { @MainActor [weak self] in self?.updated(index, state) }
        }
        socket.start(queue: .main)
    }

    private func updated(_ index: Int, _ state: NWConnection.State) {
        guard pending.contains(index), let socket = sockets[index] else { return }
        switch state {
        case .ready:
            guard let url = urls[index], let request = PictureData.request(url) else { return finish(index) }
            socket.send(content: request, completion: .contentProcessed { [weak self] error in
                Task { @MainActor [weak self] in
                    if error != nil { self?.finish(index) }
                    else { self?.read(index) }
                }
            })
        case .failed, .waiting: finish(index)
        default: break
        }
    }

    private func read(_ index: Int) {
        sockets[index]?.receive(minimumIncompleteLength: 1, maximumLength: 65536) {
            [weak self] data, _, complete, error in
            Task { @MainActor [weak self] in
                self?.received(index, data: data, complete: complete, error: error)
            }
        }
    }

    private func received(_ index: Int, data: Data?, complete: Bool, error: NWError?) {
        guard pending.contains(index), sockets[index] != nil else { return }
        guard error == nil, (buffers[index]?.count ?? 0) + (data?.count ?? 0) <= PictureData.wireLimit else {
            return finish(index)
        }
        if let data { buffers[index, default: Data()].append(data) }
        if !complete {
            guard data?.isEmpty == false else { return finish(index) }
            return read(index)
        }
        sockets.removeValue(forKey: index)?.cancel()
        guard let buffer = buffers.removeValue(forKey: index) else { return finish(index) }
        Self.processing.addOperation { [weak self] in
            let output = autoreleasepool { PictureData.decode(buffer) }
            DispatchQueue.main.async { [weak self] in self?.finish(index, data: output) }
        }
    }
}
