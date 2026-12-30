import SwiftUI

struct ConnectionForm: View {
    let initial: String
    let managed: Bool
    let commit: (String) -> Void
    @State private var draft: String
    @State private var checked: (origin: ServerOrigin, status: ServerCheck)?
    @State private var probe: Task<Void, Never>?
    @State private var setupExpanded = false
    @Environment(\.dismiss) private var dismiss

    init(initial: String, managed: Bool, commit: @escaping (String) -> Void) {
        self.initial = initial
        self.managed = managed
        self.commit = commit
        _draft = State(initialValue: initial)
    }

    private var result: ServerCheck? {
        guard let checked, checked.origin == ServerOrigin(draft) else { return nil }
        return checked.status
    }

    private var heading: String {
        if managed && initial.isEmpty { return "Your managed address is invalid. Contact your administrator." }
        if managed { return "Your organization manages this address." }
        if !initial.isEmpty { return "Reconnect or choose a different Dayfold server." }
        return "Use the address of your own Dayfold server. Only connect if you trust it to handle your mail."
    }

    private var buttonTitle: String {
        if probe != nil { return "Checking server…" }
        if result != nil { return "Try again" }
        return initial.isEmpty ? "Connect" : "Reconnect"
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 22) {
                Image("Fold").resizable().scaledToFit()
                    .frame(maxWidth:106).accessibilityHidden(true)
                VStack(spacing: 8) {
                    Text("Dayfold server")
                        .font(.system(.largeTitle, design: .serif, weight: .semibold))
                    Text(heading).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                if !managed {
                    address
                    connectButton
                    instructions
                    Text("The app remembers the address on this device. Quit or disconnect to end the web session.")
                        .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                } else if !initial.isEmpty {
                    Text(initial).textSelection(.enabled)
                }
                if !initial.isEmpty {
                    HStack(spacing: 24) {
                        Button("Cancel") { cancelProbe(); dismiss() }.keyboardShortcut(.cancelAction)
                        if managed {
                            Button("Restart session") { commit(initial) }
                        } else {
                            Button("Disconnect", role: .destructive) { cancelProbe(); commit("") }
                        }
                    }
                }
                HStack(spacing: 24) {
                    Link("Privacy", destination: URL(string: "https://zach-highley.github.io/dayfold-mail/privacy.html")!)
                    Link("Support", destination: URL(string: "https://zach-highley.github.io/dayfold-mail/support.html")!)
                }
                .font(.callout)
            }
            .frame(maxWidth: 390).padding(28).frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(LinearGradient(colors: [.blue.opacity(0.09), .clear], startPoint: .top, endPoint: .bottom))
        .onDisappear { cancelProbe() }
        .onChange(of: draft) { _, _ in cancelProbe(); checked = nil }
        #if os(iOS)
        .toolbar(.visible,for:.navigationBar)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        #if os(macOS)
        .frame(minWidth: 470, minHeight: 510, idealHeight: 640)
        #endif
    }

    private var address: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Server address").font(.subheadline.weight(.medium))
            TextField("https://mail.example.org", text: $draft)
                .accessibilityLabel("Server address")
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .keyboardType(.URL)
                .submitLabel(.go)
                #endif
                .autocorrectionDisabled()
                .textFieldStyle(.plain)
                .padding(14)
                .background(.primary.opacity(0.075), in: RoundedRectangle(cornerRadius: 12))
                .onSubmit { connect() }
            if !draft.isEmpty && ServerOrigin(draft) == nil {
                Text("Use an HTTPS address and optional port. Leave out paths, passwords and query parameters.")
                    .font(.footnote).foregroundStyle(.secondary)
            } else if let result {
                Label(result.detail, systemImage: "exclamationmark.circle")
                    .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var connectButton: some View {
        VStack(spacing: 12) {
            Button(action: connect) {
                HStack {
                    if probe != nil { ProgressView().controlSize(.small) }
                    Text(buttonTitle)
                }.frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent).controlSize(.large)
            .disabled(ServerOrigin(draft) == nil || probe != nil)
            if result == .legacy, let origin = ServerOrigin(draft) {
                Button("Connect to older version") { commit(origin.authority) }
            }
        }
    }

    private var instructions: some View {
        DisclosureGroup("Where do I find this address?", isExpanded: $setupExpanded) {
            VStack(alignment: .leading, spacing: 12) {
                Text("Use the address from your server operator or the computer running Dayfold. Join its private network first if needed.")
                #if os(macOS)
                Text("Running Dayfold on this Mac? Start the server, then use the local address it prints.")
                Button("Use local address") { draft = "http://127.0.0.1:8811" }
                #else
                Text("iPhone and iPad need an HTTPS address. A localhost address points to this device.")
                #endif
                Link("Server setup guide", destination: URL(string: "https://github.com/zach-highley/dayfold-mail#quick-start")!)
            }
            .font(.callout).padding(.top, 10).frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(.callout.weight(.medium))
    }

    private func cancelProbe() {
        probe?.cancel()
        probe = nil
    }

    private func connect() {
        guard probe == nil, let origin = ServerOrigin(draft) else { return }
        checked = nil
        probe = Task { @MainActor in
            let status = await ServerCheck.verify(origin)
            guard !Task.isCancelled, ServerOrigin(draft) == origin else { return }
            probe = nil
            if status == .supported { commit(origin.authority) }
            else { checked = (origin, status) }
        }
    }
}
