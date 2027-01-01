import SwiftUI

enum AccountChoice: String, Hashable, CaseIterable {
    case google, iCloud, fastmail, email, server

    static func forAddress(_ email: String) -> Self {
        guard MIMEText.validAddress(email) else { return .email }
        let domain = String(email.lowercased().split(separator:"@").last ?? "")
        if MailAccount.googleDomains.contains(domain) { return .google }
        if MailAccount.appleDomains.contains(domain) { return .iCloud }
        if ["fastmail.com","fastmail.fm"].contains(domain) { return .fastmail }
        return .email
    }

    @MainActor static var offered: [Self] {
        let configured = GoogleAuthorization.available
        return [.google, .iCloud, .fastmail, .email].filter { $0 != .google || configured }
    }
    var name: String {
        switch self {
        case .google: return "Google"
        case .iCloud: return "iCloud Mail"
        case .fastmail: return "Fastmail"
        case .email: return "Other Mail Account"
        case .server: return "Use a Dayfold server"
        }
    }
    var symbol: String {
        switch self {
        case .google: return "envelope.fill"
        case .iCloud: return "icloud.fill"
        case .fastmail: return "paperplane.fill"
        case .email: return "at"
        case .server: return "network"
        }
    }
    var tint: Color {
        switch self {
        case .iCloud: return Color(red:0.02,green:0.55,blue:0.98)
        case .google: return Color(red:0.82,green:0.23,blue:0.19)
        case .fastmail: return Color(red:0.30,green:0.35,blue:0.88)
        case .email: return Color(red:0.32,green:0.40,blue:0.52)
        case .server: return .secondary
        }
    }
    init(account: MailAccount) {
        switch account.provider {
        case .google: self = .google
        case .iCloud: self = .iCloud
        case .imap:
            let preset = account.imap == "imap.fastmail.com" && account.username == account.address &&
                account.port == 465 && (!account.sending || account.smtp == "smtp.fastmail.com")
            self = preset ? .fastmail : .email
        }
    }

    var mark: some View {
        Image(systemName:symbol).symbolRenderingMode(.monochrome)
            .font(.system(size:18,weight:.semibold)).foregroundStyle(.white)
            .frame(width:34,height:34)
            .background(tint.gradient,in:RoundedRectangle(cornerRadius:10,style:.continuous))
            .accessibilityHidden(true)
    }
}

struct AddAccount: View {
    let commit: (String) -> Void
    @State private var path = [AccountChoice]()
    @State private var offered: ServerOrigin?
    @State private var checking = false
    @State private var detail = ""
    @Environment(\.colorScheme) private var appearance

    var body: some View {
        NavigationStack(path:$path) {
            GeometryReader { metrics in
                ScrollView {
                    VStack(spacing: 0) {
                        Image("Fold").resizable().scaledToFit()
                            .frame(height:metrics.size.height < 650 ? 93 : 128)
                            .accessibilityHidden(true).padding(.bottom,8)
                        Text("Dayfold")
                            .font(.system(.largeTitle, design:.serif,weight:.semibold))
                            .accessibilityAddTraits(.isHeader).padding(.bottom,6)
                        Text("Choose your email provider to get started.")
                            .foregroundStyle(.secondary).font(.body)
                            .multilineTextAlignment(.center).fixedSize(horizontal:false,vertical:true)
                        choices.padding(.top,25)
                        if !GoogleAuthorization.available {
                            Text("Gmail is available through a Dayfold server in this build.")
                                .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                                .fixedSize(horizontal:false,vertical:true).padding(.top,14)
                        }
                        Button { path.append(.server) } label: {
                            Label(AccountChoice.server.name,systemImage:"network")
                                .font(.callout.weight(.medium)).frame(minHeight:44)
                        }
                        .buttonStyle(.plain).foregroundStyle(Color.accentColor)
                        .accessibilityIdentifier("dayfold.server").padding(.vertical,8)
                        if checking { ProgressView("Checking server…") }
                        if !detail.isEmpty { Text(detail).font(.callout).multilineTextAlignment(.center) }
                        HStack(spacing:22) {
                            Link("Privacy",destination:URL(string:"https://zach-highley.github.io/dayfold-mail/privacy.html")!)
                            Link("Support",destination:URL(string:"https://zach-highley.github.io/dayfold-mail/support.html")!)
                        }.font(.footnote).padding(.top,8)
                    }
                    .frame(maxWidth:392).padding(.horizontal,22).padding(.vertical,24)
                    .frame(maxWidth:.infinity,minHeight:metrics.size.height,alignment:.center)
                    .disabled(checking)
                }
                .scrollBounceBehavior(.basedOnSize)
                .background {
                    LinearGradient(colors:appearance == .dark ?
                        [Color(red:0.07,green:0.14,blue:0.25),Color(red:0.05,green:0.07,blue:0.10)] :
                        [Color(red:0.89,green:0.94,blue:1),Color(red:0.97,green:0.98,blue:1),.white],
                        startPoint:.top,endPoint:.bottom).ignoresSafeArea()
                }
            }
            .navigationDestination(for:AccountChoice.self) { choice in
                if choice == .server {
                    ConnectionForm(initial:"",managed:false,commit:commit)
                } else {
                    AccountForm(choice:choice,existing:nil) { commit("") }
                }
            }
            #if os(iOS)
            .toolbar(.hidden,for:.navigationBar)
            #endif
        }
        .onOpenURL { url in
            guard path.isEmpty, !checking, offered == nil else { return }
            if let origin = DeviceLink.parse(url) { offered = origin }
            else if url.scheme == "dayfold" { detail = "That setup link isn’t valid. Check the address with your server operator." }
        }
        .alert("Connect to this server?",isPresented: Binding(get:{offered != nil},set:{ if !$0 { offered = nil } }),
               presenting:offered) { origin in
            Button("Connect") { check(origin) }
            Button("Cancel",role:.cancel) {}
        } message: { origin in
            Text("\(origin.authority)\n\nOnly continue if you trust this server to handle your mail. Device accounts stay separate.")
        }
    }

    private var choices: some View {
        VStack(spacing:0) {
            ForEach(AccountChoice.offered, id:\.self) { choice in
                if choice != AccountChoice.offered.first { Divider().padding(.leading,64) }
                Button { path.append(choice) } label: {
                    HStack(spacing:14) {
                        choice.mark
                        Text(choice.name).font(.body.weight(.medium)).foregroundStyle(.primary)
                            .multilineTextAlignment(.leading)
                        Spacer(minLength:4)
                        Image(systemName:"chevron.right").font(.footnote.bold()).foregroundStyle(.tertiary)
                            .accessibilityHidden(true)
                    }
                    .padding(.horizontal,16).padding(.vertical,13).frame(minHeight:60)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("dayfold." + choice.rawValue)
            }
        }
        .background(.background,in:RoundedRectangle(cornerRadius:20,style:.continuous))
        .overlay(RoundedRectangle(cornerRadius:20,style:.continuous).stroke(.primary.opacity(0.08),lineWidth:0.8))
        .shadow(color:Color(red:0.08,green:0.2,blue:0.38).opacity(0.07),radius:18,y:6)
    }

    private func check(_ origin: ServerOrigin) {
        guard !checking else { return }
        checking = true
        detail = ""
        Task { @MainActor in
            let status = await ServerCheck.verify(origin)
            checking = false
            if status == .supported { commit(origin.authority) }
            else { detail = status.detail }
        }
    }
}
