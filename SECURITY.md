# Security and privacy

Dayfold is a single-user application. Anyone who can use your server can read mail, edit drafts, change connections and initiate sends on connected accounts. Use a trusted computer with disk encryption and a private OS account.

## Accounts on Apple devices

With a direct connection the app talks to the selected provider. Google uses the system authentication session and PKCE. For IMAP use a dedicated app password and check the incoming and outgoing hosts. The app requires encrypted connections. Sending is a separate setting. Checking an SMTP connection authenticates and quits without submitting mail.

Credentials are scoped to the installation and stored in the device-only Keychain while unlocked. A local app directory excluded from backup holds Inbox previews, drafts, attachment copies, submission records, retry state and preferences. Treat that directory as private. Previews older than 24 hours are excluded at refresh. The cache may retain older bytes until the next successful write. Dayfold holds an opened original in memory and may use temporary files for exports. Exported copies remain where you put them.

The signed app supplies the local interface. A separate JavaScriptCore context runs the shared filing and draft rules against SQLite. The local bridge accepts named actions from the bundled document. It never gives an email or a remote web page credentials or a provider command interface. The server mode uses a separate, temporary web session. Switching to it does not transfer device accounts or drafts.

Withdrawing a device connection removes its credential but keeps a binding to the account identity. Reconnecting that mailbox can recover local choices and drafts. A failed or expired check prevents sending. Check your provider before retrying an unconfirmed submission. Dayfold never automatically retries one.

## Reading history

Both modes can reuse up to eight previous messages in the current reader. This history stays in memory for at most two minutes from the start of each request, with a combined limit of 2,097,152 UTF-16 code units of serialized message data. A hidden page, new snapshot timestamp or changed account invalidates the history. The active view and the native reader’s single raw message are separate. The app discards that raw message on backgrounding. Each visit rebuilds the formatted view and checks picture permissions again. The history excludes downloaded pictures, attachment files and failed reads.

## Network boundary

The included server listens on `127.0.0.1:8811`. Local processes may reach it. The browser origin checks are additional safeguards. They do not authenticate local processes. Keep this port off shared hosts and public networks. Never forward it or put it behind an open reverse proxy.

The Apple apps can connect to a separately administered Dayfold deployment. A remote deployment needs its own device or user authentication and a valid HTTPS certificate. Enforce authorization before serving any resource, including the OAuth callback. Pin the intended public origin in the handler. Do not rely on client-supplied forwarding headers. Never log request bodies, OAuth query strings, attachments or response data. The phone and Mac clients trust the code served by the exact configured origin. Use only servers you control.

The optional HTTPS setup page at `/connect` has the same peer and hostname checks. It contains the configured server address alone. A custom URL scheme is a convenience for opening the app. Treat a setup link or code like a private network address and check it on the receiving device. No authentication material belongs in this link.

## Sensitive data

- **Temporary sign-ins** keep authorization in process memory. Closing a tab leaves the server running. Stop the foreground process with Control+C.
- **Saved sign-ins** keep refresh tokens or mail passwords in the server's OS credential vault. Account setup can import a dedicated Google client configuration. It is stored on disk at `~/.local/state/dayfold-mail/direct/google-client.json` with owner-only permissions. Protect the original download, the client secret, the OS login and all backups. Dayfold never overwrites an existing client from the setup panel.
- **Local files** under `~/.local/state/dayfold-mail` include addresses, message metadata, previews, saved drafts and files, choice history, sync state and submission records. Keep the directory private in either mode. Disconnecting a provider leaves local data and backups. Downloaded attachments remain where you export them. Treat message text, links and files as untrusted.
- **Reports** from `node brief.cjs` omit message text and addresses. Activity counts and times can still be sensitive. Give agents the narrowest report necessary. Keep credentials, live data and the state folder out of repositories and support requests.

## Reading untrusted messages

Sender HTML is limited to 1 MiB and is never inserted into the page. The client parses it in an inert document and rebuilds only allowed elements and attributes inside a shadow root. Scripts, event handlers, forms, frames, SVG, media, web fonts and imports are dropped. Sender styles apply only inside that root. Values that could load a resource, fix content over the inbox or select the host are removed. The box clips its contents. The page's content security policy stays in force. If the original view is unavailable, a bounded parser converts supported markup to text runs, buttons and picture references.

Inline pictures load from the authorized server. With a Dayfold server, opening a message also requests its outside pictures. `pictures.cjs` accepts only HTTPS on port 443, resolves the host itself, refuses any private or reserved address, rechecks up to three redirects and returns only JPEG, PNG, GIF or WebP up to 6 MB. It sends no cookies, credentials or referring address. The sender can learn the server's address, the request time and identifiers in the URL. Without a server, nothing outside loads until you choose **Load Pictures**, and the native client applies its own stricter limits. Opening an external link starts a separate browser or app session subject to its own policies.

## Mail and AI

The device or server retrieves mail with your provider credentials. Review the sender, Reply-To destination, all recipients, body and subject before you confirm a send. SMTP and mail passwords can confer broader privileges than the app uses. After an interrupted or uncertain send, check the provider before you compose another copy. Dayfold never automatically resubmits a message.

On compatible Apple devices, Dayfold can use Apple's on-device model with your permission. The local Inbox and a connected server have separate authorizations. A recent preview can contain confidential information. In server mode the app can sync suggested categories and drafts you save to your server. It gives the model no sending tools and has no external AI fallback. Treat generated text as a suggestion. Turn off the beta in **Settings → AI & privacy** to stop future processing on that device.

To revoke access, disconnect the account in Dayfold and remove the grant or app password with the provider. If a device is lost, restrict its server access immediately. [Setup](SETUP.md) describes the supported sign-in modes.

## Reporting a concern

Use the repository's **Security** tab to report privately if available. Otherwise, request a private contact channel without posting sensitive details. Include the affected version, platform and a minimal example with fictional TEST data. Omit real messages, addresses, authorization links, credentials, local databases and unredacted logs.
