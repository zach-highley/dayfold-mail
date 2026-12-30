# Connect your accounts

## On a Mac, iPhone or iPad

Open the [Apple app](apple/README.md) and choose your email provider. Connect iCloud Mail, Fastmail or another supported IMAP account with a dedicated app password. Google opens the provider’s sign-in window in builds with a [native Gmail client](apple/GOOGLE.md). Your login, drafts and filing choices stay on this device. Sending is optional for each address.

If you already use a Dayfold server, choose **Use a Dayfold server** instead. An existing HTTPS installation may offer **Settings → Mail accounts → Connect another device**. Join the same private network before opening a setup link. Check the address in the app and confirm only if you recognize the server. The link supplies no credentials.

## Set up a private server

The steps below are for sharing one person's Inbox across devices. Open Settings → Mail accounts to see sync progress and sending access for each address. Anyone with access to this server can read your mail. Use a single-user computer you trust.

## Choose where to keep sign-ins

For one session, run `node --no-warnings server.cjs` and follow the terminal prompts. This mode accepts a Google Desktop OAuth client or a secure IMAP account. It holds account credentials in memory. Stopping the process leaves your local mail data and saved choices on disk.

For sign-ins that survive a restart, use `node --no-warnings server.cjs --accounts`. First, check `node --version` and `python3 --version`. Use Node 22.24 or later and Python 3.11 or later. Install the supported bindings into the Python environment that launches with `python3 -I`.

**Debian or Ubuntu** with an existing Secret Service collection

```sh
sudo apt install python3-gi gir1.2-secret-1
python3 -I -c "import gi; gi.require_version('Secret', '1'); from gi.repository import Secret"
```

Run in your own desktop session with the default collection unlocked. A headless shell may lack the session bus. If the bindings import fails, check that your shell uses the distribution's Python.

**macOS** with your own unlocked login Keychain

```sh
python3 -m venv "$HOME/.venvs/dayfold"
. "$HOME/.venvs/dayfold/bin/activate"
python3 -m pip install pyobjc-framework-Security pyobjc-framework-LocalAuthentication
python3 -I -c "import Security, LocalAuthentication"
```

Activate the same environment each time you start the server. The saved-account mode never falls back to a plaintext password file. If the vault is locked, unlock it through the operating system and choose **Sync accounts**.

## Connect Google

1. Open [Mail accounts](http://127.0.0.1:8811/#connections) in the browser on the server computer. If your administrator supplies a private HTTPS address, use that address in the system browser on an approved device.
2. Choose **Set up Google sign-in**. If sign-in is already configured, skip to step 5.
3. In a dedicated Google Cloud project, enable the [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com). Set up the [Google Auth Platform](https://console.cloud.google.com/auth/overview) branding, audience and data access. For an external project in testing, add your account addresses to the test users. Testing grants can expire. Follow [Google's application requirements](https://developers.google.com/identity/protocols/oauth2/web-server) before wider use.
4. Create an [OAuth client](https://console.cloud.google.com/auth/clients). For a loopback server, use a Desktop app client. For HTTPS use a Web application client and copy the exact **Authorized redirect URI** shown by Dayfold. The loopback web redirect is `http://127.0.0.1:8811/oauth/google/callback`. Download the client JSON, keep it private and import it in Mail accounts. Import is available only when no client is configured. One dedicated client can serve multiple sign-ins.
5. Choose **Google** or the address you want to connect. Use the primary Gmail address, choose whether to allow sending and press **Continue with Google**. Review the Google consent page. Complete it in the same browser on the same device within five minutes. Repeat for each address.
6. Wait for **Direct · Read only** or **Direct · Read and send**. If the status stays at **Saved · Waiting to sync**, check connectivity and choose **Sync accounts**. A mismatched account or scope set requires a fresh sign-in.

Dayfold asks for [Gmail read access](https://developers.google.com/workspace/gmail/api/auth/scopes) (`https://www.googleapis.com/auth/gmail.readonly`). **Allow sending** adds `https://www.googleapis.com/auth/gmail.send`. These grants allow reading mailbox data and, if enabled, submitting mail. Dayfold requests no Gmail modification, delegation or settings access. Approve only the accounts and permissions you intend.

## Connect iCloud Mail

In your [Apple Account](https://account.apple.com/), open **Sign-In and Security → App-Specific Passwords** and [generate a password](https://support.apple.com/en-us/102654) for Dayfold. In Mail accounts choose **iCloud**. Use your primary iCloud Mail address and that password. The preset supports icloud.com, me.com and mac.com. The Apple Account password and verification codes belong only with Apple. **Allow sending** enables SMTP in Dayfold. An app-specific password can carry broader provider access than the app uses.

## Other accounts

A standalone saved-account server offers **Other mail account** for providers that support secure IMAP and password login. Use your provider's official public hostnames and app password. Incoming mail uses TLS on port 993. Outgoing mail uses TLS on 465 or STARTTLS on 587. This path cannot sign in to an OAuth-only provider. Administrators can restrict the account list and suppress custom servers.

## Disconnect or switch accounts

Save work and wait for pending sends. Select the address in Mail accounts, choose **Disconnect** and review the prompt. This removes the direct sign-in from this server. It leaves drafts, local choices, cached files and any copies in backups. Revoke the grant or app password separately at the provider. For a server with a preconfigured source, the confirmation explains whether that source will resume. If a connection fails, check the account status before sending.

Read [Security and privacy](SECURITY.md) before deciding who may use your server.
