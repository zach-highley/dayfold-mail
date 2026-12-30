import CoreImage
import CoreImage.CIFilterBuiltins
import SwiftUI

/// This encodes just the HTTPS setup page. The receiving device still has to
/// pass the server's own access policy and confirm the address in Dayfold.
struct SetupCode: Identifiable {
    let id = UUID()
    let link: URL
    let symbol: CGImage?

    init?(_ origin:ServerOrigin) {
        guard let link = DeviceLink.share(origin) else { return nil }
        self.link = link
        let qr = CIFilter.qrCodeGenerator()
        qr.message = Data(link.absoluteString.utf8)
        qr.correctionLevel = "M"
        if let code = qr.outputImage {
            let scaled = code.transformed(by:CGAffineTransform(scaleX:8,y:8))
            symbol = CIContext().createCGImage(scaled,from:scaled.extent)
        } else { symbol = nil }
    }
}

struct SetupCodeSheet: View {
    let code: SetupCode
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            VStack(spacing:16) {
                HStack {
                    Text("Connect another device").font(.headline)
                    Spacer()
                    Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
                }
                if let symbol = code.symbol {
                    Image(decorative:symbol,scale:1,orientation:.up)
                        .interpolation(.none).resizable().scaledToFit()
                        .frame(maxWidth:220).padding(26)
                        .background(.white,in:RoundedRectangle(cornerRadius:20))
                        .accessibilityHidden(true)
                }
                Text("Join the same private network, then open this link on your other device. Check the address before you connect.")
                    .font(.callout)
                Text(verbatim:code.link.absoluteString)
                    .font(.callout.monospaced()).textSelection(.enabled).privacySensitive()
                Text("The link contains only the server address. It doesn’t share a login or an email account.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth:400).padding(24).frame(maxWidth:.infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        #if os(macOS)
        .frame(width:456,height:530)
        #endif
    }
}
