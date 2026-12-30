# Dayfold for Apple devices

Generate the shared SwiftUI project on a Mac with Xcode and XcodeGen installed.

```sh
cd apple
xcodegen generate
open Dayfold.xcodeproj
```

Use the **Dayfold-iOS** scheme for iOS 17 or later and **Dayfold-macOS** for macOS 14 or later. Choose your own signing team for physical devices. The generated Xcode project and signing settings stay out of version control.

## Connect

Enter the trusted Dayfold server origin, including its port if needed. For example, use `https://mail.example.org:8443`. The Mac app also permits HTTP for a server running on that Mac at `localhost`, `127.0.0.1`, or `[::1]`. Use a valid HTTPS certificate for remote connections. Do not include a path, password, token, or account in the address.

Administrators can set the string key `DayfoldServerURL` in managed app configuration or forced preferences. A regular, editable user default with the same key supplies a starting address. The toolbar opens server settings and reloads the current server. Disconnect clears the saved address and ends the browser session. A managed device can restart its session while keeping its assigned address.

The client loads the existing Dayfold interface through a nonpersistent web view. The server provides mail access and authentication. Navigation stays on the configured origin. Use the server's own attachment controls to save files up to 25 MiB through the system file picker. Downloading temporarily stages data in the app's sandbox. A saved copy remains wherever you export it.

## Mail controls

The Mac toolbar has Today, Commands, Compose and Reload. On iPhone and iPad, open the ellipsis menu for Today, Commands and Reload. Use the pencil in the inbox to compose.

| Shortcut | Action |
| --- | --- |
| ⌘N | Compose |
| ⌘K | Commands |
| ⌘R | Reload |
| ⌘, | Server settings |

A mail dialog stays open when you use another mail shortcut. If the composer or send review is open, Dayfold asks before reloading or going to server settings. Choose **Keep editing** and save your draft first. While a save or submission is in progress, wait for the result before changing the connection.

## Offline checks

Run the URL checks without starting a server or opening mail.

```sh
out=$(mktemp -d)
xcrun swiftc Shared/ServerOrigin.swift Tests/OriginTests.swift -o "$out/origin-tests"
"$out/origin-tests"
```

Both targets use the same bundle identifier for a shared store record. Set a unique identifier on both targets and choose your own signing team before distributing a fork.
