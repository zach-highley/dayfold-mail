import Foundation

/// Private to this installation. The only paths to network operations are
/// provider methods, never a URL or provider command supplied by the reader.
actor DeviceMailbox {
    struct State: Sendable {
        let accounts: [MailAccount]
        let failed: Set<String>
        let reconnect, partial: Set<String>
        let checked: [String:Int]
        let ready: Bool
        let generation: Int
    }

    private let directory: URL
    private let vault: AccountVault
    private var service: DeviceEngine?
    private var accounts: [MailAccount] = []
    private var clients: [String:DeviceProvider] = [:]
    private var recent: [String:MailSummary] = [:]
    private var failed = Set<String>()
    private var health = RefreshHealth()
    private var awaitingCheck = Set<String>()
    private var ready = false, changing = false, restored = false
    private var refreshJob: (ticket: UUID, deferred: Set<String>, task: Task<State,Error>)?
    private var latestTicket, resumeTicket: UUID?
    private var references: [String:InboxSnapshot.Reference] = [:]
    private var generation = 1
    private var lastRefresh: Date?
    private var opened: (id:String, ref:InboxSnapshot.Reference, data:Data)?
    private var readerSession = UUID()
    private var latestRead: UUID?
    private var now: Int { Int(Date().timeIntervalSince1970) }

    init(installation:UUID, parent:URL) {
        directory = parent.appendingPathComponent("Dayfold",isDirectory:true)
            .appendingPathComponent(installation.uuidString,isDirectory:true)
        vault = AccountVault(installation:installation)
    }

    private func engine() throws -> DeviceEngine {
        if let service { return service }
        let engine = try DeviceEngine(directory:directory, read:{ [weak self] id, part in
            guard let self else { throw AccountProblem.unavailable }
            return try await self.read(id,part:part)
        }, send:{ [weak self] sender, data in
            guard let self else { throw AccountProblem.unavailable }
            return try await self.submit(sender,data:data)
        })
        service = engine
        return engine
    }

    var state: State {
        State(accounts:accounts,failed:failed,reconnect:health.reconnect,partial:health.partial,
              checked:recent.mapValues(\.checked),ready:ready,generation:generation)
    }
    private var cache: URL { directory.appendingPathComponent("inbox.json") }
    private var healthFile: URL { directory.appendingPathComponent("refresh.json") }

    func restore() async throws -> State {
        if restored { return state }
        guard !changing else { throw AccountProblem.busy }
        changing = true
        defer { changing = false }
        let entries = try vault.read()
        guard entries.count <= MailAccount.maximum else { throw AccountProblem.limited }
        accounts = entries.map(\.account)
        awaitingCheck = Set(accounts.map(\.id))
        if FileManager.default.fileExists(atPath:healthFile.path) {
            health = try JSONDecoder().decode(RefreshHealth.self,from:Data(contentsOf:healthFile))
            health.retain(awaitingCheck)
            failed.formUnion(health.failed)
        }
        for entry in entries { clients[entry.account.id] = try? entry.adapter() }
        let saved = try? JSONDecoder().decode([String:MailSummary].self,from:Data(contentsOf:cache))
        for account in accounts {
            if let summary = saved?[account.id], (0..<86400).contains(now - summary.checked) {
                recent[account.id] = summary
            }
            if clients[account.id] == nil || recent[account.id] == nil { failed.insert(account.id) }
        }
        // The account list also provides ownership for offline drafts.
        // Saved previews alone never grant send access after a relaunch.
        if !accounts.isEmpty { try await publish() }
        restored = true
        return state
    }

    private func publish() async throws {
        guard !accounts.isEmpty else { ready = false; references = [:]; return }
        let snapshot = try InboxSnapshot(accounts:accounts, summaries:recent,
                    generation:generation, failed:failed.union(awaitingCheck), now:now)
        let stamp = generation
        try await engine().update(snapshot:snapshot.data)
        guard stamp == generation else { throw CancellationError() }
        references = snapshot.references
        ready = true
        if let opened, references[opened.id] != opened.ref || health.reconnect.contains(opened.ref.account) {
            self.opened = nil
        }
    }

    /// Only previews are cached. A disconnected account is excluded even if
    /// the last write was interrupted. Drafts live in the separate engine.
    private func saveSummaries() throws {
        let data = try JSONEncoder().encode(recent)
        guard data.count <= 32 * 1024 * 1024 else { throw AccountProblem.unavailable }
        var options: Data.WritingOptions = .atomic
        #if os(iOS)
        options.insert(.completeFileProtection)
        #endif
        try JSONEncoder().encode(health).write(to:healthFile,options:options)
        try data.write(to:cache,options:options)
    }

    func refresh(force:Bool, resumed:Bool = false) async throws -> State {
        guard restored && !changing, !accounts.isEmpty else { throw AccountProblem.busy }
        var target = Set(accounts.map(\.id))
        if let job = refreshJob {
            // Record resume intent before another waiter can start a narrower retry.
            if resumed { resumeTicket = job.ticket }
            let stamp = generation
            let result: State
            do { result = try await job.task.value }
            catch {
                guard resumed && !Task.isCancelled && stamp == generation else { throw error }
                result = state
            }
            try Task.checkCancellation()
            guard stamp == generation, !changing else { throw CancellationError() }
            // A scheduled read may have skipped a temporary failure. Check only
            // those skipped accounts when Get Mail arrives during that read.
            if latestTicket != job.ticket {
                if let newer = refreshJob { return try await newer.task.value }
                return state
            }
            guard force || resumed else { return result }
            target = resumeTicket == job.ticket ? health.retryable : job.deferred
            guard !target.isEmpty else { return result }
        } else if !force, !(resumed && health.interrupted), let lastRefresh,
                  (0..<120).contains(Date().timeIntervalSince(lastRefresh)) { return state }
        let ticket = UUID(), time = now
        let ids = target.filter { health.allows($0,time:time,manual:force || resumed) }
        let deferred = target.subtracting(ids).intersection(health.retryable)
        let task = Task { try await self.collect(ticket,ids:ids) }
        latestTicket = ticket
        refreshJob = (ticket,deferred,task)
        defer { if refreshJob?.ticket == ticket { refreshJob = nil } }
        return try await task.value
    }

    private func collect(_ ticket:UUID, ids:Set<String>) async throws -> State {
        try Task.checkCancellation()
        let queue = accounts.filter { ids.contains($0.id) }.compactMap { account in
            clients[account.id].map { (account.id,account.limit,$0) }
        }
        var results = [String:(RefreshHealth.Result,Int)]()
        await withTaskGroup(of:(String,RefreshHealth.Result).self) { group in
            var next = 0
            func schedule() {
                guard next < queue.count else { return }
                let (id,limit,client) = queue[next]
                next += 1
                group.addTask {
                    do { return (id,.checked(try await client.latest(limit:limit))) }
                    catch { return (id,.classify(error)) }
                }
            }
            for _ in 0..<3 { schedule() }
            while let (id,outcome) = await group.next() {
                if refreshJob?.ticket != ticket || Task.isCancelled { group.cancelAll(); return }
                results[id] = (outcome,now)
                schedule()
            }
        }
        guard refreshJob?.ticket == ticket && !changing && !Task.isCancelled else { throw CancellationError() }
        failed.formUnion(ids)
        recent = recent.filter { (0..<86400).contains(now - $0.value.checked) }
        for (id,(outcome,checked)) in results {
            health.record(outcome,id:id,time:checked)
            switch outcome {
            case let .success(rows):
                recent[id] = MailSummary(checked:checked,rows:rows)
                failed.remove(id)
                awaitingCheck.remove(id)
            case let .partial(rows):
                recent[id] = MailSummary(checked:checked,rows:rows)
            case .later, .reconnect: break
            }
        }
        try await publish()
        guard refreshJob?.ticket == ticket && !Task.isCancelled else { throw CancellationError() }
        try saveSummaries()
        lastRefresh = Date()
        return state
    }

    /// A new credential first proves it can read this exact mailbox. For
    /// SMTP the extra check authenticates and quits without submitting mail.
    func connect(_ login:MailLogin, replacing:String?) async throws -> State {
        if !restored { _ = try await restore() }
        guard !changing else { throw AccountProblem.busy }
        changing = true
        defer { changing = false }
        let account = login.account
        guard replacing != nil || MailAccount.canAdd(accounts.count) else { throw AccountProblem.limited }
        try vault.validate(account,replacing:replacing)
        let adapter: DeviceProvider, read: InboxRead
        do {
            adapter = try login.adapter()
            read = try await adapter.latest(limit:account.limit)
        } catch {
            try Task.checkCancellation()
            if error is CancellationError { throw error }
            throw AccountProblem.signIn(error,provider:account.provider)
        }
        try Task.checkCancellation()
        if account.sending, case let .standard(mail) = adapter {
            do { try await mail.verifySending() }
            catch { try Task.checkCancellation(); throw AccountProblem.send }
        }
        try Task.checkCancellation()
        return try await change(account, login:login, client:adapter, read:read, replacing:replacing)
    }

    func disconnect(_ account: MailAccount) async throws -> State {
        guard restored && !changing && accounts.contains(account) else { throw AccountProblem.busy }
        changing = true
        defer { changing = false }
        return try await change(account,login:nil,client:nil,read:nil,replacing:account.id)
    }

    private func change(_ account: MailAccount, login:MailLogin?, client:DeviceProvider?,
                        read:InboxRead?, replacing:String?) async throws -> State {
        let engine = try engine()
        guard await engine.beginChange() else { throw AccountProblem.busy }
        refreshJob?.task.cancel()
        refreshJob = nil
        lastRefresh = nil
        clearOpenMessage()
        do {
            try Task.checkCancellation()
            try vault.write(login,account:account,replacing:replacing)
        } catch {
            await engine.endChange()
            // endChange invalidates the engine, including draft ownership.
            // Restore the old accounts even if all their previews expired.
            if !accounts.isEmpty { try await publish() }
            throw error
        }
        generation += 1
        ready = false
        references = [:]
        let id = account.id
        accounts.removeAll { $0.id == id }
        if login != nil { accounts.append(account) }
        accounts.sort { $0.address < $1.address }
        clients[id] = client
        recent[id] = read.map { MailSummary(checked:now,rows:$0.rows) }
        failed.remove(id)
        health.clear(id)
        if let read, read.incomplete {
            failed.insert(id)
            health.record(.partial(read.rows),id:id,time:now)
        }
        awaitingCheck.remove(id)
        await engine.endChange()
        try await publish()
        try saveSummaries()
        return state
    }

    func request(_ action:String, data:Data, peer:String) async throws -> Data {
        let localDraft = ["save","drafts","draftFile"].contains(action)
        guard ready, !changing || localDraft else { throw AccountProblem.busy }
        let result = try await engine().request(action:action,body:data,peer:peer)
        // A successful check must explicitly clear earlier browser warnings.
        guard action == "inbox",
              var envelope = try JSONSerialization.jsonObject(with:result) as? [String:Any],
              var payload = envelope["value"] as? [String:Any] else { return result }
        payload["failedAccounts"] = Array(failed)
        payload["partialAccounts"] = Array(health.partial)
        payload["reconnectAccounts"] = Array(health.reconnect)
        envelope["value"] = payload
        return try JSONSerialization.data(withJSONObject:envelope)
    }

    func clearOpenMessage() {
        readerSession = UUID()
        latestRead = nil
        opened = nil
    }

    private func read(_ id:String, part:String) async throws -> Data {
        guard !changing, let ref = references[id], !health.reconnect.contains(ref.account),
              let client = clients[ref.account] else { throw AccountProblem.read }
        let stamp = generation, session = readerSession, ticket = UUID()
        latestRead = ticket
        if let opened, opened.id == id, opened.ref == ref {
            return try MessageReader.read(opened.data,part:part)
        }
        let raw = try await client.read(ref.key)
        // A download can outlive a background transition, snapshot or
        // sign-in change. A late result must never repopulate a closed reader.
        guard !changing, !Task.isCancelled, generation == stamp, readerSession == session,
              references[id] == ref, !health.reconnect.contains(ref.account) else { throw AccountProblem.read }
        // A failed decode must leave Try again free to request a fresh copy.
        let result = try MessageReader.read(raw,part:part)
        try Task.checkCancellation()
        if latestRead == ticket { opened = (id,ref,raw) }
        return result
    }

    private func submit(_ id:String, data:Data) async throws -> Bool {
        // A claimed send blocks engine.beginChange until completion. A
        // parallel sign-in check can't change this account underneath it.
        guard let account = accounts.first(where:{ $0.id == id }), account.sending,
              !failed.contains(id), !awaitingCheck.contains(id), let summary = recent[id],
              (0..<3600).contains(now - summary.checked),
              let client = clients[id] else { throw AccountProblem.send }
        let body = try JSONDecoder().decode(OutgoingMessage.self,from:data)
        let parent = body.replyId.flatMap { references[$0] }
        if let parent {
            guard parent.account == account.id, !parent.header.isEmpty,
                  body.subject == parent.subject || body.subject == "Re: " + parent.subject else { throw AccountProblem.send }
        }
        let message = try body.wire(sender:account.address,parent:parent?.header,gmail:account.provider == .google)
        return try await client.send(message,recipients:body.recipients,parent:parent?.key)
    }
}
