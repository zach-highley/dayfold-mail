# Device engine TEST checks

Run from the repository root. Both checks use fictional mail, local storage, and a memory-only provider. They require no account, authorization, network connection, or running Dayfold service.

## Module and transport tests

Use Node 22.24 or newer.

    node --no-warnings --test apple/Tests/Engine/test-engine.cjs

The test runs the production bootstrap and bundled modules in a fresh VM with Node SQLite and Node implementations of the native digest and UUID callbacks. It covers projection, stale data, revision conflicts, local cleanup, concurrent reads, account changes, files, review expiry, single-use sends and unconfirmed delivery. The restart case reopens disposable SQLite files. The other tests use in-memory databases.

## Apple framework and restart tests

On macOS with the Xcode command-line tools, compile a standalone executable. Keep the TEST flag out of application builds. The argument points to the source tree so the executable can load exactly the modules normally packaged as app resources.

    (
      set -eu
      tmp=$(mktemp -d)
      trap 'rm -f "$tmp/engine-test"; rmdir "$tmp"' EXIT
      swiftc -swift-version 5 -D DAYFOLD_ENGINE_TEST -parse-as-library \
        apple/Shared/Engine/*.swift apple/Tests/Engine/EngineTests.swift \
        -o "$tmp/engine-test"
      "$tmp/engine-test" "$PWD"
    )

The executable uses JavaScriptCore, CryptoKit and Apple SQLite. It checks the native callbacks, binary and empty attachments, and an account change during a simulated send. A fresh engine opens the same temporary databases and verifies the draft, attachment, read mark and manual flag. It also verifies that the previous snapshot and send approval are unavailable after restart. Temporary mail data is removed on exit.

Test resource inclusion, provider sign-in and document permissions separately in the signed Apple clients.
