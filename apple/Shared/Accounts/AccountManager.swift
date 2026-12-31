import SwiftUI

private struct NewAccount: Hashable {
    let choice: AccountChoice
    var sending = false
    var immediate = false
}

struct AccountManager: View {
    @ObservedObject var device: DeviceAccounts
    let useServer: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var removing: MailAccount?
    @State private var error = ""
    @State private var busy = false
    @State private var path = NavigationPath()

    var body: some View {
        NavigationStack(path:$path) {
            List {
                if let added = device.added { next(added) }
                if let issue = device.error {
                    Section { Label(issue,systemImage:"exclamationmark.triangle") }
                }
                if !device.accounts.isEmpty {
                    Section {
                        ForEach(device.accounts) { account in
                            NavigationLink {
                                details(account)
                            } label: {
                                HStack(spacing:12) {
                                    AccountChoice(account:account).mark
                                    VStack(alignment:.leading,spacing:4) {
                                        Text(account.address).privacySensitive()
                                        if device.reconnect.contains(account.id) {
                                            Text("Sign in again").font(.caption).foregroundStyle(.orange)
                                        } else if device.failed.contains(account.id) {
                                            Text("Check connection").font(.caption).foregroundStyle(.orange)
                                        } else {
                                            Text(account.sending ? "Read and send" : "Read only")
                                                .font(.caption).foregroundStyle(.secondary)
                                        }
                                    }
                                }.padding(.vertical,4)
                            }
                        }
                    } header: { Text("On this device") }
                }
                Section {
                    ForEach(AccountChoice.offered,id:\.self) { choice in
                        NavigationLink(value:NewAccount(choice:choice)) {
                            HStack(spacing:12) { choice.mark; Text(choice.name) }.padding(.vertical,3)
                        }
                    }
                } header: { Text("Add Account") } footer: {
                    Text("Flags, filters and drafts are stored on this device. Your email provider still handles delivery.")
                }
                Section {
                    NavigationLink {
                        ConnectionForm(initial:"",managed:false,commit:useServer)
                    } label: {
                        Label("Use a Dayfold server",systemImage:"network")
                    }
                } footer: {
                    Text("Switch to a shared inbox. Accounts and drafts on this device stay separate and won’t be uploaded. Disconnect from the server to return here.")
                }
            }
            .navigationTitle("Mail accounts")
            .navigationDestination(for:NewAccount.self) { item in
                AccountForm(choice:item.choice,existing:nil,sending:item.sending,immediate:item.immediate) {
                    path = NavigationPath()
                }
            }
            .toolbar {
                ToolbarItem(placement:.confirmationAction) {
                    Button("Done") { dismiss() }.accessibilityIdentifier("accounts.done")
                }
            }
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
        }
        #if os(macOS)
        .frame(minWidth:500,minHeight:560)
        #endif
    }

    private func next(_ account: MailAccount) -> some View {
        Section {
            Label {
                VStack(alignment:.leading,spacing:4) {
                    Text(account.address).privacySensitive()
                    Text("Connected").font(.caption).foregroundStyle(.secondary)
                }
            } icon: {
                Image(systemName:"checkmark.circle.fill").foregroundStyle(.green)
            }
            .accessibilityElement(children:.combine).accessibilityIdentifier("accounts.added")
            if account.provider == .google && GoogleAuthorization.available && device.accounts.count < 12 {
                Button {
                    path.append(NewAccount(choice:.google,sending:account.sending,immediate:true))
                } label: {
                    Text("Add another Google account").fontWeight(.semibold)
                        .frame(maxWidth:.infinity,minHeight:26)
                }
                .buttonStyle(.borderedProminent).controlSize(.large)
                .accessibilityIdentifier("accounts.another")
            }
        } footer: {
            Text(account.provider == .google
                 ? "Google asks for permission once for each mailbox. All your accounts share one Inbox. The next one will be \(account.sending ? "read and send" : "read only"), like this one."
                 : "Add another account below, or choose Done to open your Inbox.")
        }
    }

    private func details(_ account: MailAccount) -> some View {
        Form {
            Section {
                LabeledContent("Email",value:account.address).privacySensitive()
                LabeledContent("Access",value:account.sending ? "Read and send" : "Read only")
                if account.provider != .google {
                    LabeledContent("Incoming mail",value:account.imap)
                    if account.sending { LabeledContent("Outgoing mail",value:account.smtp) }
                }
            } footer: {
                Text(device.reconnect.contains(account.id)
                     ? "This sign-in was refused. Reconnect to check mail again. Your drafts are still here."
                     : "Dayfold checks up to \(account.limit) recent Inbox messages while you use the app.")
            }
            Section {
                NavigationLink("Reconnect or change access") {
                    AccountForm(choice:AccountChoice(account:account),existing:account) { dismiss() }
                }
                Button("Disconnect from this device",role:.destructive) { removing = account }
                    .disabled(busy)
                if !error.isEmpty { Text(error).foregroundStyle(.red) }
            } footer: {
                Text("Disconnecting forgets this sign-in and removes local previews. Saved drafts and choices stay on this device for when you reconnect. No provider mail is removed.")
            }
        }
        .formStyle(.grouped)
        .navigationTitle(account.provider.name)
        .confirmationDialog("Disconnect this account?",isPresented:Binding(
            get:{removing != nil},set:{ if !$0 { removing = nil } }),titleVisibility:.visible,presenting:removing) { item in
            Button("Disconnect",role:.destructive) {
                busy = true
                Task { @MainActor in
                    defer { busy = false }
                    do { try await device.disconnect(item); dismiss() }
                    catch { self.error = "Couldn’t disconnect. Unlock the device and wait for mail actions to finish." }
                }
            }
            Button("Cancel",role:.cancel) {}
        } message: { item in Text(item.address) }
    }
}
