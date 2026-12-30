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
    @Published private(set) var restored = false
    @Published private(set) var error: String?
    @Published private(set) var membership = UUID()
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

    private func sync(_ state: DeviceMailbox.State, accountChange: Bool) {
        generation = state.generation
        accounts = state.accounts
        failed = state.failed
        reconnect = state.reconnect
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
        do { sync(try await local().connect(login,replacing:replacing),accountChange:true) }
        catch {
            await recoverChange()
            throw error
        }
    }

    func disconnect(_ account: MailAccount) async throws {
        do { sync(try await local().disconnect(account),accountChange:true) }
        catch {
            await recoverChange()
            throw error
        }
    }

    func refresh(force:Bool) async throws -> [String] {
        let root = membership
        let store = try local()
        let state: DeviceMailbox.State
        do { state = try await store.refresh(force:force) }
        catch {
            let current = await store.state
            if root == membership { failed = current.failed; reconnect = current.reconnect }
            throw error
        }
        guard membership == root else { throw CancellationError() }
        failed = state.failed
        reconnect = state.reconnect
        guard state.ready, failed.count < accounts.count else { throw AccountProblem.read }
        error = nil
        return Array(failed)
    }

    func releaseMessage() {
        guard let mailbox else { return }
        Task { await mailbox.clearOpenMessage() }
    }
}
