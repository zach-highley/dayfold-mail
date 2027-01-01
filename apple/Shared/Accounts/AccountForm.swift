import SwiftUI

struct AccountForm: View {
    let choice: AccountChoice
    let existing: MailAccount?
    /// Opens the provider's sign-in at once, for a second or later account.
    let immediate: Bool
    let finished: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var started = false
    @State private var address = ""
    @State private var login = ""
    @State private var password = ""
    @State private var incoming = ""
    @State private var outgoing = ""
    @State private var port = 465
    @State private var sending = false
    @State private var fullName = false
    @State private var error = ""
    @State private var operation: Task<Void,Never>?
    @State private var google: GoogleAuthorization?
    @State private var verifyServers = false
    @FocusState private var focused: Focus?
    private enum Focus { case email, password, imap, smtp, user }

    init(choice:AccountChoice, existing:MailAccount?, sending:Bool = false, immediate:Bool = false,
         finished:@escaping () -> Void) {
        self.choice = choice
        self.existing = existing
        self.immediate = immediate && choice == .google && existing == nil
        _sending = State(initialValue:sending)
        self.finished = finished
        if let existing {
            _address = State(initialValue:existing.address)
            _login = State(initialValue:existing.username)
            _incoming = State(initialValue:existing.imap)
            _outgoing = State(initialValue:existing.smtp)
            _port = State(initialValue:existing.port)
            _sending = State(initialValue:existing.sending)
            _fullName = State(initialValue:existing.username == existing.address)
        }
    }

    private var email: String { address.trimmingCharacters(in:.whitespacesAndNewlines).lowercased() }
    private var imap: String { incoming.trimmingCharacters(in:.whitespacesAndNewlines).lowercased() }
    private var smtp: String { outgoing.trimmingCharacters(in:.whitespacesAndNewlines).lowercased() }
    private var domain: String { String(email.split(separator:"@").last ?? "") }
    private var selected: AccountChoice {
        guard choice == .email && existing == nil else { return choice }
        return AccountChoice.forAddress(email)
    }
    private var needsAppleAddress: Bool { selected == .iCloud && !MailAccount.iCloudAddress(email) }
    private var microsoft: Bool {
        selected == .email && ["outlook.com","hotmail.com","live.com","msn.com"].contains(domain)
    }
    private var valid: Bool {
        if selected == .google { return GoogleAuthorization.available }
        guard MIMEText.validAddress(email), !microsoft, !password.isEmpty else { return false }
        if selected == .iCloud { return !needsAppleAddress }
        return selected != .email || (StandardMailbox.host(imap) && (!sending || StandardMailbox.host(smtp)))
    }

