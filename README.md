# Dayfold

A private, self-hosted inbox for multiple Gmail and IMAP accounts. See why a message needs attention, read it as plain text and decide what to do next. Pins, reminders and Done live in Dayfold. Your provider's labels, flags and read status stay unchanged.

[Explore the layouts](https://zach-highley.github.io/dayfold-mail/) · [Quick start](#quick-start) · [Apple clients](apple/README.md) · [Security](SECURITY.md)

![Dayfold in the Harbor layout with a fictional TEST inbox](docs/harbor.png)

## Quick start

Use a trusted, single-user Linux or macOS computer with Node.js 22.24 or later and Python 3.11 or later. The server uses built-in modules and the Python standard library. No npm install is required.

```sh
git clone https://github.com/zach-highley/dayfold-mail.git
cd dayfold-mail
node --no-warnings server.cjs
```

1. Keep the terminal in the foreground. Pick Google (`g`) or IMAP (`i`) and enter the account's primary address. Leave sending off for read-only use.
2. Connect the account using the instructions below. Repeat for each additional inbox.
3. After the first sync, open [Dayfold on this computer](http://127.0.0.1:8811). Check that each expected account appears. Large inboxes can take time to load.
4. Stop the server with **Ctrl+C**. Reconnect accounts each time you start it. Local choices and drafts persist under `~/.local/state/dayfold-mail`.

### Google

Follow Google's [Gmail API setup](https://developers.google.com/workspace/gmail/api/quickstart/python#set_up_your_environment) through creation of a **Desktop app** OAuth client. Enable the Gmail API, configure the consent screen and include your account in the audience. Save the downloaded client JSON in a private folder outside this checkout.

Enter the file path when prompted. Sign in through the system browser on the same computer. Dayfold requests [`gmail.readonly`](https://developers.google.com/workspace/gmail/api/auth/scopes), plus `gmail.send` only if you opted in. The account and granted permissions must match. If they differ, check which account you selected and whether the client is dedicated to Dayfold.

### IMAP

Use the server names and credentials supplied by your provider. Enter the IMAP host, TLS port (usually `993`), login and app password. The password prompt hides what you type. For sending, supply the SMTP host, port, login and TLS mode. Choose `ssl` for implicit TLS or `starttls` when required by your provider.

IMAP and SMTP share one app password. Providers requiring separate passwords or OAuth-only IMAP access need a different connector. Use the Google option for Gmail.

## Work through the inbox

Choose **Harbor** for three panes, **Nightshift** for a denser dark view or **Paper** for reading. Open **Today** for a summary. Focus uses pins, returning reminders and recent keyword matches. Check the rest of the inbox too. Subject lines and short previews can miss context.

| Action | Keyboard |
| --- | --- |
| Commands | Cmd+K or Ctrl+K |
| Search | / |
| Next or previous message | J or K |
| Pin, Later, Done | F, H, E |
| Compose or reply | C or R |
| Shortcuts | ? |

Search headers and previews with phrases and filters. Try `from:"Maya Chen" is:unread`, `account:home -is:done`, or `subject:booking after:2026-01-01`. Dates use your local time zone.

On touchscreens, swipe right for Later or left for Done. Reopen Later or Done to change your choice. Automatic cleanup is off by default. When enabled, it moves only tightly matched read Gmail sale notices older than 30 days to Done in Dayfold. A missing date, uncertain sender, reply, flag or other protected signal keeps mail visible. Review or undo in Settings. Standard IMAP lacks the same promotion evidence and stays manual.

Sending requires account opt-in and a separate confirmation for each message. Check the sender, recipients and text before confirming. If acceptance is uncertain, check with your provider before trying again. Dayfold never retries a send automatically.

## Counts and optional AI

Run `node brief.cjs` in another terminal for a JSON report of counts and freshness. Check the report status before relying on the counts. The command omits message text and addresses. Share its output with an agent only if you want it to see those totals.

AI is off by default. With a trusted local Ollama service running `gpt-oss:20b`, enable it in **Settings**. A daily brief uses up to 12 recent previews. A reply suggestion uses the selected preview. Each can include the sender's name, subject and snippet. IMAP previews may contain only headers. Check every suggestion before using it. Dayfold has no hosted AI fallback.

## Apple clients

The [SwiftUI clients](apple/README.md) load the same web interface in a private WebKit session. Build from source with Xcode and XcodeGen. The Mac client can open `http://127.0.0.1:8811` on the Mac running the server. The iPhone and iPad client requires a separately secured HTTPS server. The included server listens only on this computer and provides no LAN or phone access.

## Offline tests

Run these from the checkout. The connector tests use synthetic providers and mock delivery.

```sh
node --test test-connector.cjs
python3 -I -B test_connect.py
python3 -I -B providers/test_google_auth.py
python3 -I -B providers/test_gmail.py
python3 -B -m unittest providers.test_standard_mail
```

For the optional browser checks, make Playwright and its Chromium browser available to Node, then run `node test-ui.cjs`. Synthetic tests cannot verify your provider's sign-in, mailbox contents or delivery.

[MIT license](LICENSE)
