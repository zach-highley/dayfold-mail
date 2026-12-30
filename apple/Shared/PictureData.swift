import Foundation
import ImageIO
import UniformTypeIdentifiers

/// A single anonymous HTTP/1.1 response, never a redirect or challenge.
enum PictureData {
    static let bodyLimit = 1_048_576
    static let wireLimit = bodyLimit + 16_384
    static let outputLimit = 524_288
    private static let formats = ["image/jpeg": UTType.jpeg, "image/png": .png, "image/gif": .gif, "image/webp": .webP]

    static func request(_ url: URL) -> Data? {
        guard url.scheme?.lowercased() == "https", let host = url.host,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        var path = parts.percentEncodedPath
        if path.isEmpty { path = "/" }
        if let query = parts.percentEncodedQuery { path += "?" + query }
        guard path.hasPrefix("/"), path.utf8.allSatisfy({ (33...126).contains($0) }) else { return nil }
        let lines = ["GET \(path) HTTP/1.1", "Host: \(host)", "Accept: image/jpeg,image/png,image/webp,image/gif",
                     "Accept-Encoding: identity", "Cache-Control: no-store", "Connection: close", "", ""]
        return lines.joined(separator: "\r\n").data(using: .ascii)
    }

    static func decode(_ wire: Data) -> Data? {
        guard wire.count <= wireLimit,
              let boundary = wire.range(of: Data([13,10,13,10])), boundary.lowerBound <= 16384,
              let header = String(data: wire[..<boundary.lowerBound], encoding: .ascii) else { return nil }
        let lines = header.components(separatedBy: "\r\n")
        let status = (lines.first ?? "").split(separator: " ")
        guard status.count >= 2, ["HTTP/1.0", "HTTP/1.1"].contains(status[0]), status[1] == "200" else { return nil }
        var fields: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":"), !line.contains("\n"), !line.contains("\r") else { return nil }
            let key = line[..<colon].lowercased()
            guard key.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else { return nil }
            if ["content-length", "content-type", "transfer-encoding", "content-encoding"].contains(key) {
                guard fields[key] == nil else { return nil }
                fields[key] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces).lowercased()
            }
        }
        guard let mime = fields["content-type"]?.components(separatedBy: ";").first,
              let type = formats[mime], fields["content-encoding"] ?? "identity" == "identity" else { return nil }
        let body = wire[boundary.upperBound...]
        let data: Data
        if let coding = fields["transfer-encoding"] {
            guard coding == "chunked", fields["content-length"] == nil,
                  let decoded = unchunk(body) else { return nil }
            data = decoded
        } else {
            if let length = fields["content-length"], Int(length) != body.count { return nil }
            data = Data(body)
        }
        return clean(data, type: type)
    }

    private static func unchunk(_ body: Data) -> Data? {
        let newline = Data([13,10])
        var rest = body, decoded = Data()
        for _ in 0..<512 {
            guard let end = rest.range(of: newline, in: rest.startIndex..<min(rest.endIndex, rest.startIndex + 10)),
                  let line = String(data: rest[..<end.lowerBound], encoding: .ascii),
                  line.allSatisfy({ $0.isHexDigit }), let size = Int(line, radix: 16),
                  size <= bodyLimit - decoded.count else { return nil }
            rest = rest[end.upperBound...]
            if size == 0 { return rest == newline ? decoded : nil }
            guard rest.count >= size + 2, rest.dropFirst(size).starts(with: newline) else { return nil }
            decoded.append(rest.prefix(size))
            rest = rest.dropFirst(size + 2)
        }
        return nil
    }

    private static func matches(_ data: Data, _ type: UTType) -> Bool {
        if type == .jpeg { return data.starts(with: [0xff, 0xd8, 0xff]) }
        if type == .png { return data.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]) }
        if type == .gif { return data.starts(with: "GIF87a".utf8) || data.starts(with: "GIF89a".utf8) }
        return type == .webP && data.starts(with: "RIFF".utf8) && data.dropFirst(8).starts(with: "WEBP".utf8)
    }

    /// Decode just the first frame and redraw into a new sRGB bitmap without metadata.
    private static func clean(_ data: Data, type: UTType) -> Data? {
        guard data.count <= bodyLimit, matches(data, type),
              let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              CGImageSourceGetType(source) as String? == type.identifier,
              CGImageSourceGetStatus(source) == .statusComplete,
              let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = info[kCGImagePropertyPixelWidth] as? Int, let h = info[kCGImagePropertyPixelHeight] as? Int,
              (3...8192).contains(w), (3...8192).contains(h), w*h <= 8_000_000,
              let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 1024]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              image.width <= 1024, image.height <= 1024 else { return nil }
        for edge in [1024, 320] {
            let ratio = min(1.0, Double(edge) / Double(max(image.width, image.height)))
            let width = max(1, Int(Double(image.width) * ratio)), height = max(1, Int(Double(image.height) * ratio))
            guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                          space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            let output = NSMutableData()
            guard let bitmap = context.makeImage(),
                  let dst = CGImageDestinationCreateWithData(output, UTType.png.identifier as CFString, 1, nil)
            else { return nil }
            CGImageDestinationAddImage(dst, bitmap, nil)
            if CGImageDestinationFinalize(dst), output.length <= outputLimit { return output as Data }
        }
        return nil
    }
}
