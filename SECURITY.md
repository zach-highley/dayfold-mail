# Security and privacy

Dayfold is a single-user application. Anyone who can use your server can read mail, edit drafts, change connections and initiate sends on connected accounts. Use a trusted computer with disk encryption and a private OS account.

## Network boundary

The included server listens on `127.0.0.1:8811`. Local processes may reach it. The browser origin checks are additional safeguards. They do not authenticate local processes. Keep this port off shared hosts and public networks. Never forward it or put it behind an open reverse proxy.

The Apple apps can connect to a separately administered Dayfold deployment. A remote deployment needs its own device or user authentication and a valid HTTPS certificate. Enforce authorization before serving any resource, including the OAuth callback. Pin the intended public origin in the handler. Do not rely on client-supplied forwarding headers. Never log request bodies, OAuth query strings, attachments or response data. The phone and Mac clients trust the code served by the exact configured origin. Use only servers you control.

## Sensitive data

- **Temporary sign-ins** keep authorization in process memory. Closing a tab leaves the server running. Stop the foreground process with Control+C.
- **Saved sign-ins** keep refresh tokens or mail passwords in the server's OS credential vault. Account setup can import a dedicated Google client configuration. It is stored on disk at `~/.local/state/dayfold-mail/direct/google-client.json` with owner-only permissions. Protect the original download, the client secret, the OS login and all backups. Dayfold never overwrites an existing client from the setup panel.
- **Local files** under `~/.local/state/dayfold-mail` include addresses, message metadata, previews, saved drafts and files, choice history, sync state and submission records. Keep the directory private in either mode. Disconnecting a provider leaves local data and backups. Downloaded attachments remain where you export them. Treat message text, links and files as untrusted.
- **Reports** from `node brief.cjs` omit message text and addresses. Activity counts and times can still be sensitive. Give agents the narrowest report necessary. Keep credentials, live data and the state folder out of repositories and support requests.

## Reading untrusted messages

A bounded parser converts supported markup to text runs, buttons and picture references. The client creates its own document elements. It ignores sender styles, active content and arbitrary HTML. Support for formatted messages is intentionally incomplete. Unrecognized or excessive markup can fall back to plain text.

Inline pictures can load from the authorized server. Opening a message alone does not request sender-hosted pictures. Choosing **Load Pictures** lets the client request images over HTTPS for that message. This can disclose your IP address, request time and identifiers the sender included in the URL. The browser uses its network and cookie settings and can follow redirects. Native clients use stricter request and image limits. Do not request pictures from untrusted senders. Opening an external link starts a separate browser or app session subject to its own policies.

## Mail and AI

The server retrieves mail with your provider credentials. Review the sender, Reply-To destination, all recipients, body and subject before you confirm a send. SMTP and mail passwords can confer broader privileges than the app uses. After an interrupted or uncertain send, check the provider before you compose another copy. Dayfold never automatically resubmits a message.

On compatible Apple devices, Dayfold can use Apple's on-device model with your permission for a particular server. A recent preview can contain confidential information. The app can sync suggested categories and drafts you save to your server. It gives the model no sending tools and has no external AI fallback. Treat generated text as a suggestion. Turn off the beta in **Settings → AI & privacy** to stop future processing on that device.

To revoke access, disconnect the account in Dayfold and remove the grant or app password with the provider. If a device is lost, restrict its server access immediately. [Setup](SETUP.md) describes the supported sign-in modes.

## Reporting a concern

Use the repository's **Security** tab to report privately if available. Otherwise, request a private contact channel without posting sensitive details. Include the affected version, platform and a minimal example with fictional TEST data. Omit real messages, addresses, authorization links, credentials, local databases and unredacted logs.
