import Foundation

struct MailSummary: Codable, Sendable {
    let checked: Int
    let rows: [MailPreview]
}

struct InboxSnapshot: Sendable {
    let data: Data
    let references: [String: Reference]
    struct Reference: Sendable, Equatable {
        let account, key, header, subject: String
    }

    private static let priorities = [
        ("C", "urgent|past due|deadline|final notice|fraud"),
        ("S", "security alert|new sign.in|account locked|unauthorized|service outage"),
        ("B", "payment (?:failed|declined|due)|billing issue|renewal failed"),
        ("P", "sponsorship|partnership inquiry|brand collaboration"),
        ("A", "please (?:reply|confirm|review|approve)|action required|decision needed"),
        ("D", "appointment reminder|flight change|meeting invitation")
    ].map { ($0.0, try! NSRegularExpression(pattern: "\\b(?:" + $0.1 + ")\\b",options:.caseInsensitive)) }

    private static func reason(_ text: String) -> String {
        let range = NSRange(location:0,length:text.utf16.count)
        return priorities.first { $0.1.firstMatch(in:text,range:range) != nil }?.0 ?? ""
    }

    init(accounts:[MailAccount], summaries:[String:MailSummary], generation:Int, failed:Set<String>, now:Int) throws {
        var refs = [String:Reference](), rows = [[String:Any]](), senders = [String]()
        var newest = 0
        let sources = accounts.map { ["id":$0.id,"address":$0.address,"provider":$0.provider.name] }
        for account in accounts {
            let id = account.id
            guard let summary = summaries[id], (0..<86400).contains(now - summary.checked) else { continue }
            if !failed.contains(id) && account.sending && now - summary.checked < 3600 { senders.append(id) }
            newest = max(newest,summary.checked)
            let headers = Dictionary(grouping: summary.rows, by: { $0.header.lowercased() })
            for row in summary.rows {
                let key = MailAccount.identifier([id,row.key])
                let header = OutgoingMessage.validHeaderID(row.header) ? row.header : ""
                let subject = MIMEText.singleLine(row.subject,limit:640)
                let snippet = MIMEText.singleLine(row.snippet,limit:640)
                let reason = Self.reason(subject + " " + snippet)
                guard refs[key] == nil, row.time > 0, row.time < 100_000_000_000,
                      (1...512).contains(row.key.utf8.count) else { throw AccountProblem.read }
                refs[key] = Reference(account: id, key: row.key, header: header, subject: subject)
                let protected = header.isEmpty || failed.contains(id) || !MIMEText.validAddress(row.sender)
                let old = row.time < now - 30*86400
                // Evidence never overrides marks, priority or failed accounts.
                // The engine separately checks settings, category and choices.
                let routine = account.provider == .google && row.promotion == true &&
                    old && now - summary.checked < 120 && !protected && reason.isEmpty &&
                    !row.unread && !row.flagged && !row.important && headers[header.lowercased()]?.count == 1
                rows.append([
                    "id":key,"account":id,"time":row.time,"name":MIMEText.singleLine(row.name,limit:640),
                    "sender":MIMEText.singleLine(row.sender,limit:640),"subject":subject,"snippet":snippet,
                    "reason":reason,"header":header,"unread":row.unread,"flagged":row.flagged,"important":row.important,
                    "priority":!reason.isEmpty,"old":old,"routine":routine,"protected":protected
                ])
            }
        }
        rows.sort { ($0["time"] as? Int ?? 0) > ($1["time"] as? Int ?? 0) }
        guard !accounts.isEmpty else { throw AccountProblem.read }
        // Even without usable previews an installed account owns its drafts.
        // The UI gets an explicit offline bit and can never infer permission
        // to send from the ability to edit a draft.
        let stamp = newest > 0 ? newest : now
        data = try JSONSerialization.data(withJSONObject:[
            "at":stamp,"indexTime":stamp,"generation":generation,"accounts":sources,
            "offline":newest == 0,"draftAccounts":accounts.filter(\.sending).map(\.id),
            "senders":senders,"richSenders":senders,"items":rows
        ] as [String:Any])
        references = refs
    }
}
