# Native Gmail adapter

## Offline TEST

From the repository root on macOS with Xcode selected, run the standalone executable.

```sh
(
  set -eu
  scratch="$(mktemp -d)"
  trap 'rm -f "$scratch/google-tests" && rmdir "$scratch"' EXIT
  xcrun swiftc -parse-as-library -D TEST_PROMOTIONS \
    apple/Shared/Google/*.swift apple/Shared/Standard/*.swift \
    apple/Shared/Accounts/MailAccount.swift apple/Shared/Device/InboxSnapshot.swift \
    apple/Shared/MIME/MIMEText.swift apple/Shared/MIME/OutgoingMessage.swift \
    apple/Tests/Google/GoogleTests.swift -o "$scratch/google-tests"
  "$scratch/google-tests"
)
```

The executable injects a synthetic HTTP transport. Keep it out of app targets. A passing run includes `TEST Inbox projection, cache reset, IMAP and protection checks passed` and ends with `TEST Google OAuth, profile binding, refresh, Inbox, reply headers and submission guards passed`. For an adapter-only run, compile just the Google Swift sources and test file without `-D TEST_PROMOTIONS`. That variant uses fixture types and skips snapshot projection.

It also checks a cached Google session expiring early, a refused renewal, one unavailable message alongside a valid one, denied sending, and a complete retry. Missing metadata cannot qualify a message for automatic cleanup. The account must complete a check before sending.

It checks PKCE and state, callback rejection and cancelled consent, exact scopes, profile and refresh mismatches, response limits, Inbox pagination and cache reuse, moved messages, raw bytes, Bcc preservation, threaded replies and no automatic resubmission after an uncertain result. It does **not** open a browser, contact Google, exercise Keychain or prove real delivery.

The promotion checks require both dates to be over 30 days old, a narrowly recognized English sale and shopping invitation, mailing list headers and exactly the Inbox and Promotions labels. Only candidates trigger a [minimal thread lookup](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.threads/get). Missing evidence, another message in that thread, a changing mailbox, restored previews and IMAP mail stay ineligible. This evidence enables the existing opt-in Dayfold cleanup rules. It never changes a Gmail label or grants extra access.

## Signed app configuration

1. Enable the Gmail API and configure the consent screen in the app's Google Cloud project. Register an [iOS OAuth client for both Apple platforms](https://developers.google.com/identity/sign-in/ios/start-integrating) using the signed bundle identifier. Both Dayfold targets currently use `org.dayfold.mail`. A fork with a different identifier needs a matching registration.
2. Provide the public client ID in each built target's `Info.plist` under `GIDClientID`. Include its dot-reversed form as a string in a `CFBundleURLTypes` entry's `CFBundleURLSchemes` array. Preserve existing schemes. For an XcodeGen build these properties belong under each target's `info.properties` before generation. Never bundle a client secret, refresh token or downloaded credentials file.
3. For a client ID of the form `NUMBER-SUFFIX.apps.googleusercontent.com`, the scheme is `com.googleusercontent.apps.NUMBER-SUFFIX`. The [native OAuth](https://developers.google.com/identity/protocols/oauth2/native-app) callback is exactly `com.googleusercontent.apps.NUMBER-SUFFIX:/oauth2redirect` with one slash. These are placeholders. Missing or mismatched settings disable the adapter. A valid format alone cannot verify the registration.
4. Request `https://www.googleapis.com/auth/gmail.readonly` and add `https://www.googleapis.com/auth/gmail.send` only when the user enables sending. Complete applicable [Google verification for restricted and sensitive scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) before public distribution. Verify consent, cancellation, callback routing and refresh on each signed platform with an authorized test account separately.

## Runtime limits

- Keep the opaque grant in a separate device-only Keychain item for each verified primary address. Changing client, account or sending permission requires a fresh connection. Unexpected scopes, rejected grants and replacement refresh tokens require reconnecting.
- The adapter reads only Inbox messages. Request 1–200 previews per call. Raw incoming and outgoing messages are capped at 25 MiB each including MIME overhead. The composer can impose smaller limits.
- Submit only reviewed RFC 822 bytes after explicit confirmation. For replies pass the original Gmail message key as `replyTo`. The parent must still be in Inbox. Its Message-ID must match the reply’s In-Reply-To and the last entry in References. Keep the original subject or add a single `Re: ` prefix. After `submissionUnknown`, check Gmail Sent before considering a new send. A receipt confirms Gmail accepted the submission. Recipient delivery remains unverified.
