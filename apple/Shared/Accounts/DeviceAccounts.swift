import Foundation
import SwiftUI

/// One inbox service per installation. Managed/server windows never start it.
@MainActor
final class DeviceAccounts: ObservableObject {
    static let shared = DeviceAccounts()
    private static let namespace = "DayfoldAccountContainer"
    static let active = "DayfoldHasAccounts"
    @Published private(set) var accounts: [MailAccount] = []
    @Published private(set) var failed = Set<String>()
    @Published private(set) var reconnect = Set<String>()
    @Published private(set) var partial = Set<String>()
    @Published private(set) var checked = [String:Int]()
    @Published private(set) var restored = false
    @Published private(set) var error: String?
    @Published private(set) var membership = UUID()
    /// The mailbox added most recently, until the accounts screen closes.
    @Published private(set) var added: MailAccount?
    private var mailbox: DeviceMailbox?
    private var restoring = false
    private var generation: Int?

    func local() throws -> DeviceMailbox {
        if let mailbox { return mailbox }
        let defaults = UserDefaults.standard
        let id: UUID
        if let value = defaults.string(forKey: Self.namespace) {
            guard let saved = UUID(uuidString:value) else { throw AccountProblem.locked }
            id = saved
        } else {
            guard !defaults.bool(forKey:Self.active) else { throw AccountProblem.locked }
            id = UUID()
            defaults.set(id.uuidString,forKey:Self.namespace)
        }
        let folder = try FileManager.default.url(for:.applicationSupportDirectory,in:.userDomainMask,
                                                 appropriateFor:nil,create:true)
        let store = DeviceMailbox(installation:id,parent:folder)
        mailbox = store
        return store
    }

    private func updateHealth(_ state: DeviceMailbox.State) {
        failed = state.failed
        reconnect = state.reconnect
        partial = state.partial
        checked = state.checked
    }

    private func sync(_ state: DeviceMailbox.State, accountChange: Bool) {
        generation = state.generation
        accounts = state.accounts
        updateHealth(state)
        error = nil
        restored = true
        UserDefaults.standard.set(!accounts.isEmpty,forKey:Self.active)
        if accountChange { membership = UUID() }
    }

    func restore() async {
        guard !restoring, !restored else { return }
        restoring = true
        defer { restoring = false }
        error = nil
        do { sync(try await local().restore(),accountChange:false) }
        catch { self.error = AccountProblem.unavailable.localizedDescription }
    }

    private func recoverChange() async {
        guard let mailbox else { return }
        let current = await mailbox.state
        // A changed password has the same public account fields. Even a
        // failed cache write after that commit must invalidate every view.
        if current.generation != generation && (restored || !current.accounts.isEmpty) {
            sync(current,accountChange:true)
            error = "The account changed in Keychain. Unlock this device and refresh to update saved mail."
        }
    }

    func connect(_ login: MailLogin, replacing:String?) async throws {
        do {
            let state = try await local().connect(login,replacing:replacing)
            // Set before membership changes: that change closes Settings
            // unless there is a new account to follow up.
            added = replacing == nil ? login.account : nil
            sync(state,accountChange:true)
        } catch {
            await recoverChange()
            throw error
        }
    }

    func finishAdding() { added = nil }

    func disconnect(_ account: MailAccount) async throws {
        added = nil
        do { sync(try await local().disconnect(account),accountChange:true) }
        catch {
            await recoverChange()
            throw error
        }
    }

    func refresh(force:Bool, resumed:Bool = false) async throws -> [String] {
        let root = membership
        let store = try local()
        #if os(iOS)
        let time = BackgroundTime()
        defer { time.end() }
        #endif
        let state: DeviceMailbox.State
        do { state = try await store.refresh(force:force,resumed:resumed) }
        catch {
            let current = await store.state
            if root == membership { updateHealth(current) }
            throw error
        }
        guard membership == root else { throw CancellationError() }
        updateHealth(state)
        guard state.ready, failed.count < accounts.count || !partial.isEmpty else { throw AccountProblem.read }
        error = nil
        return Array(failed)
    }

    static let retryFinished = Notification.Name("org.dayfold.mail.retryFinished")
    func notifyRetry() {
        NotificationCenter.default.post(name:Self.retryFinished,object:nil)
    }

    func releaseMessage() {
        guard let mailbox else { return }
        Task { await mailbox.clearOpenMessage() }
    }
}

#if os(iOS)
/// Lets a check already in progress finish after the app leaves the screen.
@MainActor
private final class BackgroundTime {
    private var id = UIBackgroundTaskIdentifier.invalid

    init() {
        id = UIApplication.shared.beginBackgroundTask(withName:"Check mail") { [weak self] in
            MainActor.assumeIsolated { self?.end() }
        }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
#endif
