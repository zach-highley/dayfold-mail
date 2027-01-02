# Dayfold for Apple devices

The Apple apps can open a mailbox directly or use a private Dayfold server. A fresh installation starts with the email provider picker. Existing and managed installations keep their server address.

Generate the shared SwiftUI project on a Mac with Xcode 26 or newer and XcodeGen installed. Keep the complete repository together. Both app targets bundle the same interface and rules used by the server.

```sh
cd apple
xcodegen generate
open Dayfold.xcodeproj
```

Use the **Dayfold-iOS** scheme for iOS 17 or later and **Dayfold-macOS** for macOS 14 or later. Choose your own signing team for physical devices. The generated Xcode project and signing settings stay out of version control.

## Add a mail account on this device

Choose a provider. Leave **Send mail from this account** off to start read-only. To add another account or change sending access, open **Settings → Mail accounts → Manage accounts**. You can connect up to 12 accounts.

| Provider | What to use |
| --- | --- |
| iCloud Mail | Your @icloud.com, @me.com or @mac.com mailbox and an [Apple app-specific password](https://support.apple.com/en-us/102654). Keep the dashes. If necessary, try the full incoming address in Connection options. |
| Fastmail | Your Fastmail username and a [dedicated app password](https://www.fastmail.help/hc/en-us/articles/1500000279921-IMAP-POP-and-SMTP). Your plan must support IMAP. |
| Other Mail Account | Your provider’s IMAP hostname and app password. Secure incoming mail uses port 993. Optional sending requires the same app password and your full address at the SMTP server over TLS on 465 or STARTTLS on 587. Verify both hostnames before connecting. |
| Google | Available in builds with a [native Google client](GOOGLE.md). Choose an account in Google’s window. If this option is missing, use a configured Dayfold server. |

Never type a Google or Apple account password into an IMAP field. Providers that require their own OAuth flow, including Outlook.com, cannot be added by entering a password.

The app checks up to 200 recent IMAP Inbox messages or 50 Gmail Inbox messages per account. While active it checks again about every two minutes. **Get Mail** requests a fresh check. If only some previews load, you can read those while Dayfold holds sending and cleanup for that account. Use **Settings → Mail accounts → Manage accounts** and choose the account to check its last update. **Retry Get Mail** checks connected accounts again without asking you to sign in. If the provider refused the sign-in, use **Reconnect or change access**. A communication failure delays the next scheduled check. There is no background delivery or push service in this mode.

Drafts, attached files, read marks, flags and filter choices belong to this installation. Dayfold leaves the provider’s folders unchanged. Automatic cleanup starts off. Only a narrow set of confirmed, read Gmail promotions older than 30 days can qualify. IMAP previews alone never qualify. Keep access to your original mailbox for older messages, other folders and Sent.

**Disconnect from this device** removes the local credential and drops the account from the next preview cache. Drafts and choices stay available for a matching reconnect. Revoke the grant or password with the provider to end access there.

## Use a Dayfold server

Choose **Use a Dayfold server** to share filing choices and drafts across devices. If you already have local accounts, the same option is in **Manage accounts**. Switching leaves those accounts and drafts on the device. Disconnect from the server to return to them.

On an existing HTTPS connection choose **Settings → Mail accounts → Connect another device** if offered. From the native app, scan the code on a device that can reach the same server. In a browser, open the setup page on that device. Choose **Open in Dayfold** on a fresh installation and confirm the displayed server. A link only supplies an address. It cannot sign you in or replace a saved connection.

Enter the trusted Dayfold server origin, including its port if needed. For example, use `https://mail.example.org:8443`. The Mac app also permits HTTP for a server running on that Mac at `localhost`, `127.0.0.1`, or `[::1]`. Use a valid HTTPS certificate for remote connections. Do not include a path, password, token, or account in the address.

The app checks the address when you choose **Connect** or **Reconnect**. It requests the root page headers without cookies or credentials. Dayfold servers identify a compatible version with `X-Dayfold-Protocol: 1`. For older servers, the app may read up to 32 KiB of the root HTML and offer **Connect to older version** if it recognizes the mail interface. This checks compatibility. Only connect to a server you trust.

The server can present a same-origin sign-in page at `/` before displaying your inbox. Serve the HTML with status 200 and the protocol header. After authentication, reload the root page. Redirects to other login pages and native HTTP password prompts are blocked. Check the address, private network access, certificate and server permissions if setup fails. The app keeps your previous address until the new connection check succeeds.

Administrators can set the string key `DayfoldServerURL` in managed app configuration or forced preferences. A regular, editable user default with the same key supplies a starting address. The gear opens Settings. Use Server settings to change the address and Reload to refresh the current session. Disconnect clears the saved address and ends the browser session. A managed device can restart its session while keeping its assigned address.

**Privacy** and **Support** are available on the connection screen and under **Server settings**.

The client loads the existing Dayfold interface through a nonpersistent web view. The server provides mail access and authentication. Navigation stays on the configured origin. Use the server's own attachment controls to save files up to 25 MiB through the system file picker. Downloading temporarily stages data in the app's sandbox. A saved copy remains wherever you export it.

Configure email addresses in **Mail accounts**. Google sign-in opens in the system browser on your device. Return to Dayfold and check the account status. See [Connecting accounts](../SETUP.md) and the [server trust requirements](../SECURITY.md).

## Privacy manifest

Both targets include `Shared/PrivacyInfo.xcprivacy`. The published app can connect to a hosted TEST mailbox for App Review. Its shared records include the TEST account and address, messages, attachments and interactions. The hosting service also measures visits. The [privacy policy](https://zach-highley.github.io/dayfold-mail/privacy.html) describes storage and retention. Choosing a direct provider does not put personal mail in the TEST workspace.

Run `python3 -IB Tests/test_privacy.py` from this directory to check the declaration. For a fork, review your actual hosting and data practices and update the manifest, tests, website and App Store Connect answers together.

## Attach files to a draft

Choose a sender that supports attachments, then select **Attach files**. On Mac, choose files in the system Open panel and select **Attach**. On iPhone and iPad, use the system file or photo chooser. You can add up to five files totaling 8 MiB. Review the attachment list before sending.

Selected files stay with the draft, either on your device or on your configured server. Canceling the chooser keeps the current list. Forwarding starts without attachments. Add any files you want to include yourself.

The native client loads the bundled Inbox or the root of the configured server. WebKit uses the [system picker on iOS](https://developer.apple.com/documentation/webkit/wkuidelegate/webview(_:runopenpanelwith:initiatedbyframe:completionhandler:)). On Mac, the app presents an [Open panel](https://developer.apple.com/documentation/appkit/nsopenpanel) for the main document and cancels an outstanding request on navigation. The client does not expose a file path or disk access API to page scripts.

## Inspect a link

Tap a link in a message to inspect the destination. Choose **Copy address**, **Cancel**, or **Open in browser**. Dayfold limits opening to HTTP and HTTPS addresses with ordinary public domain names and standard ports. Some addresses, including IP literals, internationalized domains and private service names, are available only to copy.

Choosing **Open in browser** asks the system to look up the hostname. Dayfold declines the request if any returned address is private or the lookup fails. The system handles subsequent navigation, including redirects. A public address can still lead to a harmful site. Check the full address before continuing.

## Pictures in a message

Select a message to open the formatted version. A preview stays visible during a slow download. Choose **Plain text** to switch views. If only the preview is available, use **Try again** or reconnect the account when prompted.

Dayfold can display pictures included in the message. With a Dayfold server, pictures hosted elsewhere load through that server when you open the message. Without a server, they stay off until you tap **Load Pictures**, and loading them can reveal your IP address. Either way the sender can learn when you opened the message. Even a picture address can identify you.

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

**Get Mail** checks the provider or refreshes your server’s latest Inbox without reloading the page. **Reload** starts a new page load. The Message menu uses the active window and honors the availability of the selected message’s actions. Reply, Reply All and Forward open an editable draft. Sending still requires review and confirmation.

Reply, Reply All and Forward live above the message. The F shortcut toggles a flag. The L shortcut opens the category picker. With automatic appearance, the reader uses Harbor in light mode and Nightshift in dark mode.

A mail dialog stays open when you use another mail shortcut. If the composer or send review is open, Dayfold asks before reloading or going to server settings. Choose **Keep editing** and save your draft first. While a save or submission is in progress, wait for the result before changing the connection.

## Apple Intelligence beta

On a [compatible device](https://support.apple.com/en-us/121115) with the model available, open **Settings → AI & privacy**. Turn on the beta and confirm in the native dialog. Local and server sessions have separate permissions. Only the main frame on the chosen origin may request a brief, a suggested reply or a category. Disabling the beta cancels work in progress. Categories already saved remain available.

The feature uses [Foundation Models](https://developer.apple.com/documentation/foundationmodels/systemlanguagemodel) on iOS 26 and macOS 26 or later. If the model is missing, busy or declines a request, ordinary mail and deterministic categories still work. Review generated text before using it.

## Offline checks

The [device tests](Tests/Device/README.md) exercise the bundled reader, credentials, drafts and recovery. Follow the [direct iPhone guide](Tests/Direct/README.md) for a full TEST connection and relaunch. These tests never require provider credentials.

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

Both targets include a privacy manifest for preferences and app-container file metadata. The Apple apps use the operating system's networking and TLS. They ship no custom encryption. Review [Apple's export guidance](https://developer.apple.com/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption/) and app privacy answers again if you change the code, dependencies or hosting.
