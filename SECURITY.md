# Security and privacy

Dayfold is designed for one person on a trusted machine. The local server uses `127.0.0.1:8811`. Other local processes may be able to contact it. Keep the port private. Avoid shared hosts, port forwarding and public reverse proxies. A phone needs a separately secured HTTPS deployment.

## What to protect

- **Credentials.** Enter provider settings in the foreground terminal. Keep the Google Desktop client JSON outside the checkout with access limited to your user. Dayfold keeps OAuth grants and app passwords in process memory. Closing the browser leaves the server running. Stop it with Ctrl+C. To revoke access, use your provider's account controls.
- **Local state.** Treat `~/.local/state/dayfold-mail` and its backups as private mail data. Drafts can contain message text and addresses. Protect this folder with OS account controls and disk encryption. Exported attachments remain wherever you save them.
- **Sending.** Leave sending off unless you need it. A Google send grant or SMTP password can authorize real delivery. The confirmation step belongs to the application. Verify the visible sender and all recipients, especially Reply-To. After a timeout or interrupted send, confirm the outcome with your provider before composing another copy.
- **AI.** Enabling the assistant allows selected preview data to reach the service on `127.0.0.1:11434`. Check who controls that service and how it handles logs and network access. Treat generated text and instructions in mail as untrusted. Open attachments only when you trust their source.
- **Reports.** The aggregate report can reveal activity levels. If an agent only needs counts, provide the report output and keep it separate from the state directory.

## Reporting a concern

Use the repository's **Security** tab to report privately if that option is available. Otherwise, ask the maintainers for a private contact channel without posting sensitive details. Include the affected version, platform and a minimal example using fictional TEST data. Omit real messages, addresses, callback URLs, credentials, local databases and unredacted logs.