    var body: some View {
        Form {
            if choice != .google {
                Section {
                    TextField("Email address",text:$address)
                        .focused($focused,equals:.email)
                        .textContentType(.emailAddress)
                        .accessibilityIdentifier("account.email")
                        .disabled(existing != nil)
                        #if os(iOS)
                        .keyboardType(.emailAddress)
                        #endif
                } header: { Text(selected.name) }
            }
            if microsoft {
                Section { Text("Outlook requires Microsoft sign-in. That option isn’t available in this build.") }
            } else if selected == .google {
                googleDetails
            } else if needsAppleAddress {
                Section {
                    Text("Enter your @icloud.com, @me.com or @mac.com mailbox. Your Apple Account sign-in address may be different.")
                        .accessibilityIdentifier("account.icloudAddress")
                    if MIMEText.validAddress(email) {
                        if MailAccount.googleDomains.contains(domain) {
                            Text(GoogleAuthorization.available
                                 ? "For Gmail, choose Google in the provider list."
                                 : "For Gmail, connect to a Dayfold server in this build.")
                        }
                        Button("Choose another provider") { dismiss() }
                            .accessibilityIdentifier("account.providers")
                    }
                }
            } else if selected == .iCloud {
                appleDetails
            } else if selected == .fastmail {
                Section {
                    secret
                    Link("Create a Fastmail app password",destination:URL(string:"https://app.fastmail.com/settings/security")!)
                } footer: {
                    Text("Use your Fastmail username and a dedicated mail app password. Your plan must support IMAP.")
                }
            } else if MIMEText.validAddress(email) {
                Section {
                    TextField("Incoming mail server",text:$incoming)
                        .focused($focused,equals:.imap).accessibilityIdentifier("account.imap")
                        .disabled(existing != nil)
                    TextField("Username (defaults to email)",text:$login)
                        .focused($focused,equals:.user).accessibilityIdentifier("account.username")
                        .disabled(existing != nil)
                    secret
                } header: { Text("Incoming mail") } footer: {
                    Text("Use your provider’s IMAP hostname and app password. Dayfold connects over TLS on port 993.")
                }
            } else {
                Section { Text("Use a mailbox with IMAP access and an app password. Enter your address first.") }
            }
            if !microsoft && !needsAppleAddress && (selected != .google || GoogleAuthorization.available) {
                sendSection
                confirmSection
            }
        }
        .formStyle(.grouped)
        .navigationTitle(existing == nil ? choice.name : "Reconnect")
        .autocorrectionDisabled()
        #if os(iOS)
        .textInputAutocapitalization(.never)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible,for:.navigationBar)
        .scrollDismissesKeyboard(.interactively)
        #endif
        .disabled(operation != nil)
        .onChange(of:[email, imap, login, selected.name, String(fullName)]) { _, _ in
            password = ""
            error = ""
            verifyServers = false
        }
        .onChange(of:smtp) { _, _ in verifyServers = false; error = "" }
        .onAppear {
            guard immediate, !started else { return }
            started = true
            connect()
        }
        .onDisappear { operation?.cancel(); google?.cancel(); password = "" }
        .safeAreaInset(edge:.bottom) {
            if operation != nil {
                HStack {
                    ProgressView().controlSize(.small)
                    Text("Connecting…")
                    Spacer()
                    Button("Cancel") { operation?.cancel(); google?.cancel() }
                }.padding().background(.regularMaterial)
            }
        }
    }

    private var secret: some View {
        SecureField("App-specific password",text:$password)
            .focused($focused,equals:.password).privacySensitive()
            .accessibilityIdentifier("account.secret")
    }

    private var appleDetails: some View {
        Section {
            secret
            Link("Get an app-specific password",destination:URL(string:"https://account.apple.com/")!)
            DisclosureGroup("Connection options") {
                Toggle("Use full address for incoming mail",isOn:$fullName).disabled(existing != nil)
            }
        } footer: {
            Text("In Apple Account, choose Sign-In and Security → App-Specific Passwords. Create one for Dayfold and paste it here with the dashes. Keep your regular Apple password private.")
        }
    }

    private var googleDetails: some View {
        Section {
            if GoogleAuthorization.available {
                if let existing { Text(existing.address).privacySensitive() }
                Text("Choose your account in Google’s window. The permission covers reading all your mail. Dayfold loads up to 50 recent Inbox messages and opens full messages on this device.")
                Link("How Dayfold uses your mail",destination:URL(string:"https://zach-highley.github.io/dayfold-mail/privacy.html")!)
            } else {
                Text("Google sign-in isn’t configured for this build. You can use Gmail through a connected Dayfold server.")
            }
        } header: { Text("Google") }
    }

    private var sendSection: some View {
        Section {
            Toggle("Send mail from this account",isOn:$sending)
                .accessibilityIdentifier("account.sending")
            if selected == .email && sending {
                TextField("Outgoing mail server",text:$outgoing)
                    .focused($focused,equals:.smtp).accessibilityIdentifier("account.smtp")
                Picker("Encryption",selection:$port) {
                    Text("TLS · 465").tag(465)
                    Text("STARTTLS · 587").tag(587)
                }
            }
        } footer: {
            if !sending {
                Text("Read and organize mail in Dayfold. Reconnect later to enable sending.")
            } else if selected == .google {
                Text("Dayfold will also ask for permission to send through Gmail. You review and confirm every message.")
            } else if selected == .email {
                Text("Use your provider’s SMTP server. It must accept your full address and the same app password. You review each send.")
            } else {
                Text("Compose, reply and forward. Every message needs your confirmation.")
            }
        }
    }

    private var confirmSection: some View {
        Section {
            if !error.isEmpty {
                Text(error).foregroundStyle(.red).font(.callout)
                    .accessibilityIdentifier("account.error")
            }
            Button {
                if selected == .email && sending && smtp != imap {
                    focused = nil
                    verifyServers = true
                } else { connect() }
            } label: {
                Text(selected == .google ? "Continue with Google" : "Add Account")
                    .fontWeight(.semibold).frame(maxWidth:.infinity,minHeight:26)
            }.buttonStyle(.borderedProminent).controlSize(.large)
                .disabled(!valid).accessibilityIdentifier("account.confirm")
                .alert("Connect to both servers?",isPresented:$verifyServers) {
                    Button("Connect") { connect() }.accessibilityIdentifier("account.acceptServers")
                    Button("Cancel",role:.cancel) {}
                } message: {
                    Text("Dayfold will use your app password at \(imap) for incoming mail and \(smtp) for outgoing mail. Check both names before continuing.")
                }
        } footer: {
            Text("Sign-in is saved in Keychain on this device. Dayfold keeps drafts and filing choices here. Your provider’s folders stay as they are.")
        }
    }

    private func credentials() async throws -> MailLogin {
        if selected == .google {
            let session = GoogleAuthorization()
            google = session
            let details = try await session.connect(sending:sending)
            let account = try MailAccount.google(details.address,sending:sending)
            guard choice == .google || email == account.address else { throw AccountProblem.changed }
            return MailLogin(account:account,credential:details.credential)
        }
        let cloud = selected == .iCloud, fast = selected == .fastmail
        let account = try MailAccount.standard(cloud ? .iCloud : .imap,email:email,
            login:cloud ? (fullName ? email : "") : fast ? email : login,
            incoming:fast ? "imap.fastmail.com" : incoming, outgoing:fast ? "smtp.fastmail.com" : outgoing,
            port:fast ? 465 : port,sending:sending)
        return try MailLogin(account:account,credential:account.appCredential(password))
    }

    private func connect() {
        guard operation == nil && valid else { return }
        guard existing != nil || MailAccount.canAdd(DeviceAccounts.shared.accounts.count) else {
            error = AccountProblem.limited.localizedDescription
            return
        }
        error = ""
        focused = nil
        operation = Task { @MainActor in
            defer { operation = nil; google = nil }
            do {
                let login = try await credentials()
                try Task.checkCancellation()
                try await DeviceAccounts.shared.connect(login,replacing:existing?.id)
                password = ""
                finished()
            } catch is CancellationError {
                password = ""
            } catch let problem as GoogleMailError {
                self.error = AccountProblem.signIn(problem,provider:.google).localizedDescription
            } catch let problem as AccountProblem {
                self.error = problem.localizedDescription
            } catch {
                self.error = "Couldn’t finish sign-in. Check the selected account and try again."
            }
        }
    }
}
