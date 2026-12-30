import Foundation

func previewChecks() throws {
    func snippet(_ fields: String, _ text: String) throws -> String {
        let header = "Message-ID: <test@@example.test>\r\n" + fields + "\r\n\r\n"
        let reply = StandardFetch(uid: 12, flags: [], date: "12-Dec-2026 03:04:05 +0000",
                                  header: Data(header.utf8), text: Data(text.utf8), raw: nil)
        let preview = try reply.preview(validity: 99)
        try ensure(preview.header.isEmpty)
        return preview.snippet
    }
    let qp = "Content-Transfer-Encoding: Quoted-Printable"
    try ensure(try snippet(qp, "TEST=20green=\r\n=20caf=C3=a9=0D=0A=3D=E") == "TEST green café =")
    try ensure(try snippet(qp, "TEST=\n=20cut=E2=82") == "TEST cut")
    try ensure(try snippet(qp, "TEST=+2") == "")
    try ensure(try snippet(qp + "\r\nContent-Type: text/plain; charset=iso-8859-1", "caf=E9") == "café")
    try ensure(try snippet(qp + "\r\nContent-Disposition: attachment", "TEST") == "")
    let parts = "--TEST\r\nContent-Disposition: attachment\r\n\r\nskip\r\n" +
        "--TEST\r\nContent-Type: text/plain; charset=UTF-8\r\n" + qp + "\r\n\r\nTEST=20preview\r\n--TEST--"
    let contentType = "Content-Type: multipart/mixed;\r\n boundary = \"TEST\""
    try ensure(try snippet(contentType, parts) == "TEST preview")
}
