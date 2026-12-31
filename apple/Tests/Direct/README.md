# Direct Inbox system TEST

Run on an otherwise idle Mac with Xcode, XcodeGen, Python 3.10+, OpenSSL
and a matching simulator runtime. Reserve the host's build slot first.
Keep the original repository layout, including `public` and the JavaScript
modules next to `apple`. From `apple/` run the following command.

```sh
python3 -IB Tests/Direct/run_direct.py --output "$(mktemp -d)/Direct" --device duo --appearance light
python3 -IB Tests/Direct/run_direct.py --output "$(mktemp -d)/Direct" --device phone --appearance dark
```

The runner prints its private output directory before starting. It requires
a new path outside the source tree. It creates and removes one disposable
iPhone. An ephemeral TEST CA is trusted only by that new simulator. No
external mailbox, real login, Keychain export or existing device is needed.

### Scope

The runner copies the app's Shared directory, project specification and
bundled resources to scratch space. It checks the exact source of the
standard mailbox constructor call in the copied `MailLogin.adapter()` before
injecting a factory there. Only the two expected TEST host/port pairs can
create an Apple stream, both to a loopback TLS listener. The XcodeGen test
spec gives the app a fresh `org.dayfold.mail.TESTGuest.x…` bundle ID.
Default TLS trust, Keychain, mail parsing, the bundled web client and
JavaScriptCore logic all run as implemented in the app. No production
endpoint or provider interoperability is exercised.

The runner sets appearance with simctl before the app launches. Use
`duo` with iOS 27.1, `phone` with 26.5 (iPhone 17 Pro), or `max`
with 27.0 (iPhone 18 Pro Max). Verify the screenshots visually.

XCUITest opens a synthetic setup link, checks the server address and
cancels the prompt. It chooses Other Mail Account, types a fictional account and password,
and tries a read-only sign-in. The IMAP fixture deliberately refuses that
first attempt. The test enables sending, enters the outgoing hostname and
taps Add Account again. It verifies that the confirmation displays both
hostnames before choosing Connect. SMTP only allows EHLO, authentication and QUIT.
The first check after the relaunch loses its connection. The warning must
appear, then clear when the app leaves the screen and returns.
Any attempted submission fails the test. The accounts screen must stay open,
show the new mailbox and close with Done. The first 2,048 body bytes exclude
a unique marker. Opening the row must render the full marker. The test
terminates the app, relaunches it without entering credentials, then reads
the same original again.

### Evidence

- `Direct.log` and `Direct.xcresult` contain the isolated Xcode test run.
- `events.json` records only the listener event names. Expect a refusal, a
  preview, a single SMTP quit and at least two full IMAP reads. Additional
  preview refreshes after setup are allowed.
- `captures/` contains native app PNGs of the chooser, form, expected
  refusal, accounts screen, Inbox and reader in the requested appearance, plus the
  server confirmation, restored Inbox and second read. An unexpected step failure may include
  a named app screenshot. The runner does not capture the host display.
- `device.txt` identifies the single TEST simulator for recovery after
  interruption. The runner normally shuts down and deletes it itself.

A preimage check failure means the constructor changed. Review the call
before updating the fixture. A successful run ends with
`TEST PASS Direct iPhone Inbox, SMTP verification and Keychain relaunch`.
This integration test is independent of release sign-in gates.
