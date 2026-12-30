#if os(macOS)
import AppKit
import UniformTypeIdentifiers
import WebKit

/// Exercise real AppKit panel configuration without displaying or selecting user files.
@main
struct AttachmentPickerTests {
    @MainActor
    static func main() {
        _ = NSApplication.shared
        let origin = ServerOrigin("https://mail.example.test:8443")!
        let picker = AttachmentPicker(origin: origin)
        let delegate: WKUIDelegate = picker
        precondition(delegate.responds(to: #selector(WKUIDelegate.webView(_:runOpenPanelWith:initiatedByFrame:completionHandler:))))
        for multiple in [false, true] {
            let panel = picker.makePanel(multiple: multiple)
            precondition(panel.canChooseFiles && !panel.canChooseDirectories && !panel.canCreateDirectories)
            precondition(panel.allowedContentTypes == [.data])
            precondition(panel.allowsMultipleSelection == multiple)
            precondition(panel.prompt == "Attach" && panel.message.contains(origin.authority))
            precondition(!panel.isVisible)
        }
        picker.cancel()
        print("TEST macOS file panel delegate and document-only configuration passed")
    }
}
#endif
