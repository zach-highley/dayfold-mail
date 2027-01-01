# Dayfold Mail

One Inbox for the accounts you already use. Connect your mail on an iPhone, iPad or Mac. Use a private Dayfold server when you want one set of flags, filters and drafts across devices. Optional Apple Intelligence can suggest categories, prepare a brief and help you reply.

[Explore the interface](https://zach-highley.github.io/dayfold-mail/) · [Support](https://zach-highley.github.io/dayfold-mail/support.html) · [Apple clients](apple/README.md) · [Privacy and security](SECURITY.md)

![Dayfold in Harbor with fictional TEST mail](docs/harbor.png)

## Apple clients

Follow the [Apple build guide](apple/README.md). Choose iCloud Mail, Fastmail or Other Mail Account. Google appears in builds with a [registered native client](apple/GOOGLE.md). If your accounts are already on a server, choose **Use a Dayfold server**. Existing installations remember their server.

On a Mac, use ⌘R to reply, ⇧⌘R to reply to all, ⇧⌘F to forward and ⇧⌘N to check for mail. Press ⌘K for commands.

## Quick start

To use just one Apple device, start with the [account picker](apple/README.md#add-a-mail-account-on-this-device). The following steps are for a private server.

Use a trusted, single-user machine with Node.js 22.24 or later and Python 3.11 or later. There are two ways to connect.

**Saved accounts** use the computer’s credential store. On Linux the system Python needs PyGObject and Secret Service bindings, with an unlocked default collection. On macOS put a Python environment with the PyObjC Security and LocalAuthentication frameworks on your PATH. See the [setup guide](SETUP.md) for commands.

```sh
git clone https://github.com/zach-highley/dayfold-mail.git
cd dayfold-mail
node --no-warnings server.cjs --accounts
```

Open [Mail accounts](http://127.0.0.1:8811/#connections) on the same computer. Sign in to one account, wait for the first sync and repeat. **Allow sending** is separate for each account. Turn it on only for addresses you plan to send from.

**Temporary accounts** need only Node and the Python standard library. Run `node --no-warnings server.cjs` without options in a foreground terminal and follow the Google or IMAP prompts. Authorizations and passwords for this mode last only until the process stops. The two modes share your local drafts and choices.

Keep the terminal open. To stop the server, press Control+C. The included server listens on IPv4 loopback. Connecting your phone to this server requires a [secured HTTPS deployment](apple/README.md). Never expose the loopback listener through a port forward or a public proxy.

## Find your mail

**All Inboxes** shows the available Inbox messages across accounts. Its badge counts unread mail. **Daily Brief** shows arrivals in the last 24 hours, requests, reminders and messages worth a look. **Today** in the message list is a date heading in your time zone. **30+ Days** is a view of older Inbox mail. Dayfold can only display mail still available from its source.

If you archived a message yourself, adding a flag leaves it in Archive. Choose **Move to Inbox** to return it. If automatic cleanup moved it, adding a flag brings it back. A new provider flag, priority alert or request also keeps an automatic move from hiding the message. Changes and refreshes preserve your position in an open message while its source and permissions stay the same.

**Automatic flags** start on. Dayfold can flag a recent account risk, failed or overdue payment, travel disruption or request with a short deadline. It checks English subjects and previews from the past seven days. Relative deadlines use elapsed time. A flag can be wrong and never verifies a sender. The provider’s Important label alone cannot add one. Press **F** to clear a Dayfold flag. Your choice sticks. For provider flags, use your original mailbox.

Open **Settings → Inbox & filters** to review automatic flags or turn off new ones. Existing flags remain. Search for `is:auto-flagged` to see them across categories. In **30+ Days**, **Routine only** shows current cleanup candidates. It can be empty even when there is plenty of older mail.

A message belongs to one main filter. **Needs a Reply** and **Flagged** work across all filters. Change a category beneath the subject or use **More** to add a request, mark one answered or return to automatic detection. A shared server syncs your corrections across its devices. English rules use the available sender, subject and preview. Predictions may miss a request or a trip.

| Filter | What lands here |
| --- | --- |
| Personal | Conversations and plans with friends or family |
| Warm & Fuzzy | Appreciation and encouragement without a clear request |
| Business Support | Help requests, access problems and customer questions |
| Sponsorships | Commercial proposals, partnership requests and rate inquiries |
| Finance | Receipts, bills, purchases, refunds and statements |
| Travel | Trips grouped by destination and itinerary year when available |
| News & Alerts | Developer updates, newsletters, account notices and offers |
| Other | Messages still awaiting a useful category |

Select **Settings → Inbox & filters** to adjust delivery. **Keep in Inbox** is the default. **Filter only** skips the Dayfold Inbox while retaining the filter and search result. Expand **Choose subfilters** to hide receipts while leaving purchases in Inbox. Return an exception to **Default** to follow its parent. **Undo last filter change** restores the previous rules across devices.

A flag protects a message from filtering and cleanup until you explicitly archive it. Important mail, bills, service alerts, requests, reminders, uncertain suggestions and messages you restore also stay visible. **Archive** removes only the Dayfold Inbox entry. It remains in Archive, search, its category and any applicable flag or request lists. Press **E** again to restore it. Dayfold never creates a provider folder or moves anything to Trash.

| Action | Shortcut |
| --- | --- |
| Commands or Settings | ⌘K or ⌘, on Mac, Ctrl+K or Ctrl+, in other browsers |
| Search | / |
| Next or previous message | J or K |
| Flag for review | F |
| Change category | L |
| Compose or reply | C or R |
| Reply All or Forward | Shift+R or Shift+F |
| Read or unread | U |
| Reminder | H |
| Archive or restore | E |
| Archive | Delete or Backspace |
| Shortcut reference | ? |

Try `kind:receipts`, `trip:london`, `is:reply`, `is:archived`, `category:warm`, `from:"Maya Chen" is:unread`, `is:focus`, `is:flagged`, or `subject:booking after:2026-01-01`. Search covers available headers and previews. A date uses your local time zone. Swipe right to flag or left for more actions.

## Reading and replying

Select a message to open it immediately. On a slow connection, you can read the preview while the full message arrives. Dayfold switches to the formatted message automatically. Returning to a recent message can skip the download. The reader keeps up to eight previous messages in memory for up to two minutes and clears that history when the page is hidden.

Dayfold shows a message the way its sender designed it, with the original fonts, colors, buttons, layout and pictures. **Plain text** is available alongside it. Scripts, forms, frames and web fonts never run. The design stays in its own box and cannot change the inbox. Unsupported documents use a simpler view or text only. Inspect the address before visiting a link.

With a Dayfold server, outside pictures load when you open the message. The server fetches them, so the sender sees the server’s network address and not your device’s. The sender may still learn that you opened the message. Dayfold skips tiny tracking pixels marked as such. Without a server, **Load Pictures** requests up to eight pictures at a time from your device. Embedded pictures come from the message itself.

If a picture fails, choose **Try again** or **Load Pictures**. Buttons made from images can still show a link label when the image is unavailable. A link label is supplied by the sender. Always check the destination.

If the full message is unavailable, **Try again** requests it once. A preview can end in the middle of a sentence or link, so it cannot be forwarded. Attachments remain available even when there is no text.

Dayfold keeps your place when mail arrives above you. If the selected message changes while you’re pressing a toolbar button, check the new selection before trying again.

Opening a message preserves its provider read status. Dayfold marks it read after you select it and leave the text open in the foreground for 1.4 seconds. The initial desktop selection, unread-only lists, previews, picture-only messages and attachments alone do not trigger this. You can turn it off, mark mail unread, undo a change or choose **Use mailbox read status**. Explicit choices take precedence.

Reply All needs a complete set of visible recipients and excludes your own addresses. Direct accounts that allow sending support up to five files totaling 8 MiB. The final review shows the recipients, body and files. A reply can request threading when the original message and sender still match. A forward starts as text without files. Attach anything you want to include.

In **All Inboxes**, new messages start from the first account that allows sending. Choose a different default in **Settings → Mail accounts**. The choice stays on this device or syncs through your server. A mailbox you open takes precedence. Replies and forwards start with the account that received the original. A disconnected sender requires a deliberate choice. An interrupted send review needs a fresh check.

Type part of a name or address in To, Cc or Bcc. Dayfold searches the accounts and senders already available in this Inbox on this device. It skips recipients already included in any field. Check the full address, then click, tap or use the arrow keys and Return. No address book upload or external lookup is involved. To switch inboxes, press **⌘K** and type an account address.

Dayfold currently syncs the provider Inbox. The Apple apps check up to 50 recent Gmail or 200 recent IMAP messages per account while active. Drafts and Archive are local to Dayfold. Provider Sent, Drafts and Archive folders are outside this release. Keep provider access available.

## Settings

- **Mail accounts** shows connection and sending status. See [Connecting accounts](SETUP.md).
- **Appearance** follows the device. Harbor is light, Nightshift is dark, and Paper is an optional warmer view. Seasonal artwork in the sidebar and brief is on by default. The switch applies locally or to your shared server. It never changes your mail.
- **Inbox & filters** includes optional automatic cleanup. When enabled, only eligible, previously untouched, read promotions more than 30 days old move to Archive in Dayfold. Flags, important mail, replies, uncertain cases and personal category corrections are protected. Review the change history here to undo individual moves.
- **AI & privacy** contains the Apple Intelligence beta switch on supported Apple devices. The app asks for confirmation on that device. Each brief uses up to 12 recent previews. A draft reply uses one. During foreground sync, the model can fill gaps in recent categories. Categories and drafts stay on the device for direct accounts and sync through the server for shared accounts. A refusal or an unavailable model leaves mail in place. There is no cloud AI fallback.

Review every reply, including the sender, recipients and any claims in suggested text. Sending always requires a second, explicit confirmation. If you lose the receipt, check Sent and Outbox before composing another copy. Dayfold never retries an uncertain submission.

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
ENGINE=webkit node test-reader-ui.cjs
ENGINE=webkit node test-reading-ui.cjs
ENGINE=webkit node test-message-ui.cjs
ENGINE=webkit node test-filter-ui.cjs
ENGINE=webkit node test-flag-ui.cjs
ENGINE=webkit node test-recipients-ui.cjs
ENGINE=webkit node test-sender-ui.cjs
```

The [Apple test guide](apple/README.md) also describes an optional synthetic on-device model check.

[MIT license](LICENSE)
