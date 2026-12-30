import SwiftUI
import UniformTypeIdentifiers
import WebKit

@main
struct DayfoldApp: App {
    var body: some Scene {
        WindowGroup {
            RootView()
                #if os(macOS)
                .frame(minWidth: 700, minHeight: 520)
                #endif
        }
        #if os(macOS)
        .defaultSize(width: 1320, height: 850)
        #endif
        .commands { MailCommands() }
    }
}

private struct MailCommands: Commands {
    @FocusedObject private var session: MailSession?

    var body: some Commands {
        #if os(macOS)
        CommandGroup(replacing: .appSettings) {
            Button("Settings…") { session?.activate(.settings) }
                .keyboardShortcut(",", modifiers: .command)
                .disabled(session?.ready != true)
            Button("Server settings…") { session?.showServer = true }
                .disabled(session == nil)
        }
        #endif
        CommandGroup(replacing: .newItem) {
            Button("Compose") { session?.activate(.compose) }
                .keyboardShortcut("n")
                .disabled(session?.ready != true)
            Button("Commands") { session?.activate(.commands) }
                .keyboardShortcut("k")
                .disabled(session?.ready != true)
        }
    }
}

struct RootView: View {
    @AppStorage("DayfoldServerURL") private var server = ""
    @State private var settings = false
    @State private var sessionID = UUID()
    @Environment(\.scenePhase) private var phase

    private var managed: String? {
        let config = UserDefaults.standard.dictionary(forKey: "com.apple.configuration.managed")
        if let value = config?["DayfoldServerURL"] as? String { return value }
        if UserDefaults.standard.objectIsForced(forKey: "DayfoldServerURL") { return server }
        return nil
    }

    var body: some View {
        Group {
            if let origin = ServerOrigin(managed ?? server) {
                Inbox(origin: origin, settings: $settings)
                    .id(sessionID)
                    .sheet(isPresented: $settings) {
                        ConnectionForm(initial: origin.authority, managed: managed != nil) { newServer in
                            settings = false
                            if managed == nil {
                                if newServer != origin.authority {
                                    UserDefaults.standard.removeObject(forKey: IntelligenceBridge.key)
                                }
                                server = newServer
                            }
                            sessionID = UUID()
                        }
                    }
            } else {
                ConnectionForm(initial: "", managed: managed != nil) { server = $0 }
            }
        }
        .onChange(of: managed ?? server) { _, _ in sessionID = UUID() }
        .overlay {
            if phase == .background {
                Color(white: 0.96).ignoresSafeArea()
                    .overlay { Image("Fold").resizable().scaledToFit().frame(width: 128) }
            }
        }
    }
}

private struct ConnectionForm: View {
    let initial: String
    let managed: Bool
    let commit: (String) -> Void
    @State private var draft: String
    @Environment(\.dismiss) private var dismiss

    init(initial: String, managed: Bool, commit: @escaping (String) -> Void) {
        self.initial = initial
        self.managed = managed
        self.commit = commit
        _draft = State(initialValue: initial)
    }

