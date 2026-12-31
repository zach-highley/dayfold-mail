import Foundation

@main enum MIMEChecks {
    static func main() throws {
        typealias Object = [String:Any]
        func object(_ input: Data) throws -> Object { try JSONSerialization.jsonObject(with: input) as! Object }
        let source = """
        From: =?UTF-8?B?VGVzdA==?= <writer@example.test>
        To: "Test, Reader" <reader@example.test>
        Cc: team@example.test, member@example.test
        Reply-To: Reply <reply@example.test>
        MIME-Version: 1.0
        Content-Type: multipart/mixed; boundary="test_mime"

        --test_mime
        Content-Type: multipart/alternative;
         boundary="alt"

        --alt
        Content-Type: text/plain; charset=utf-8
        Content-Transfer-Encoding: quoted-printable

        Plain test =E2=9C=93=
        .
        --alt
        Content-Type: text/html; charset=utf-8

        <html><head><title>Skip this</title></head><body><p hidden>Hidden</p>
        <style>body{background:url(https://style.example.test)}</style><script>secret()</script>
        <p><strong>Hello</strong> &amp; good morning</p>
        <table><tr><td style="background-color:blue;padding:12px"><a href="https://example.test/?t=1&amp;d=2">View invitation</a></td></tr></table>
        <a href="https://example.test/r"><img src="cid:missing" alt="Review"></a>
        <img src="https://example.test/p" alt="Outside"><img src="cid:picture" alt="Inside">
        <img width="1" src="https://example.test/pixel">
        <a href="javascript:void(0)">Just text</a></body></html>
        --alt--
        --test_mime
        Content-Type: image/png
        Content-ID: <picture>
        Content-Disposition: inline; filename="test.png"
        Content-Transfer-Encoding: base64

        YWJj
        --test_mime--
        """
        let mail = Data(source.replacingOccurrences(of:"\n",with:"\r\n").utf8)
        let body = try object(MessageReader.read(mail))
        // Raw markup goes only to original.js. The text and blocks stay projected.
        precondition((body["html"] as? String)?.contains("cid:picture") == true)
        precondition(body["cids"] as? [String:String] == ["picture":"2"])
        var projected = body
        projected["html"] = nil
        let result = String(decoding: try JSONSerialization.data(withJSONObject: projected), as: UTF8.self)
        precondition(body["replyTo"] as? String == "reply@example.test")
        precondition(body["to"] as? [String] == ["reader@example.test"])
        precondition((body["cc"] as? [String])?.count == 2)
        precondition(body["text"] as? String == "Plain test ✓.")
        for unexpected in ["Hidden","Skip this","secret","javascript","pixel","style.example.test"] {
            precondition(!result.contains(unexpected))
        }
        let runs = (body["blocks"] as! [Object]).flatMap { $0["runs"] as! [Object] }
        precondition(runs.contains { $0["button"] as? Bool == true && $0["href"] as? String == "https://example.test/?t=1&d=2" })
        precondition(runs.contains { $0["button"] as? Bool == true && $0["text"] as? String == "Review" })
        precondition(runs.contains { $0["image"] as? String == "part:2" })
        precondition(runs.contains { $0["image"] as? String == "https://example.test/p" })
        let file = try object(MessageReader.read(mail,part:"2"))
        precondition(file["base64"] as? String == "YWJj")
        let parts = Data(source.replacingOccurrences(of:"--test_mime--",with:
            "--test_mime\nContent-Type: application/pdf\n\nABC\n--test_mime--").utf8)
        let inventory = try object(MessageReader.read(parts))["attachments"] as! [Object]
        let unnamed = try object(MessageReader.read(parts,part:"3"))
        precondition(unnamed["name"] as? String == "Attachment 3.pdf")
        precondition(unnamed["name"] as? String == inventory.last?["name"] as? String)
        for invalid in ["", "not an address","a@example.test, b@example.test",
                        "a@example.test\r\nReply-To: b@example.test"] {
            let raw = Data("From: author@example.test\r\nReply-To: \(invalid)\r\n\r\nTEST".utf8)
            let decoded = try object(MessageReader.read(raw))
            precondition(decoded["replyTo"] == nil && decoded["to"] == nil && decoded["cc"] == nil)
        }
        for missing in ["1","1.2","7","2.1"] {
            precondition((try? MessageReader.read(mail,part:missing)) == nil)
        }
        precondition(MIMEText.decodeHeader("=?UTF-8?Q?TEST_=C3=9C?= =?utf-8?B?IQ==?=") == "TEST Ü!")
        precondition(MIMEText.recipients(["a@example.test, broken"]) == nil)
        precondition(!MIMEText.validAddress("sender@example.test\r\nBcc: other@example.test"))
        precondition(!MIMEText.validAddress("bad..user@example.test"))
        precondition(!OutgoingMessage.validHeaderID("x@z\r\nTo:"))
        let subject = String(repeating: "A lovely day ☀️ ", count: 13) + "👩‍💻!"
        let label = String(repeating:"Tëst", count: 12) + ".pdf"
        let writer = OutgoingMessage(from:"writer@example.test",to:["reader@example.test"],cc:["team@example.test"],
            bcc:["blind@example.test"],subject:subject,text:".Hello\n\nTest!",replyId:"origin",
            attachments:[.init(name:label,type:"application/pdf",base64:"YWJj")])
        let smtp = try writer.wire(sender:writer.from,parent:"original@example.test",gmail:false)
        let wire = String(decoding:smtp,as:UTF8.self)
        precondition(!wire.contains("blind@") && !wire.contains("Bcc:") && writer.recipients.count == 3)
        precondition(wire.contains("References: <original@example.test>") && wire.contains("In-Reply-To: "))
        precondition(wire.components(separatedBy:"\r\n").allSatisfy { $0.utf8.count <= 998 })
        let fields = MIMEText.fields(wire.components(separatedBy:"\r\n\r\n")[0])
        precondition(MIMEText.decodeHeader(fields["subject"]!.first!) == subject)
        let copy = try object(MessageReader.read(smtp))
        precondition((copy["attachments"] as? [Object])?.first?["name"] as? String == label)
        precondition(copy["text"] as? String == ".Hello\r\n\r\nTest!")
        let google = try writer.wire(sender:writer.from,parent:"original@example.test",gmail:true)
        precondition(String(decoding:google,as:UTF8.self).contains("Bcc: blind@example.test"))
        precondition((try? writer.wire(sender:"other@example.test",parent:"original@example.test",gmail:false)) == nil)
        precondition((try? writer.wire(sender:writer.from,parent:"bad\r\n@example.test",gmail:false)) == nil)
        print("TEST MIME text, inert HTML, inline files, button actions, thread and blind recipient boundaries passed")
    }
}
