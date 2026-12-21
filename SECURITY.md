# Security model

## The promise

NoteClean does not send your data anywhere. There is no server, account,
telemetry, crash reporting or auto-update.

- The main UI runs under a CSP with `connect-src 'none'`, so it cannot make
  network requests.
- The Android app asks for `INTERNET` only for the built-in link viewer
  (restored in 2.3.0 from our 1.3.1): an isolated overlay WebView with no
  `JavascriptInterface` and no access to app assets or data. It opens only
  http/https links the user explicitly confirmed and blocks other schemes,
  downloads and new windows.
- The Windows exe has no network code of its own: links open in a separate
  child WebView2 with its own `data/browser` profile, no IPC bridge and only
  http/https allowed (camera, microphone, geolocation, downloads and new
  windows are denied).
- `mailto:` and other non-http links go to the system handler after the same
  confirmation that shows the address.

## Encryption

| Layer | Algorithm |
|---|---|
| Password → key-encryption key | Argon2id (p=1, m=64 MiB, t=3). Falls back to PBKDF2-SHA512 (600k) only when WASM is unavailable. Parameters are stored in the file header and reused. |
| Optional key file | Mixed into the KEK as a second factor |
| Data key (32 B) | Random, wrapped by the KEK with AES-256-GCM, AAD `NC.wrap.v2` |
| Records (notes, nodes, edges, tables, settings) | AES-256-GCM, random 12-byte nonce, AAD = `NC.rec.v1 ‖ seq` |
| Manifest frame | Encrypted list of `(id, seq, hash)` checked on open: a deleted, reordered or swapped record makes the file `CORRUPT` |
| Sync session | ECDH P-256 → HKDF session keys, ECDSA P-256 device identities |
| DOCX export with password | ECMA-376 Agile encryption (AES-256, SHA-512), opens in Word |

Overhead is 36 bytes per record. The plaintext header holds only the profile
name, the format version and the KDF parameters.

If you lose the password, you lose the data. There is no recovery by design.

## Passwords and lockout

- New passwords must be at least 8 characters. Repeats, sequences, keyboard
  rows and common passwords are rejected.
- After 3 failed sign-ins, a delay starts at 5 s and doubles up to 5 minutes.
- The delay survives an app restart and is anchored to the monotonic clock, so
  moving the system clock does not shorten it.
- This slows guessing on the device only. A copied `vault.nce` can still be
  attacked offline; against that, the protection is Argon2id plus the
  strength of the password.

## Bluetooth pairing

1. Both devices exchange ephemeral ECDH keys and sign the exchange with their
   ECDSA identity.
2. Both screens show an 8-character code derived from the session. The user
   compares them and confirms. A man in the middle produces different codes.
3. Only after that is the peer's fingerprint stored as trusted. Later syncs
   with that device need no confirmation.
4. Nothing runs in the background. Sync starts only when the user presses the
   button.

## Platform hardening

**Windows**
- `web/` is embedded in the exe and served only via the app's own protocol.
- Navigation away from the app and new windows are blocked. http, https and
  mailto links go to the system handler.
- IPC accepts only checked file names inside `data/`. `TEMP` is redirected to
  `data/tmp`.
- One instance runs per data folder (named mutex).
- `WebView2Loader` is linked statically, so the exe needs only system DLLs.

**Android**
- Permissions are limited to Bluetooth (scan with `neverForLocation`,
  connect, advertise), biometrics, `VIBRATE` (haptic feedback, 2.3.0) and
  `INTERNET` — the last one is used only by the built-in link viewer.
- `FLAG_SECURE` is on by default: no screenshots, and the content is hidden in
  recents. Settings can turn it off. Debug builds (`local.noteclean.debug`)
  leave it off so the UI can be tested on emulators. Release builds never
  do.
- `allowBackup="false"`, so the OS does not copy the vault.
- The main WebView loads only bundled assets; `connect-src 'none'` stays on.
  Other URLs go to the system, except http/https: those open in the built-in
  overlay viewer (2.3.0). It has no `JavascriptInterface`, file access is
  off, only http/https navigation is allowed, `mailto:`/`intent:` links and
  JavaScript dialogs are blocked, and downloads / new windows are not
  offered. `usesCleartextTraffic="true"` exists so the viewer can open plain
  http links the user chose.
- The `ncAndroid` bridge exposes file IO, Bluetooth, biometrics, the
  clipboard, settings, haptics, the spell dictionary, `openExternal` and the
  viewer commands (`openInApp` / `closeInApp` / `inAppBack`), nothing more.
- Biometric sign-in stores the password encrypted with an Android Keystore
  key that requires biometrics. Each profile has its own key.

## Reporting

Please report security problems privately to the maintainers rather than in a
public issue.
