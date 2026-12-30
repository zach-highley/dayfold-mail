# Device setup link TEST

Run from the repository root. The standalone parser test uses Foundation on macOS with Xcode selected.

```sh
(
  set -eu
  scratch="$(mktemp -d)"
  trap 'rm -f "$scratch/device-link" && rmdir "$scratch"' EXIT
  xcrun swiftc -parse-as-library apple/Shared/ServerOrigin.swift \
    apple/Shared/Accounts/DeviceLink.swift apple/Tests/Accounts/DeviceLinkTests.swift \
    -o "$scratch/device-link"
  "$scratch/device-link"
)
node test-device-link.cjs
```

With Playwright and both browser engines installed, run the optional offline layout checks.

```sh
ENGINE=webkit node test-device-link.cjs
ENGINE=chromium node test-device-link.cjs
```

These TEST cases use fictional origins and an in-memory HTTP handler. They check the canonical HTTPS address, the peer gate and the app handoff. The browser checks leave the link unopened. Signed app URL registration and user confirmation require separate device validation.
