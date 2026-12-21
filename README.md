# NoteClean

A local, encrypted notebook for people who collect facts: notes, tables and a
"web" of people, places and events tied together. Everything stays on the
device. There is no account, no server and no telemetry. Two devices sync
directly over Bluetooth LE.

- **Windows:** one portable `NoteClean.exe` (about 1.7 MB), Rust + WebView2
- **Android:** an APK (about 0.6 MB), a plain WebView with no dependencies
- **UI:** one web app in `web/`, shared by both hosts and runnable in a browser
  for development

The interface is Russian-first with a full English translation. It follows the
system language, and Settings → Language switches it.

## Quick start (development)

Requirements: Node 20+ (Node 24 is used here).

```sh
npm install                 # Playwright only, for the e2e tests
npx playwright install chromium
npm run dev                 # http://127.0.0.1:5173 — the UI in "dev" mode
```

In dev mode the UI uses an in-browser bridge (localStorage instead of files, no
Bluetooth). That is enough for working on notes, tables, the web, settings,
import/export and the look.

| Command | What it does |
|---|---|
| `npm run dev` | Static server for `web/` on port 5173 |
| `npm test` | Core unit tests (crypto, vault, store, sync), `node --test` |
| `npm run test:e2e` | Playwright smoke tests against the dev server |
| `npm run check` | Every Russian UI string has an English translation; CSP-safe markup |
| `npm run build:win` | Release `NoteClean.exe` (see below) |
| `npm run build:android` | Release APK (see below) |

## Layout

```
web/
  core/        crypto, vault file format, store, BLE sync protocol (no DOM)
  ui/          index.html, app.css, one script per area (notes, graph, sheets, sync, settings)
  vendor/      argon2 (WASM), IBM Plex fonts (OFL)
desktop/       Windows host: Rust, tao + wry (WebView2), BLE via WinRT
  host/        init script that exposes window.ncWin to the UI
  vendor/      patched webview2-com-sys (static WebView2Loader on the GNU target)
  native/      libWebView2LoaderStatic.a
android/       Android host: MainActivity + VaultBridge (window.ncAndroid), BLE peripheral
tests/         unit tests for web/core
e2e/           Playwright tests
tools/         dev server, i18n/markup checker
```

`web/ui/bridge.js` is the only place that knows which host it runs in
(`win`, `android` or `dev`). The hosts provide file storage, export,
clipboard, Bluetooth and opening links in the system browser.

## Building

### Windows exe

Built from Linux (or Windows) with the GNU target; MSVC is not needed.

```sh
rustup target add x86_64-pc-windows-gnu
sudo apt install mingw-w64          # or MSYS2 mingw64 on Windows
npm run build:win
# → desktop/target/x86_64-pc-windows-gnu/release/NoteClean.exe
```

`desktop/build.rs` embeds `web/` into the exe, so there is nothing to copy
next to it. Release profile: `opt-level = "s"`, LTO, stripped. It needs the
Microsoft Edge WebView2 Runtime, which Windows 10 and 11 already include.

Runtime notes:

- Data lives in `data/` next to the exe (`data/profiles`, `data/exports`). Set
  `PORTABLE_EXECUTABLE_DIR` to put it elsewhere.
- Only one instance runs per data folder.
- `NOTECLEAN_DEV=1` enables DevTools.

### Android APK

Requirements: JDK 17 and the Android SDK (platform 34, build-tools 34). Put the
SDK path in `android/local.properties` (`sdk.dir=...`) or `ANDROID_HOME`.

```sh
npm run build:android
# → android/app/build/outputs/apk/release/app-release.apk
```

The release build is signed with `android/noteclean.keystore` when that file
exists (passwords from `NC_STORE_PASSWORD` / `NC_KEY_PASSWORD`). Without it,
the release APK is signed with the debug key. That APK installs fine, but it
cannot update an install signed with the real key: uninstall the old app
first, or put the original keystore back.

`./gradlew assembleDebug` builds `local.noteclean.debug`, which installs next
to the release app.

## Security in one paragraph

Records are encrypted with AES-256-GCM under a random data key. That key is
wrapped with a key derived from the password by Argon2id (64 MiB, t=3), or by
PBKDF2-SHA512 (600k) when WASM is unavailable. An optional key file works as a
second factor. A manifest frame detects deleted, reordered or swapped records.
Sync uses ECDH P-256 with ECDSA identities. The first pairing is confirmed with
an 8-character code shown on both devices. The UI's CSP forbids network access
(`connect-src 'none'`), and the Android app has no INTERNET permission. See
[SECURITY.md](SECURITY.md) for details and limits.

## Data compatibility

The 2.0 release keeps the `.nce` vault format and the sync protocol of 1.2.x,
so existing vaults open as they are. The sync protocol is unchanged (2.0 ↔ 1.2.15 sync was not tested on hardware). Investigation
"chains" were removed in 2.0. On first unlock, each chain becomes a checklist
note in the folder "Цепочки".
