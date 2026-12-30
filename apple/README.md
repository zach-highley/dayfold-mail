# Dayfold for Apple devices

Generate the shared SwiftUI project on a Mac with Xcode 26 or newer and XcodeGen installed.

```sh
cd apple
xcodegen generate
open Dayfold.xcodeproj
```

Use the **Dayfold-iOS** scheme for iOS 17 or later and **Dayfold-macOS** for macOS 14 or later. Choose your own signing team for physical devices. The generated Xcode project and signing settings stay out of version control.

## Connect

Enter the trusted Dayfold server origin, including its port if needed. For example, use `https://mail.example.org:8443`. The Mac app also permits HTTP for a server running on that Mac at `localhost`, `127.0.0.1`, or `[::1]`. Use a valid HTTPS certificate for remote connections. Do not include a path, password, token, or account in the address.

Administrators can set the string key `DayfoldServerURL` in managed app configuration or forced preferences. A regular, editable user default with the same key supplies a starting address. The gear opens Settings. Use Server settings to change the address and Reload to refresh the current session. Disconnect clears the saved address and ends the browser session. A managed device can restart its session while keeping its assigned address.

The client loads the existing Dayfold interface through a nonpersistent web view. The server provides mail access and authentication. Navigation stays on the configured origin. Use the server's own attachment controls to save files up to 25 MiB through the system file picker. Downloading temporarily stages data in the app's sandbox. A saved copy remains wherever you export it.

Configure email addresses in **Mail accounts**. Google sign-in opens in the system browser on your device. Return to Dayfold and check the account status. See [Connecting accounts](../SETUP.md) and the [server trust requirements](../SECURITY.md).

## Mail controls

The Mac toolbar has Today, Commands, Compose and Reload. On iPhone and iPad, open the ellipsis menu for Today, Commands and Reload. Use the pencil in the inbox to compose.

| Shortcut | Action |
| --- | --- |
| ⌘N | Compose |
| ⌘K | Commands |
| ⌘R | Reload |
| ⌘, | Settings |

Reply, Reply All and Forward live above the message. The F shortcut toggles a flag. The L shortcut opens the category picker. With automatic appearance, the reader uses Harbor in light mode and Nightshift in dark mode.

A mail dialog stays open when you use another mail shortcut. If the composer or send review is open, Dayfold asks before reloading or going to server settings. Choose **Keep editing** and save your draft first. While a save or submission is in progress, wait for the result before changing the connection.

## Apple Intelligence beta

On a [compatible device](https://support.apple.com/en-us/121115) with the model available, open **Settings → AI & privacy**. Turn on the beta and confirm the server address in the native dialog. Permission applies to this device and server. Only the main frame on that origin may request a brief, a suggested reply or a category. Disabling the beta cancels work in progress. Categories already saved to the server remain available.

The feature uses [Foundation Models](https://developer.apple.com/documentation/foundationmodels/systemlanguagemodel) on iOS 26 and macOS 26 or later. If the model is missing, busy or declines a request, ordinary mail and deterministic categories still work. Review generated text before using it.

## Offline checks

Run the URL checks without starting a server or opening mail.

```sh
out=$(mktemp -d)
xcrun swiftc Shared/ServerOrigin.swift Tests/OriginTests.swift -o "$out/origin-tests"
"$out/origin-tests"
```

Test input limits without generating text. Add the last command on a supported Mac to classify fictional TEST mail and generate a brief and reply. The model's answers can vary.

```sh
xcrun swiftc -swift-version 5 -parse-as-library Shared/DeviceIntelligence.swift Tests/IntelligenceTests.swift -o "$out/intelligence-tests"
"$out/intelligence-tests"
"$out/intelligence-tests" --generate
```

## Distribution

Both targets use the same bundle identifier for a shared store record. Set a unique identifier on both targets and choose your own signing team before distributing a fork.

Both targets include a privacy manifest for UserDefaults access. The Apple apps use the operating system's networking and TLS. They ship no custom encryption. Review [Apple's export guidance](https://developer.apple.com/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption/) and app privacy answers again if you change the code, dependencies or hosting.
