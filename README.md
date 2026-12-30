# Dayfold Mail

One inbox for the accounts you already use. Dayfold is a self-hosted mail reader with a shared set of flags, drafts and automatic filters. The Mac, iPhone and iPad clients use the same server. Apple Intelligence can suggest categories, write a short brief and help you reply.

[Explore the interface](https://zach-highley.github.io/dayfold-mail/) · [Apple clients](apple/README.md) · [Privacy and security](SECURITY.md)

![Dayfold in Harbor with fictional TEST mail](docs/harbor.png)

## Quick start

Use a trusted, single-user machine with Node.js 22.24 or later and Python 3.11 or later. There are two ways to connect.

**Saved accounts** use the computer’s credential store. On Linux the system Python needs PyGObject and Secret Service bindings, with an unlocked default collection. On macOS put a Python environment with the PyObjC Security and LocalAuthentication frameworks on your PATH. See the [setup guide](SETUP.md) for commands.

```sh
git clone https://github.com/zach-highley/dayfold-mail.git
cd dayfold-mail
node --no-warnings server.cjs --accounts
```

Open [Mail accounts](http://127.0.0.1:8811/#connections) on the same computer. Sign in to one account, wait for the first sync and repeat. **Allow sending** is separate for each account. Turn it on only for addresses you plan to send from.

**Temporary accounts** need only Node and the Python standard library. Run `node --no-warnings server.cjs` without options in a foreground terminal and follow the Google or IMAP prompts. Authorizations and passwords for this mode last only until the process stops. The two modes share your local drafts and choices.

Keep the terminal open. To stop the server, press Control+C. The included server listens on IPv4 loopback. Your phone needs a [separately secured HTTPS deployment](apple/README.md). Never expose the loopback listener through a port forward or a public proxy.

## Find your mail

**All Inboxes** shows the combined inbox. The sidebar count is unread mail. **Flagged** brings your flags together with the ones already in your mailbox. **30+ Days** lets you review older mail without moving it. **Today** groups returning reminders, recent messages needing attention and eligible routine mail. A small attention mark highlights recent priority signals. Review may still be needed for messages without one.

A message has one primary category. Rules find thank-you notes, customer issues, sponsorship proposals, financial notices, travel, updates and personal conversations. Everything else starts in Other. Pick the category beneath a subject to correct it. The correction follows that message across your devices. Choose **Use automatic category** to revert it. No filter creates a provider folder.

| Action | Shortcut |
| --- | --- |
| Commands or Settings | ⌘K or ⌘, on Mac, Ctrl+K or Ctrl+, in other browsers |
| Search | / |
| Next or previous message | J or K |
| Flag for review | F |
| Change category | L |
| Compose or reply | C or R |
| Reply All or Forward | Shift+R or Shift+F |
| Reminder or Done | H or E |
| Shortcut reference | ? |

Try `category:warm`, `from:"Maya Chen" is:unread`, `is:focus`, `is:flagged`, or `subject:booking after:2026-01-01`. Search covers available headers and previews. A date uses your local time zone. Swipe right to flag or left for more actions.

Opening a message preserves its provider read status. Reply All needs a complete, usable set of visible recipients and excludes your own addresses. Forwarding includes plain text. Download attachments separately. Dayfold does not yet attach files to outgoing mail or synchronize provider Sent, Drafts or Archive folders. It is an early release. Keep your provider app available.

## Settings

- **Mail accounts** shows connection and sending status. See [Connecting accounts](SETUP.md).
- **Appearance** follows the device. Harbor is light, Nightshift is dark, and Paper is an optional warmer view.
- **Inbox & filters** includes optional automatic cleanup. When enabled, only eligible, previously untouched, read promotions more than 30 days old move to Done in Dayfold. Flags, important mail, replies, uncertain cases and personal category corrections are protected. Review the change history here to undo individual moves.
- **AI & privacy** contains the Apple Intelligence beta switch on supported Apple devices. The app asks for confirmation on that device. Each brief uses up to 12 recent previews. A draft reply uses one. During foreground sync, the model can fill gaps in recent categories. The server receives the chosen category. A draft you save goes to your server. A refusal or an unavailable model leaves mail in place. There is no cloud AI fallback.

Review every reply, including the sender, recipients and any claims in suggested text. Sending always requires a second, explicit confirmation. If you lose the receipt, check Sent and Outbox before composing another copy. The server never retries an uncertain submission.

## Agents and tests

Run `node brief.cjs` for a read-only JSON report of counts, category sources and snapshot freshness. It omits addresses, message text and identifiers. Check freshness before relying on the totals. Share only the counts you want another application to see.

The tests use isolated providers and fictional mail. Browser tests require Playwright and its Chromium and WebKit engines. No account is needed.

```sh
node --no-warnings --test test-*.cjs
python3 -B -m unittest test_routine test_connect
python3 -B -m unittest discover -s providers -p 'test_*.py'
ENGINE=webkit LAYOUT=nightshift node test-ui.cjs
ENGINE=webkit node test-settings.cjs
ENGINE=webkit node test-accounts-ui.cjs
```

The [Apple test guide](apple/README.md) also describes an optional synthetic on-device model check.

[MIT license](LICENSE)