    private var help: String {
        if managed && initial.isEmpty { return "Your managed server address is invalid. Contact your administrator." }
        if managed { return "Your organization manages this address." }
        #if os(macOS)
        return "Use the HTTPS address of your Dayfold server. A local server on this Mac can use HTTP on localhost."
        #else
        return "Use the HTTPS address of your Dayfold server. Connect to its private network first."
        #endif
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 22) {
                Image("Fold").resizable().scaledToFit().frame(maxWidth: 226).accessibilityHidden(true)
                VStack(spacing: 10) {
                    Text(initial.isEmpty ? "Dayfold" : "Mail server")
                        .font(.system(size: 40, weight: .semibold, design: .serif))
                    Text(help).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                if !managed {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Server address").font(.subheadline.weight(.medium))
                        TextField("https://mail.example.org", text: $draft)
                            #if os(iOS)
                            .textInputAutocapitalization(.never)
                            .keyboardType(.URL)
                            #endif
                            .autocorrectionDisabled()
                            .textFieldStyle(.plain)
                            .padding(14)
                            .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
                            .onSubmit { connect() }
                        if !draft.isEmpty && ServerOrigin(draft) == nil {
                            Text("Enter only a server address and optional port. Omit paths, passwords and query parameters.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    Button(action: connect) {
                        Text(initial.isEmpty ? "Connect" : "Reconnect").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent).controlSize(.large)
                    .disabled(ServerOrigin(draft) == nil)
                    Text("Dayfold saves the address on this device. The web session ends when the app quits or you disconnect.")
                        .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                } else if !initial.isEmpty {
                    Text(initial).textSelection(.enabled)
                }
                if !initial.isEmpty {
                    HStack(spacing: 24) {
                        Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                        if managed {
                            Button("Restart session") { commit(initial) }
                        } else {
                            Button("Disconnect", role: .destructive) { commit("") }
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
        #if os(macOS)
        .frame(minWidth: 470, minHeight: 510, idealHeight: 640)
        #endif
    }

    private func connect() {
        if let origin = ServerOrigin(draft) { commit(origin.authority) }
    }
}

private struct Inbox: View {
    @StateObject private var session: MailSession
    @Binding var settings: Bool
    @State private var requested: SessionChange?
    @State private var busy = false
    @State private var checking = false

    private enum SessionChange: String, Identifiable {
        case reload = "Reload"
        case settings = "Server settings"
        var id: String { rawValue }
    }

    private func request(_ change: SessionChange) {
        guard !checking, requested == nil else { return }
        checking = true
        session.checkEditor { state in
            checking = false
            switch state {
            case .clear: proceed(change)
            case .busy: busy = true
            case .composing, .unknown: requested = change
            }
        }
    }

    private func proceed(_ change: SessionChange) {
        switch change {
        case .reload: session.reload()
        case .settings: settings = true
        }
    }

    init(origin: ServerOrigin, settings: Binding<Bool>) {
        _session = StateObject(wrappedValue: MailSession(origin: origin))
        _settings = settings
    }

    var body: some View {
        NavigationStack {
            ZStack {
                WebSurface(view: session.webView)
                if let problem = session.problem {
                    ContentUnavailableView {
                        Label("Can’t open Dayfold", systemImage: "envelope.badge")
                    } description: {
                        Text(problem)
                    } actions: {
                        Button("Try again") { request(.reload) }.buttonStyle(.borderedProminent)
                        Button("Server settings") { request(.settings) }
                    }.background(.background)
                } else if session.loading {
                    ProgressView("Connecting…").padding(20).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
                }
            }
            .navigationTitle("Dayfold")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .navigation) {
                    Button("Settings", systemImage: "gearshape") {
                        if session.ready { session.activate(.settings) } else { request(.settings) }
                    }
                }
                #if os(macOS)
                ToolbarItemGroup(placement: .primaryAction) {
                    shortcuts
                    Button("Compose", systemImage: "square.and.pencil") { session.activate(.compose) }
                        .disabled(!session.ready).help("Compose (⌘N)")
                    reload
                }
                #else
                ToolbarItem(placement: .primaryAction) {
                    Menu("Mail actions", systemImage: "ellipsis.circle") {
                        shortcuts
                        Divider()
                        reload
                    }
                }
                #endif
            }
        }
        .background(BrowserPrompt(links: session.browser))
        .focusedSceneObject(session)
        .onChange(of: session.showServer) { _, show in
            if show {
                session.showServer = false
                request(.settings)
            }
        }
        .alert("Enable Apple Intelligence?", isPresented: $session.askForAI) {
            Button("Enable") { session.intelligence.resolve(true) }
            Button("Cancel", role: .cancel) { session.intelligence.resolve(false) }
        } message: {
            Text("Allow \(session.origin.authority) to use previews on this device for categories, briefs and draft replies. Categories sync with your server. You review every send.")
        }
        .alert(item: $requested) { change in
            let reload = change == .reload
            return Alert(
                title: Text(reload ? "Reload and leave the editor?" : "Open server settings?"),
                message: Text(reload ? "Unsaved edits may be lost. Keep editing to save your draft first."
                              : "Reconnecting or disconnecting can discard unsaved edits. Save your draft first."),
                primaryButton: reload
                    ? .destructive(Text("Reload")) { proceed(change) }
                    : .default(Text("Server settings")) { proceed(change) },
                secondaryButton: .cancel(Text("Keep editing"))
            )
        }
        .alert("Mail is still working", isPresented: $busy) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("Wait for the current action to finish before changing the connection.")
        }
        .fileExporter(isPresented: $session.exporting, document: session.document,
                      contentType: .data, defaultFilename: session.filename) { result in
            session.document = nil
            if case .failure = result { session.downloadFailed = true }
        }
        .alert("Couldn’t save attachment", isPresented: $session.downloadFailed) {
            Button("OK", role: .cancel) {}
        }
    }

    @ViewBuilder private var shortcuts: some View {
        Button("Daily Brief", systemImage: "sun.max") { session.activate(.today) }
            .disabled(!session.ready).help("Daily Brief")
        Button("Commands", systemImage: "command") { session.activate(.commands) }
            .disabled(!session.ready).help("Commands (⌘K)")
        #if os(iOS)
        Button("Server settings", systemImage: "network") { request(.settings) }
        #endif
    }

    private var reload: some View {
        Button("Reload", systemImage: "arrow.clockwise") { request(.reload) }
            .keyboardShortcut("r", modifiers: .command)
            .disabled(session.loading && session.problem == nil)
            .help("Reload (⌘R)")
    }
}

#if os(iOS)
private struct WebSurface: UIViewRepresentable {
    let view: WKWebView
    func makeUIView(context: Context) -> WKWebView { view }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
#else
private struct WebSurface: NSViewRepresentable {
    let view: WKWebView
    func makeNSView(context: Context) -> WKWebView { view }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}
#endif
