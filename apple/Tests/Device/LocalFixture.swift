// Compiled only in the isolated TEST copy. No credentials or network.
extension DeviceMailbox {
    func loadFixture() async throws {
        guard Bundle.main.bundleIdentifier?.hasPrefix("org.dayfold.mail.TESTLocal.t") == true else {
            throw AccountProblem.invalid
        }
        let a = try MailAccount.google("alex@example.test", sending:true)
        accounts = [a]
        let invitation = MailPreview(key:"11",time:now-60,name:"River Studio",sender:"lee@example.test",
            subject:"An invitation for Friday",snippet:"Join us on the terrace at seven.",
            header:"test11@example.test",unread:true,flagged:false,important:false)
        let receipt = MailPreview(key:"10",time:now-3700,name:"Blue Line",sender:"travel@example.test",
            subject:"Your train to London",snippet:"Booking confirmation · London, March 22",
            header:"test10@example.test",unread:false,flagged:false,important:false)
        recent[a.id] = MailSummary(checked:now,rows:[invitation,receipt])
        service = try DeviceEngine(directory:directory,read:{ _, _ in
            let html = "<p>Hello Alex,</p><p>Join us on the terrace at seven.</p><a class='button' href='https://example.test/plan'>See the plan</a>"
            return try MessageReader.read(Data(("From: Lee <lee@example.test>\r\nTo: alex@example.test\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n"+html).utf8))
        },send:{ _,_ in throw AccountProblem.send })
        try await publish()
    }
}
