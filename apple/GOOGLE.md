# Gmail in the Apple apps

Dayfold signs in to the mailbox itself. A profile or an email address from
an identity provider would only identify a person. Reading Gmail requires
separate Google consent for that account.

## Using an installed app

1. Choose **Google**. Leave sending off if you only want to read and organize.
2. Choose **Continue with Google**. Check the app name, account and requested
   permissions in Google's window. You can cancel.
3. On return, Dayfold verifies the address with Gmail before opening its
   Inbox. **Add another Google account** opens Google's account chooser again
   straight away. The chooser lists accounts already signed in to your browser.
   Choose **Done** when you have them all. You can return through
   **Settings → Mail accounts → Manage accounts**.
   Each sign-in belongs to one device. Choose **Reconnect or change access**
   to change whether that account can send.
4. Disconnect in the same screen to forget that device's credential. To
   withdraw your permission at Google, review [Google Account connections](https://myaccount.google.com/connections).

If Google is missing from the picker, the build has no native Google client.
Use your existing Dayfold server or ask the app distributor about availability.
Never give someone else your password, authorization code or token.

## Configuring a build

These steps are for the developer of a distribution. A person using a
configured app does not need to open Google Cloud.

1. Set the same bundle identifier for the two targets in `apple/project.yml`.
   Choose identifiers and a signing team belonging to your distribution.
   Use a [Google Cloud project](https://console.cloud.google.com/projectselector2/home/dashboard)
   dedicated to that application and environment. Enable the
   [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com).
2. In [Google Auth Platform](https://console.cloud.google.com/auth/overview),
   enter the app name, monitored support address, developer contact and
   required brand information. Under **Audience**, select **External** for
   ordinary personal accounts. Keep prerelease access in **Testing** and
   list only authorized test users. A test-user listing is separate from
   the person's authorization to read mail.
3. Add the scopes below in **Data Access**. Under **Clients → Create client**,
   choose **iOS** for the [two Apple targets](https://developers.google.com/identity/sign-in/ios/start-integrating).
   Match the bundle ID exactly and supply the correct Apple team and app
   identifiers when applicable. A server's Web or Desktop client has a
   different callback and cannot be used here.
4. Copy the source to a private folder outside Git, so your client ID stays
   out of the repository. From its `apple/` folder run
   `python3 -IB configure_google.py`. Paste only the
   **public iOS client ID** at its prompt. The utility adds `GIDClientID`
   and the reversed URL scheme to both targets, preserving the setup link.
   It stops on a conflicting registration. It has no network calls.
   Run `python3 -IB configure_google.py --check` with the same ID. Review
   `project.yml` and regenerate the project with `xcodegen generate`.
   Keep client secrets, downloaded credentials and tokens out of the tree.
5. Build and sign the apps. Run the [offline checks](Tests/Google/README.md)
   first. In an authorized TEST account, check cancellation, read-only sign-in,
   reopening, reconnecting and removal. Test sending only with a separate
   explicit authorization and a controlled TEST recipient. Verify each Apple
   target independently.

## What Google sees

The app uses an OS authentication session with a fresh state and PKCE S256
challenge. The session shares sign-ins with your browser, so an account you
use at Google in Dayfold can stay signed in there. The callback is the reversed public client ID followed by
`:/oauth2redirect`. Google supplies short-lived access and a refresh token.
The device talks directly to Google's token endpoint and Gmail API. The
refresh token goes into the device's Keychain. There is no embedded client
secret or hosted token relay.

| Permission | When requested | What Dayfold does |
| --- | --- | --- |
| `https://www.googleapis.com/auth/gmail.readonly` | Every connection | Verifies the Gmail address, reads recent Inbox previews and loads the original when opened. The permission itself covers reading all mail. |
| `https://www.googleapis.com/auth/gmail.send` | Only when sending is selected | Sends a single reviewed message after confirmation. |

The client requests no permission to modify folders, delete, manage labels
or change settings. Local flags, read marks, drafts and archive choices live
in Dayfold. A grant previously issued to a different client is independent.

Google [limits testing access](https://support.google.com/cloud/answer/15549945)
to test users and expires authorizations with Gmail scopes after seven days.
Before a public launch, use a separate production project, publish accurate
home and privacy pages on a verified domain, and complete the applicable
[restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification).
Google classifies [read access as restricted and sending as sensitive](https://developers.google.com/workspace/gmail/api/auth/scopes).
Sending Gmail data through a backend can introduce a separate assessment.
Recheck Google's requirements before offering a hosted service. The
[self-hosted setup](../SETUP.md) uses the server operator's Google project.
