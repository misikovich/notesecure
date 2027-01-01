# Security model

## The promise

NoteClean does not send your data anywhere. There is no server, account,
telemetry, crash reporting or auto-update.

- The UI runs under a CSP with `connect-src 'none'`, so it cannot make
  network requests.
- The Android app has no `INTERNET` permission and does not allow cleartext
  traffic.
- The Windows exe has no network code, and its WebView never navigates away
  from the bundled UI.
- Links in notes (`http:`, `https:`, `mailto:`) open in the system browser or
  mail app after a confirmation that shows the address. The app itself never
  loads them. The built-in link viewer that our 1.3.1 had is not part of
  2.x.

## Encryption

| Layer | Algorithm |
|---|---|
| Password → key-encryption key | Argon2id (p=1, m=64 MiB, t=3). Falls back to PBKDF2-SHA512 (600k) only when WASM is unavailable. Parameters are stored in the file header and reused. |
| Optional key file | Mixed into the KEK as a second factor |
| Data key (32 B) | Random, wrapped by the KEK with AES-256-GCM, AAD `NC.wrap.v2` |
| Records (notes, nodes, edges, tables, settings) | AES-256-GCM, random 12-byte nonce, AAD = `NC.rec.v1 ‖ seq` |
| Manifest frame | Encrypted list of `(id, seq, hash)` checked on open: a deleted, reordered or swapped record makes the file `CORRUPT` |
| Sync session | ECDH P-256 → HKDF session keys, ECDSA P-256 device identities |
| XLSX export with password | ECMA-376 Agile encryption (AES-256, SHA-512), opens in Excel 2010 and newer; without a password the file is plaintext |
| DOCX export with password | ECMA-376 Agile encryption (AES-256, SHA-512), opens in Word |
| Locked DOCX / XLSX import | ECMA-376 Agile (4.4) and Standard (2.2–4.2) decryption in memory; the file password is never stored |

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

## Size and protocol limits

NoteClean does not impose app-level limits on note, table, chain or web
text, record counts, `.ncdata` size or sync record size between updated
devices. The remaining limits are structural or physical:

- A sync handshake and the profile-transfer header must each fit into one
  framed message (at most 65535 frames of the BLE payload): this is the
  1.2.x wire format. Vault records themselves are split into `part`
  messages, and a profile into unlimited parts, when both peers advertise
  `big` (older peers keep the single-message frame limit).
- XLSX export uses ZIP32 too, and Excel's own limits apply (1,048,576 rows ×
  16,384 columns, 32,767 characters per cell).
- DOCX export uses ZIP32 (and CFB v3 for password-protected files), so the
  archive must stay below 4 GB; the document is also built in memory.
- A sheet is stored and rendered as a dense grid, so its practical size is
  bounded by device memory and the DOM/WebView, not by a fixed row/column
  count.
- BLE frames must fit the negotiated GATT payload, passwords are at least 8
  characters, and Argon2id needs 64 MiB of memory (PBKDF2 is the fallback).

## Platform hardening

**Windows**
- `web/` is embedded in the exe and served only via the app's own protocol.
- Navigation away from the app and new windows are blocked. http, https and
  mailto links go to the system handler.
- IPC accepts only checked file names inside `data/`. `TEMP` is redirected to
  `data/tmp`. The one exception is the optional automatic backup folder chosen
  by the user in the native folder dialog: `saveExport` accepts an absolute
  `dir` only for an existing folder, sanitises the file name and writes
  atomically (tmp + rename). Manual export, import and `.ncdata` stay in
  `data/exports`; Android has no folder picker and keeps `Download/NoteClean`.
- Spell check IPC (`spellCheck`, `spellCheckMany`, `spellAdd`) validates every
  word first (letters plus inner `-`, `'`, `’`, 1..64 characters; at most
  1000 words per batch) and only reads the Windows system spell checker
  (`ISpellChecker`, `ru-RU` / `en-US`, read-only). `spellAdd` appends the
  lowercase word to `data/spell-user.txt`; nothing is written outside the
  portable `data/` folder and `ISpellChecker::Add` is never called. The file
  is capped at 1 MiB on read, and entries that are not valid single words
  are ignored. Suggestions returned to the page are rendered as plain text.
- One instance runs per data folder (named mutex).
- `WebView2Loader` is linked statically, so the exe needs only system DLLs.
- Screenshot protection is optional (Settings → Screenshots and screen
  recording → «Hide the window from screenshots and screen recording»). It
  uses `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`, available on
  Windows 10 version 2004 (build 19041) and newer: the window does not appear
  in Win+Shift+S, PrintScreen, screen recorders or screen sharing (desktop
  behind it is shown instead). It is **off by default** so ordinary
  screenshots and UI tests work. Limits: older Windows has no equivalent
  (the switch reports that protection is unavailable); camera photos, HDMI
  capture cards and kernel-level capture are not blocked; DevTools opened
  with `NOTECLEAN_DEV=1` and the DevTools screenshot API still see the page
  (development builds only).

**Android**
- Permissions are limited to Bluetooth (scan with `neverForLocation`,
  connect, advertise), biometrics and `VIBRATE` (haptic feedback, 2.3.0).
  There is no `INTERNET` permission.
- `FLAG_SECURE` is on by default: no screenshots, and the content is hidden in
  recents. Settings can turn it off. Debug builds (`local.noteclean.debug`)
  leave it off so the UI can be tested on emulators. Release builds never
  do.
- `allowBackup="false"`, so the OS does not copy the vault.
- The WebView loads only bundled assets. Other URLs go to the system.
- The `ncAndroid` bridge exposes file IO, Bluetooth, biometrics, the
  clipboard, settings, haptics, the spell dictionary and `openExternal`,
  nothing more.
- Biometric sign-in stores the password encrypted with an Android Keystore
  key that requires biometrics. Each profile has its own key.

## Reporting

Please report security problems privately to the maintainers rather than in a
public issue.
