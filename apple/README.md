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

The app checks the address when you choose **Connect** or **Reconnect**. It requests the root page headers without cookies or credentials. Dayfold servers identify a compatible version with `X-Dayfold-Protocol: 1`. For older servers, the app may read up to 32 KiB of the root HTML and offer **Connect to older version** if it recognizes the mail interface. This checks compatibility. Only connect to a server you trust.

The server can present a same-origin sign-in page at `/` before displaying your inbox. Serve the HTML with status 200 and the protocol header. After authentication, reload the root page. Redirects to other login pages and native HTTP password prompts are blocked. Check the address, private network access, certificate and server permissions if setup fails. The app keeps your previous address until the new connection check succeeds.

Administrators can set the string key `DayfoldServerURL` in managed app configuration or forced preferences. A regular, editable user default with the same key supplies a starting address. The gear opens Settings. Use Server settings to change the address and Reload to refresh the current session. Disconnect clears the saved address and ends the browser session. A managed device can restart its session while keeping its assigned address.

**Privacy** and **Support** are available on the connection screen and under **Server settings**.

The client loads the existing Dayfold interface through a nonpersistent web view. The server provides mail access and authentication. Navigation stays on the configured origin. Use the server's own attachment controls to save files up to 25 MiB through the system file picker. Downloading temporarily stages data in the app's sandbox. A saved copy remains wherever you export it.

Configure email addresses in **Mail accounts**. Google sign-in opens in the system browser on your device. Return to Dayfold and check the account status. See [Connecting accounts](../SETUP.md) and the [server trust requirements](../SECURITY.md).

## Attach files to a draft

Choose a sender that supports attachments, then select **Attach files**. On Mac, choose files in the system Open panel and select **Attach**. On iPhone and iPad, use the system file or photo chooser. You can add up to five files totaling 8 MiB. Review the attachment list before sending.

Selected files are saved with the draft on your configured server. Canceling the chooser keeps the current list. Forwarding starts without attachments. Add any files you want to include yourself.

The native client loads the Dayfold page only at the root of the configured server. WebKit uses the [system picker on iOS](https://developer.apple.com/documentation/webkit/wkuidelegate/webview(_:runopenpanelwith:initiatedbyframe:completionhandler:)). On Mac, the app presents an [Open panel](https://developer.apple.com/documentation/appkit/nsopenpanel) for the main document and cancels an outstanding request on navigation. The client does not expose a file path or disk access API to page scripts.

## Inspect a link

Tap a link in a message to inspect the destination. Choose **Copy address**, **Cancel**, or **Open in browser**. Dayfold limits opening to HTTP and HTTPS addresses with ordinary public domain names and standard ports. Some addresses, including IP literals, internationalized domains and private service names, are available only to copy.

Choosing **Open in browser** asks the system to look up the hostname. Dayfold declines the request if any returned address is private or the lookup fails. The system handles subsequent navigation, including redirects. A public address can still lead to a harmful site. Check the full address before continuing.

## Pictures in a message

Dayfold can display pictures included in the message. Pictures hosted elsewhere stay off until you tap **Load Pictures** for that message. Loading them can reveal your IP address and the time you opened the message to the sender. Even a picture address can identify you.

The native app requests up to eight distinct public HTTPS pictures, two at a time. It sends no cookies, credentials or referring address and follows no redirects. It accepts JPEG, PNG, GIF and WebP images up to 1 MiB and 8 megapixels. The app displays a resized still image. If a request is blocked, times out or exceeds a limit, the reader shows the description or “Picture unavailable.”

## Mail controls

The Mac toolbar has Daily Brief, Commands, Compose and Reload. On iPhone and iPad, open the ellipsis menu for Daily Brief, Commands, Get Mail and Reload. Use the pencil in the inbox to compose. **Daily Brief** opens a summary of recent inbox activity.

| Shortcut | Action |
| --- | --- |
| ⌘N | Compose |
| ⌘K | Commands |
| ⌘R | Reply |
| ⇧⌘R | Reply All |
| ⇧⌘F | Forward |
| ⇧⌘N | Get Mail |
| ⌘, | Settings |

**Get Mail** refreshes the inbox from your server without reloading the page. **Reload** starts a new page load. The Message menu uses the active window and honors the availability of the selected message’s actions. Reply, Reply All and Forward open an editable draft. Sending still requires review and confirmation.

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
xcrun swiftc -swift-version 5 -parse-as-library Shared/ServerOrigin.swift Shared/ServerCheck.swift Tests/ServerCheckTests.swift -o "$out/server-tests"
"$out/server-tests"
xcrun swiftc -swift-version 5 -parse-as-library Shared/ServerOrigin.swift Shared/AttachmentPicker.swift Tests/AttachmentPickerTests.swift -o "$out/panel-tests"
"$out/panel-tests"
xcrun swiftc -swift-version 5 -parse-as-library Shared/ServerOrigin.swift Shared/BrowserAddress.swift Tests/BrowserAddressTests.swift -o "$out/link-tests"
"$out/link-tests"
xcrun swiftc -swift-version 5 -parse-as-library Shared/ServerOrigin.swift Shared/BrowserAddress.swift Shared/PictureData.swift Shared/PictureLoader.swift Tests/PictureTests.swift -o "$out/picture-tests"
"$out/picture-tests"
```

Run `python3 Tests/test_server_check.py` on Mac to verify connection checks against a disposable loopback fixture. With Playwright and WebKit installed, run `node Tests/test-mail-controls.cjs` to check the shortcut guards against the real inbox markup using intercepted TEST requests.

To check authenticated inline pictures in WebKit on Mac, run `python3 Tests/test_picture_reader.py`. It starts a temporary loopback server, requests a TEST icon using a disposable cookie and verifies that the real reader displays the image as a same-origin blob.

Test input limits without generating text. Add the last command on a supported Mac to classify fictional TEST mail and generate a brief and reply. The model's answers can vary.

```sh
xcrun swiftc -swift-version 5 -parse-as-library Shared/DeviceIntelligence.swift Tests/IntelligenceTests.swift -o "$out/intelligence-tests"
"$out/intelligence-tests"
"$out/intelligence-tests" --generate
```

## Distribution

Both targets use the same bundle identifier for a shared store record. Set a unique identifier on both targets and choose your own signing team before distributing a fork.

Both targets include a privacy manifest for UserDefaults access. The Apple apps use the operating system's networking and TLS. They ship no custom encryption. Review [Apple's export guidance](https://developer.apple.com/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption/) and app privacy answers again if you change the code, dependencies or hosting.
