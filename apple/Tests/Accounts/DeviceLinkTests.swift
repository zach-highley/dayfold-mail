import Foundation

/// TEST. Compile with Shared/ServerOrigin.swift and Shared/Accounts/DeviceLink.swift.
@main
struct DeviceLinkTests {
    static func main() {
        let prefix = "dayfold://connect?server="
        let host = "mail.example.test"
        let encoded = "https%3A%2F%2F" + host
        let accepted: [(String, String)] = [
            ("https://" + host, encoded),
            ("https://" + host + ":8443", encoded + "%3A8443"),
            ("https://192.0.2.42", "https%3A%2F%2F192.0.2.42"),
            ("https://[::1]", "https%3A%2F%2F%5B%3A%3A1%5D")
        ]
        for (address, token) in accepted {
            let origin = ServerOrigin(address)!
            let link = URL(string: prefix + token)!
            precondition(DeviceLink.parse(link) == origin)
            let shared = DeviceLink.share(origin)!
            precondition(shared.absoluteString == address + "/connect")
            precondition(DeviceLink.parse(shared) == nil)
        }
        let root = ServerOrigin("HTTPS://MAIL.EXAMPLE.TEST:443/")!
        precondition(DeviceLink.share(root)?.absoluteString == "https://mail.example.test/connect")
        let denied: [String] = [
            prefix, "dayfold://connect", "dayfold://connect/?server=" + encoded,
            "dayfold://other?server=" + encoded, "dayfold://person@connect?server=" + encoded,
            "https://connect?server=" + encoded, "dayfold://connect?Server=" + encoded,
            prefix + encoded + "&server=" + encoded, prefix + encoded + "&next=mail",
            prefix + encoded + "#next", prefix + encoded + "%2F", prefix + encoded + "%3A443",
            prefix + encoded + "%3A0", prefix + encoded + "%3A65536", prefix + encoded + "%3A0123",
            prefix + encoded + "%2Fconnect", prefix + encoded + "%3Faccount%3DTEST",
            prefix + encoded + "%40other.test", prefix + encoded + "%23copy",
            prefix + encoded + "%0A", prefix + encoded + ".", prefix + "https://" + host,
            prefix + "https%3a%2f%2f" + host, prefix + "https%3A%2F%2F%6Dail.example.test",
            prefix + "https%3A%2F%2FMAIL.example.test", prefix + "https%253A%252F%252F" + host,
            prefix + "https%3A%2F%2Fuser%3ATEST%40" + host, prefix + "file%3A%2F%2F" + host,
            prefix + "http%3A%2F%2Flocalhost", prefix + "http%3A%2F%2F" + host,
            prefix + "https%3A%2F%2F127.1", prefix + "https%3A%2F%2F0177.0.0.1",
            prefix + "https%3A%2F%2F0x7f000001", prefix + "https%3A%2F%2Fmail.123"
        ]
        for raw in denied {
            if let url = URL(string: raw) { precondition(DeviceLink.parse(url) == nil) }
        }
        for address in ["https://mail.example.test.", "https://127.1", "http://127.0.0.1:8811"] {
            if let origin = ServerOrigin(address) { precondition(DeviceLink.share(origin) == nil) }
        }
        print("TEST one-tap server setup and canonical HTTPS sharing passed")
    }
}
