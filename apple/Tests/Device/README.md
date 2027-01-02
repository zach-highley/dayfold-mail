# On-device Inbox TEST

Use a dedicated Mac test slot with Xcode, XcodeGen and Python 3.10 or later.
From the repository's `apple` directory, run the host test with a new private
output directory outside the source tree.

```sh
python3 -IB Tests/Device/run_local.py --output "$(mktemp -d)/Reader"
```

The runner copies the app and signed resource list into temporary storage,
adds a fictional mailbox inside that copy and verifies a unique TEST bundle
ID before launching the Mac app. Only the TEST process window is captured.
The test checks the local document, message, link button, native command,
composer and editor protection. This harness has no provider connection
and does not exercise a distribution signature.

For standalone checks on a Mac, stay in `apple` and use the same tools.

```sh
out="$(mktemp -d)"
sdk="$(xcrun --sdk macosx --show-sdk-path)"
xcrun swiftc -swift-version 5 -parse-as-library -import-objc-header Shared/InboxBridge.h \
  -Xcc "-I$sdk/usr/include/libxml2" -lxml2 Shared/MIME/*.swift Tests/MIME/MIMEChecks.swift \
  -o "$out/mime"
"$out/mime"
xcrun swiftc -swift-version 5 -parse-as-library -import-objc-header Shared/InboxBridge.h \
  -Xcc "-I$sdk/usr/include/libxml2" -lxml2 Shared/*/*.swift \
  $(find Shared -maxdepth 1 -name '*.swift' ! -name DayfoldApp.swift) \
  Tests/Accounts/RefreshTests.swift -o "$out/health"
"$out/health"
python3 -IB Tests/test_google_config.py
```

The second command covers retry delays, persisted reauthorization state,
offline draft ownership, the expiry of sending access and decoding a TEST
setup code using Apple's Vision framework.

See the [direct sign-in](../Direct/README.md), [provider](../Standard/README.md),
[Gmail](../Google/README.md), [engine](../Engine/README.md) and
[setup link](../Accounts/README.md) tests. With Node 22.24 or later and
Playwright available, run `ENGINE=webkit node test-device-ui.cjs` and
`ENGINE=chromium node test-device-ui.cjs` from the repository root.
These use a synthetic native bridge, capture no personal mail and reject
unexpected network requests.

## Concurrent Get Mail

From `apple/`, run `bash Tests/Device/check-refresh.sh` with the Mac build slot
reserved. It compiles a temporary TEST executable. A synthetic transport holds
one read open while two manual checks join it. The test verifies a single
retry for the skipped mailbox, no access for a refused account, and no send
access or cleanup eligibility for partial results. It loads the production
policy from the checkout, with disposable SQLite state and no network or Keychain.

The same test delays an original message while you select another one,
background the app, cancel the read, replace the snapshot entry or lose
the account connection. A late completion cannot replace a newer selection
or restore a cleared original. Reopening the current original reuses the
one native download. A failed MIME decode allows the next attempt to
download a fresh copy.
