import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Offline TEST fixtures. Never resolves a web address or makes a network request.
@main
struct PictureTests {
    static func image(_ width: Int, _ height: Int) -> Data {
        let bitmap = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                space: CGColorSpaceCreateDeviceRGB(),
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        bitmap.setFillColor(red: 0.3, green: 0.6, blue: 0.8, alpha: 1)
        bitmap.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let bytes = NSMutableData()
        let output = CGImageDestinationCreateWithData(bytes, UTType.png.identifier as CFString, 1, nil)!
        let metadata = [kCGImagePropertyPNGDictionary: [kCGImagePropertyPNGAuthor: "TEST private metadata"]]
        CGImageDestinationAddImage(output, bitmap.makeImage()!, metadata as CFDictionary)
        precondition(CGImageDestinationFinalize(output))
        return bytes as Data
    }

    @MainActor
    static func main() {
        let url = URL(string: "https://pictures.invalid/path%20one?p=2#private")!
        let request = String(data: PictureData.request(url)!, encoding: .ascii)!
        precondition(request.hasPrefix("GET /path%20one?p=2 HTTP/1.1\r\nHost: pictures.invalid\r\n"))
        for header in ["Referer", "Cookie", "Origin", "Authorization", "User-Agent", "#private"] {
            precondition(!request.contains(header))
        }
        precondition(PictureData.request(URL(string: "http://pictures.invalid/")!) == nil)
        let origin = ServerOrigin("https://my.mail.company.com")!
        let dotted = ServerOrigin("https://my.mail.company.com.")!
        precondition(BrowserAddress(origin.authority, server: dotted).destination == nil)
        let invalid = ["https://127.0.0.1/file", origin.authority + "/file", "http://www.apple.com/",
                       "https://host.internal/file", "https://user:pass@www.apple.com/"]
        let loader = PictureLoader(addresses: invalid, origin: origin)
        var denied = false
        loader.run { denied = $0.count == invalid.count && $0.allSatisfy(\.isEmpty) }
        precondition(denied)

        func reply(_ data: Data, status: Int = 200, type: String = "image/png", extra: String = "") -> Data {
            Data("HTTP/1.1 \(status) TEST\r\nContent-Type: \(type)\r\n\(extra)\r\n".utf8) + data
        }
        let sample = image(1200, 72)
        let clean = PictureData.decode(reply(sample, extra: "Content-Length: \(sample.count)\r\n"))!
        precondition(!clean.isEmpty && clean.count <= PictureData.outputLimit)
        precondition(clean.range(of: Data("TEST private metadata".utf8)) == nil)
        let source = CGImageSourceCreateWithData(clean as CFData, nil)!
        precondition(CGImageSourceCreateImageAtIndex(source, 0, nil)!.width <= 1024)
        let chunk = Data("\(String(sample.count, radix: 16))\r\n".utf8) + sample + Data("\r\n0\r\n\r\n".utf8)
        precondition(PictureData.decode(reply(chunk, extra: "Transfer-Encoding: chunked\r\n")) != nil)
        for status in [301, 302, 307, 401, 407, 500] {
            precondition(PictureData.decode(reply(sample, status: status)) == nil)
        }
        for extra in ["Content-Length: 1\r\n", "Transfer-Encoding: chunked\r\n", "Content-Encoding: gzip\r\n",
                      "Content-Type: image/png\r\n", "Content-Length: 0\r\nTransfer-Encoding: chunked\r\n"] {
            precondition(PictureData.decode(reply(sample, extra: extra)) == nil)
        }
        for invalid in [reply(sample, type: "image/jpeg"), reply(sample, type: "image/svg+xml"),
                        reply(Data("<svg />".utf8)), reply(image(1,1)), reply(image(8193,4)),
                        reply(Data(repeating:0,count:PictureData.wireLimit))] {
            precondition(PictureData.decode(invalid) == nil)
        }
        print("TEST picture policy, HTTP framing, rejection, size limits and raster re-encoding passed")
    }
}
