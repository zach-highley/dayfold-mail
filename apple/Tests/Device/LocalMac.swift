import AppKit
import ScreenCaptureKit
import WebKit
import XCTest
@testable import Dayfold

final class LocalMac: XCTestCase {
    @MainActor
    private func capture(_ window: NSWindow, _ name:String) async throws {
        guard #available(macOS 14.4, *) else { return }
        guard Bundle.main.bundleIdentifier?.hasPrefix("org.dayfold.mail.TESTLocal.t") == true else {
            return XCTFail("TEST host required")
        }
        let content = try await SCShareableContent.currentProcess
        let target = try XCTUnwrap(content.windows.first {
            $0.windowID == CGWindowID(window.windowNumber)
             && $0.owningApplication?.processID == ProcessInfo.processInfo.processIdentifier
        })
        let filter = SCContentFilter(desktopIndependentWindow:target)
        let setup = SCStreamConfiguration()
        setup.ignoreShadowsSingleWindow = true
        setup.ignoreGlobalClipSingleWindow = true
        setup.shouldBeOpaque = true
        setup.showsCursor = false
        setup.width = Int(window.frame.width)
        setup.height = Int(window.frame.height)
        let shot = try await SCScreenshotManager.captureImage(contentFilter:filter,configuration:setup)
        let image = NSImage(cgImage:shot,size:window.frame.size)
        let item = XCTAttachment(image:image)
        item.name = "TEST-" + name
        item.lifetime = .keepAlways
        add(item)
    }

    @MainActor func testReader() async throws {
        continueAfterFailure = false
        guard Bundle.main.bundleIdentifier?.hasPrefix("org.dayfold.mail.TESTLocal.t") == true else {
            return XCTFail("TEST host required")
        }
        for _ in 0..<80 where !NSApplication.shared.windows.contains(where:{ $0.isVisible }) {
            try await Task.sleep(nanoseconds:100_000_000)
        }
        let window = try XCTUnwrap(NSApp.windows.first { $0.isVisible && $0.styleMask.contains(.titled) })
        try await Task.sleep(nanoseconds:800_000_000)
        try await capture(window,"01-Welcome")
        let store = try DeviceAccounts.shared.local()
        try await store.loadFixture()
        let session = MailSession(origin:.device)
        let web = session.webView
        web.frame = NSRect(x:0,y:0,width:1210,height:770)
        window.contentView = web
        window.setContentSize(web.frame.size)
        // A covered window counts as hidden, and a hidden page waits to load mail.
        window.level = .floating
        window.makeKeyAndOrderFront(nil)
        window.orderFrontRegardless()
        for _ in 0..<125 {
            try await Task.sleep(nanoseconds:120_000_000)
            if session.problem != nil { break }
            let ready = try? await web.evaluateJavaScript("document.querySelector('.mail-original')?.shadowRoot?.textContent?.includes('Hello Alex') === true") as? Bool
            if ready == true && session.ready { break }
        }
        try await capture(window,"02-Inbox")
        let check = try? await web.evaluateJavaScript("""
            [location.protocol, location.host, location.origin, String(typeof dayfoldDevice),
             String(typeof getMail), String(!!document.querySelector('.mail-story')),
             String(document.querySelectorAll('#rows .row').length)]
            """) as? [String]
        print("TEST local state", session.ready, session.problem ?? "none", check ?? [])
        XCTAssertEqual(web.url,ServerOrigin.device.url)
        XCTAssertTrue(session.ready)
        XCTAssertEqual(check?.last,"2")
        let action = try await web.evaluateJavaScript("document.querySelector('.mail-original')?.shadowRoot?.querySelector('a.button')?.textContent") as? String
        XCTAssertEqual(action,"See the plan")
        let status = try await web.callAsyncJavaScript("""
            const res = await dayfoldDevice.request('status');
            const info = await res.json();
            return [res.status,info.accounts,info.total];
            """,arguments:[:],in:nil,contentWorld:.page) as? [Int]
        XCTAssertEqual(status,[200,1,2])
        XCTAssertFalse(web.configuration.websiteDataStore.isPersistent)
        XCTAssertTrue(session.canPerform(.reply))
        session.activate(.reply)
        try await Task.sleep(nanoseconds:750_000_000)
        let editor = try await web.evaluateJavaScript("!!document.querySelector('dialog.composer[open]')") as? Bool
        XCTAssertTrue(editor == true)
        await withCheckedContinuation { (done:CheckedContinuation<Void,Never>) in
            session.checkEditor { result in
                if case .composing = result {} else { XCTFail("Editor not protected") }
                done.resume()
            }
        }
        let foreign = ServerOrigin("https://example.test")!
        XCTAssertFalse(foreign.allows(ServerOrigin.device.url))
        XCTAssertNil(ServerOrigin(ServerOrigin.device.authority))
        XCTAssertNil(DeviceBridge.resource("/DevicePolicy.js"))
        XCTAssertNil(DeviceBridge.resource("/../choices.cjs"))
        XCTAssertNil(DeviceBridge.resource("/api/inbox"))
        print("TEST device reader, body, button, accounts, toolbar and editor passed")
    }
}
