import Foundation
import Vision

@main enum RefreshTests {
    static func main() throws {
        let now = 2_000_000_000
        let account = try MailAccount.standard(.imap,email:"owner@example.org",login:"",
            incoming:"imap.example.org",outgoing:"smtp.example.org",port:465,sending:true)
        let id = account.id
        var health = RefreshHealth()
        precondition(health.allows(id,time:now,manual:false))
        for (index,delay) in [120,240,480,960,1920,3600,3600].enumerated() {
            let time = now + 4000*index
            health.record(.classify(StandardFailure.unavailable),id:id,time:time)
            precondition(!health.allows(id,time:time+delay-1,manual:false))
            precondition(health.allows(id,time:time+delay,manual:false))
            precondition(health.allows(id,time:time+1,manual:true))
            precondition(health.interrupted)
        }
        for failure in [StandardFailure.authentication as Error, GoogleMailError.reconnect] {
            health.record(.classify(failure),id:id,time:now)
            health = try JSONDecoder().decode(RefreshHealth.self,from:JSONEncoder().encode(health))
            precondition(!health.allows(id,time:now+100_000,manual:true))
            precondition(!health.allows(id,time:now+100_000,manual:false))
            precondition(health.reconnect == [id] && !health.interrupted)
            health.clear(id)
            precondition(health.reconnect.isEmpty)
        }
        health.record(.later,id:id,time:now)
        health.record(.success([]),id:id,time:now)
        precondition(health.allows(id,time:now,manual:false) && !health.interrupted)
        for (age,failed) in [(90000,false),(3600,false),(25,true),(10,false)] {
            let info = try InboxSnapshot(accounts:[account],summaries:[id:MailSummary(checked:now-age,rows:[])],
                generation:3,failed:failed ? [id] : [],now:now)
            let payload = try JSONSerialization.jsonObject(with:info.data) as! [String:Any]
            precondition(payload["draftAccounts"] as? [String] == [id])
            precondition(payload["senders"] as? [String] == (failed || age >= 3600 ? [] : [id]))
            precondition(payload["offline"] as? Bool == (age >= 86400))
        }
        precondition(AccountChoice(account:account) == .email)
        for (key, valid) in [("", false), ("1", true), (String(repeating:"a", count:512), true),
                             (String(repeating:"é", count:257), false)] {
            let row = MailPreview(key:key,time:now-10,name:"TEST",sender:"test@example.org",subject:"TEST",
                                  snippet:"",header:"test@example.org",unread:false,flagged:false,important:false)
            do {
                let summary = MailSummary(checked:now,rows:[row])
                let info = try InboxSnapshot(accounts:[account],summaries:[id:summary],generation:1,failed:[],now:now)
                precondition(valid && info.references.values.first?.key == key)
            } catch AccountProblem.read {
                precondition(!valid)
            }
        }
        let custom = try MailAccount.standard(.imap,email:"test@example.org",login:"different",
            incoming:"imap.fastmail.com",outgoing:"smtp.fastmail.com",port:587,sending:true)
        precondition(AccountChoice(account:custom) == .email)
        precondition(SetupCode(.device) == nil)
        let demo = ServerOrigin("https://mail.example.org:8443")!
        let code = SetupCode(demo)!
        let barcode = VNDetectBarcodesRequest()
        barcode.symbologies = [.qr]
        try VNImageRequestHandler(cgImage:code.symbol!).perform([barcode])
        precondition(barcode.results?.first?.payloadStringValue == demo.authority + "/connect")
        print("TEST native camera code contains only the public setup URL")
        print("TEST mail retry intervals, refused authorization, draft ownership and sender checks passed")
    }
}
