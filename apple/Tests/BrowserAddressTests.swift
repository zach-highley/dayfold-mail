import Foundation

/// Inert parsing and address-classification tests. Never resolve a host or open a browser.
@main
struct BrowserAddressTests {
    static func main() {
        let origin = ServerOrigin("https://my.mail.company.com:8443")!
        func good(_ text: String) -> Bool {
            let link = BrowserAddress(text, server: origin)
            precondition(link.text == text)
            return link.destination != nil
        }
        for link in ["https://www.apple.com", "https://www.apple.com:443/path?email=a%40b.com#header",
                     "HTTP://WWW.APPLE.COM:80/item%20one", "https://foo-1.apple.com/東京"] {
            precondition(good(link), "TEST public web address failed")
        }
        for link in [
            "/#connections", "https://my.mail.company.com/#connections", "https://my.mail.company.com:8443/",
            "https://user:secret@www.apple.com", "https://@www.apple.com", "https://www.apple.com@localhost",
            "https://www.apple.com:0080/", "https://www.apple.com:8123/", "https://www.apple.com:0/",
            "http:///wrong.com", "https:wrong.com", "//www.apple.com", "file:///tmp/TEST",
            "javascript:alert(1)", "data:text/plain,test", "about:blank", "blob:https://www.apple.com/id",
            "https://127.0.0.1", "https://10.1.2.3", "https://2130706433", "https://0x7f000001/",
            "https://[::1]", "https://[::ffff:127.0.0.1]", "https://localhost.", "https://printer.local",
            "https://mail.internal", "https://vault.intranet", "https://mail.ts.net/", "https://mail.localhost",
            "https://a..com", "https://-a.com", "https://a-.com", "https://a_1.com", "https://a.c",
            "https://xn--invalid.com", "https://höst.com", "https://%77ww.apple.com",
            "https://www.apple.com/\u{202e}x", "https://www.apple.com/%E2%80%AE",
            "https://www.apple.com/\n", "https://www.apple.com/%0D%0A", "https://www.apple.com/%00",
            "https://www.apple.com/\\x", "https://www.apple.com/%5C", "https://www.apple.com/%xx",
            "https://www.apple.com/" + String(repeating: "a", count: 8192)
        ] { precondition(!good(link), "TEST restricted address passed") }
        let prefix: [UInt8] = [0, 0x64, 0xff, 0x9b] + Array(repeating: 0, count: 8)
        let safe: [UInt8] = [1, 1, 1, 1]
        precondition(BrowserNetwork.isPublic(safe))
        precondition(BrowserNetwork.isPublic(prefix + safe))
        precondition(BrowserNetwork.isPublic([0x26, 0x06] + Array(repeating: 0, count: 14)))
        let blocked: [[UInt8]] = [[0,0,0,0], [10,1,2,3], [127,0,0,1], [100,100,100,100], [169,254,169,254],
                                  [172,30,5,3], [192,168,1,3], [198,19,2,1], [203,0,113,5], [224,0,0,1]]
        for bytes in blocked {
            precondition(!BrowserNetwork.isPublic(bytes) && !BrowserNetwork.isPublic(prefix + bytes))
        }
        for prefix: [UInt8] in [[0xfc,0], [0xfe,0x80], [0,0], [0x20,1,13,184], [0x20,2], [0x3f,0xff]] {
            precondition(!BrowserNetwork.isPublic(prefix + Array(repeating: 0, count: 16 - prefix.count)))
        }
        print("TEST browser address policy and public-network classification passed")
    }
}
