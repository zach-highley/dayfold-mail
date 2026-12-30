# Standard mail transport TEST

Run from the project's `apple/` directory with Xcode, Python 3.10+ and
`openssl`. The first command covers macOS. The second includes macOS and
adds the iOS Simulator. Run the second command alone for full coverage.

```sh
python3 -B Tests/Standard/test_standard.py
python3 -B Tests/Standard/test_standard.py --simulator
```

The runner builds only `Shared/Standard/*.swift` and the standalone Swift
files here. `Models.swift` supplies a small `MailPreview` and a header
decoder stub for a single fixture. Keep these files outside app targets.
Tests use fictional mail and a fixed TEST identity. No provider or Apple
account is needed.

- Fragmented in-memory transcripts check exact command order, IMAP octet
  counts, stale keys, missing rows, read-only selection, quoted-printable
  snippets, multiline SMTP capabilities, mandatory STARTTLS, single-attempt
  authentication, refused recipients, dot stuffing and lost acknowledgment.
- The macOS executable connects to a temporary loopback listener. Its
  untrusted certificate must prevent any application data from being sent.
- The optional Simulator run uses a supported iPhone device type reported
  by the selected runtime. It prefers iOS 27.1, then the newest compatible
  installed iOS runtime, and uses iPhone Duo when available. It creates a new TEST device and installs a
  temporary CA only there. The client uses Apple's normal TLS validation
  for the listener's loopback IP. IMAPS reads 21 rows in two batches and
  fetches one original by UID. Implicit SMTPS authenticates and quits.
  STARTTLS submits fictional bytes only to the local TEST listener.
  The runner shuts down and deletes the new device and removes temporary
  certificates, keys and executables on exit.

To run only in-memory checks without a socket or certificates on a Mac:

```sh
(
  set -eu
  scratch=$(mktemp -d)
  trap 'rm -f "$scratch/Checks"; rmdir "$scratch"' EXIT
  xcrun --sdk macosx swiftc -swift-version 5 Shared/Standard/*.swift Tests/Standard/*.swift -o "$scratch/Checks"
  "$scratch/Checks"
)
```

## App integration

`StandardMailbox(imap:smtp:port:address:username:password:smtpUsername:)` validates an
IMAP host, optional SMTP host and submission port, account address, login
name and app password. Both login names default independently to the
full address. To use the local part for IMAP only, pass it as `username`.
A separate SMTP login can be specified via `smtpUsername` if needed.
Supply hostnames without schemes or ports. Omit
SMTP with `nil` for inbox access alone. Credential storage and authorization
to send belong to the native caller. Each operation opens a new cancellable
ephemeral stream with system trust, a 20-second I/O timeout and a 100-second
operation deadline. There is no automatic login or submission retry.

- `try await latest(limit:)` accepts 1–200 and returns newest IMAP sequence
  first. IMAPS on port 993 uses LOGIN, EXAMINE INBOX and BODY.PEEK.
  Only the matching tagged LOGIN response with `NO [AUTHENTICATIONFAILED]`
  throws `StandardFailure.authentication`. Generic refusals, temporary
  failures and permission problems do not confirm invalid credentials.
  Every row must include the requested fields. Incomplete batches fail.
  The excerpt uses at most the first 2,048 body bytes and may be empty for
  binary, truncated or unsupported MIME. It is plain text for display.
- `try await message(id:)` rechecks UIDVALIDITY and fetches one raw message
  up to 25 MiB via BODY.PEEK. The key is `UIDVALIDITY:UID`, scoped to the
  same account and Inbox. Never reuse a key across accounts.
- `try await verifySending()` authenticates and quits. Port 465 requires
  immediate TLS. Port 587 requires STARTTLS followed by fresh EHLO. Only
  mechanisms advertised inside TLS are eligible, preferring AUTH PLAIN,
  then AUTH LOGIN when PLAIN is absent.
- `try await send(_:recipients:)` takes reviewed seven-bit MIME bytes with
  CRLF, the account's From header and no Bcc header. Supply all envelope
  recipients separately, including Bcc, up to 50 unique addresses. The
  native composer enforces the attachment budget before serialization.
  SMTP DATA follows acceptance of every recipient. Only final 250 yields
  true. A refusal yields false. A thrown error after DATA can leave
  acceptance unknown. Check delivery before considering another attempt.

The TEST runner exercises the transport in isolation. Provider-specific
sign-in, production MIME decoding, Keychain, account choice, sender review
and delivery to actual recipients are outside this suite.
