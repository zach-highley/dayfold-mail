import XCTest

final class DirectPhone: XCTestCase {
    private enum Problem: Error {
        case missing(String), disabled(String), unexpected(String)
    }

    @MainActor
    private func capture(_ app: XCUIApplication, _ name: String) {
        guard app.state == .runningForeground else { return }
        let image = XCTAttachment(data: app.screenshot().pngRepresentation, uniformTypeIdentifier: "public.png")
        image.name = "TEST-Direct-" + name
        image.lifetime = .keepAlways
        add(image)
    }

    @MainActor
    private func themed(_ app: XCUIApplication, _ name: String) {
        capture(app, name + "-" + DirectFixture.appearance)
    }

    @MainActor
    func testDeviceAccount() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        var stage = "chooser"
        func require(_ element: XCUIElement, _ seconds: TimeInterval = 12) throws {
            guard element.waitForExistence(timeout: seconds) else { throw Problem.missing(stage) }
        }
        func reveal(_ element: XCUIElement) throws {
            // Form cells below the keyboard may be lazily created.
            for _ in 0..<3 {
                if element.waitForExistence(timeout: 2), element.isHittable { return }
                app.swipeUp()
            }
            guard element.exists && element.isHittable else { throw Problem.missing(stage) }
        }
        func enter(_ field: XCUIElement, _ value: String) throws {
            try reveal(field)
            field.tap()
            field.typeText(value + "\n")
        }
        func pressConnect() throws {
            let submit = app.buttons["account.confirm"].firstMatch
            try reveal(submit)
            guard submit.isEnabled else { throw Problem.disabled(stage) }
            submit.tap()
        }
        func label(_ value: String) -> XCUIElement {
            app.descendants(matching: .any)
                .matching(NSPredicate(format: "label CONTAINS %@", value)).firstMatch
        }
        func read(_ restored: Bool) throws {
            stage = restored ? "restore" : "inbox"
            let row = label("TEST inbox " + DirectFixture.nonce)
            try require(row, 45)
            try require(app.webViews.firstMatch)
            if restored { capture(app, "06-restored") }
            else { themed(app, "04-inbox") }
            stage = restored ? "reread" : "reader"
            row.tap()
            try require(label("TEST body " + DirectFixture.nonce), 25)
            if restored { capture(app, "07-reread") }
            else { themed(app, "05-reader") }
        }
        do {
            app.launch()
            let other = app.buttons["dayfold.email"].firstMatch
            try require(other, 25)
            themed(app, "01-chooser")
            stage = "iCloud address"
            let cloud = app.buttons["dayfold.iCloud"].firstMatch
            try require(cloud)
            cloud.tap()
            try require(app.staticTexts["account.icloudAddress"].firstMatch)
            try enter(app.textFields["account.email"].firstMatch, "test@gmail.com")
            try require(label("For Gmail,"))
            guard !app.secureTextFields["account.secret"].firstMatch.exists,
                  !app.buttons["account.confirm"].firstMatch.exists else { throw Problem.unexpected(stage) }
            themed(app, "13-icloud")
            let providers = app.buttons["account.providers"].firstMatch
            try reveal(providers)
            providers.tap()
            try require(other)
            stage = "pairing"
            let pairing = URL(string:"dayfold://connect?server=https%3A%2F%2Fmail.example.test")!
            app.open(pairing)
            let notice = app.alerts.firstMatch
            try require(notice)
            let server = notice.staticTexts.matching(NSPredicate(format:"label CONTAINS %@", "https://mail.example.test")).firstMatch
            try require(server)
            capture(app, "09-pairing")
            notice.buttons["Cancel"].tap()
            try require(other)
            other.tap()
            stage = "address"
            try enter(app.textFields["account.email"].firstMatch, "test@example.org")
            stage = "imap"
            try enter(app.textFields["account.imap"].firstMatch, "imap.example.org")
            stage = "password"
            try enter(app.secureTextFields["account.secret"].firstMatch, "testonly")
            themed(app, "02-form")

            // The TEST server refuses exactly the first Inbox sign-in. The
            // second attempt is a distinct, deliberate user action.
            stage = "refusal"
            try pressConnect()
            let error = app.staticTexts["account.error"].firstMatch
            try require(error, 25)
            guard error.label.contains("Inbox") else { throw Problem.unexpected(stage) }
            try reveal(error)
            themed(app, "03-refusal")

            stage = "sending"
            let sending = app.switches["account.sending"].firstMatch
            if !sending.exists || !sending.isHittable { app.swipeDown() }
            try reveal(sending)
            guard !app.textFields["account.smtp"].firstMatch.exists else { throw Problem.unexpected(stage) }
            sending.coordinate(withNormalizedOffset: CGVector(dx: 0.90, dy: 0.50)).tap()
            stage = "smtp"
            try enter(app.textFields["account.smtp"].firstMatch, "smtp.example.org")
            stage = "retry"
            try pressConnect()
            stage = "servers"
            // Restrict text checks to the confirmation, never the underlying
            // Form fields where the same hostnames have just been entered.
            let sheet = app.sheets.firstMatch
            let alert = app.alerts.firstMatch
            let prompt = sheet.waitForExistence(timeout: 3) ? sheet : alert
            try require(prompt)
            for text in ["Connect to both servers?", "imap.example.org", "smtp.example.org"] {
                let line = prompt.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
                try require(line)
            }
            let identified = prompt.buttons["account.acceptServers"].firstMatch
            // UIKit can expose SwiftUI confirmation actions by title alone.
            let accept = identified.exists ? identified : prompt.buttons["Connect"].firstMatch
            try require(accept)
            guard accept.label == "Connect" && accept.isEnabled else { throw Problem.unexpected(stage) }
            capture(app, "08-servers")
            accept.tap()
            // The accounts screen stays open so another mailbox can follow.
            stage = "added"
            let added = app.descendants(matching: .any)["accounts.added"].firstMatch
            try require(added, 45)
            guard added.label.contains("test@example.org"),
                  !app.buttons["accounts.another"].firstMatch.exists else { throw Problem.unexpected(stage) }
            themed(app, "10-added")
            app.buttons["accounts.done"].firstMatch.tap()
            try read(false)
            app.terminate()
            guard app.wait(for: .notRunning, timeout: 12) else { throw Problem.unexpected("terminate") }
            app.launch()
            // One interrupted check warns. Returning to the app rechecks at
            // once instead of leaving the warning up for the retry delay.
            stage = "interrupted"
            let warning = label("Mail couldn’t refresh")
            try require(warning, 45)
            capture(app, "11-interrupted")
            // Open another app. Home doesn't leave the app on the Duo simulator.
            let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
            settings.activate()
            guard app.wait(for: .runningBackground, timeout: 12) || app.state == .runningBackgroundSuspended
                else { throw Problem.unexpected(stage) }
            app.activate()
            settings.terminate()
            stage = "recovered"
            let cleared = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: warning)
            guard XCTWaiter.wait(for: [cleared], timeout: 25) == .completed else { throw Problem.unexpected(stage) }
            capture(app, "12-recovered")
            try read(true)
            app.terminate()
            print("TEST Direct restored reader " + DirectFixture.nonce)
        } catch {
            capture(app, "unexpected-" + stage)
            throw error
        }
    }
}
