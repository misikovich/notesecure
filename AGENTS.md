# NoteClean: notes for agents and developers

NoteClean is a local, encrypted notebook: notes, tables and a graph ("web") of
people, places and events. One web UI (`web/`) runs in two thin hosts:

- **Windows:** Rust + tao/wry (WebView2), one portable exe. The UI is
  embedded at build time.
- **Android:** a plain WebView with a Java bridge and no dependencies.

There is no server and no network access. Two devices sync over Bluetooth LE.

**Before you branch, commit or open a pull request, read
[CONTRIBUTING.md](CONTRIBUTING.md).** In short: branches follow Conventional
Branch (`feat/…`, `fix/…`, `chore/…`), commits and PR titles follow
Conventional Commits (`feat(graph): …`), and the PR description says what
changed and why. A PR that changes the UI must include an image of the change.

## Layout

```
web/
  core/        crypto, vault file format, store, BLE sync protocol (no DOM)
  ui/          index.html, app.css, one script per area (notes, graph, sheets, sync, settings);
               android.css + m3.js are the Material 3 phone skin
  vendor/      argon2 (WASM), IBM Plex fonts (OFL)
desktop/       Windows host: Rust, tao + wry (WebView2), BLE central via WinRT
  host/        init script that exposes window.ncWin to the UI
  vendor/      webview2-com-sys patched to link WebView2LoaderStatic on the GNU target
  native/      libWebView2LoaderStatic.a (.drectve section removed for GNU ld)
android/       MainActivity, VaultBridge (window.ncAndroid), BlePeripheral, BioAuth
tests/         unit tests for web/core (node --test)
e2e/           Playwright smoke tests for the UI
tools/         dev server, i18n/CSP checker, README media renderer
docs/media/    README pictures and animations (generated, see below)
```

`web/ui/bridge.js` is the only place that knows which host it runs in: `win`,
`android`, or `dev` (a localStorage fallback in a normal browser). The hosts
provide file storage, export, clipboard, Bluetooth, biometrics (Android) and
`openExternal` for links. The desktop IPC protocol is documented in
[desktop/README.md](desktop/README.md).

In a normal browser, `?skin=android` turns on the phone skin (`body.android`)
so it can be checked without the APK. `e2e/android.spec.js` tests it at phone
size.

## Commands

Requirements: Node 20+ (24 is used), then `npm install` and
`npx playwright install chromium`.

| Command | What it does |
|---|---|
| `npm run dev` | Static server for `web/` at http://127.0.0.1:5173 (redirects to `/ui/index.html`) |
| `npm test` | Unit tests for `web/core` |
| `npm run test:e2e` | Playwright smoke tests; starts the dev server if it isn't running |
| `npm run check` | Every Russian UI string has English; no inline styles or scripts; script tags resolve |
| `npm run media` | Re-renders `docs/media/*.webp` from the real UI (needs `npm run dev` and ffmpeg with libwebp) |
| `npm run build:win` | Release `NoteClean.exe` |
| `npm run build:android` | Release APK |

Before committing UI changes, run `npm test`, `npm run test:e2e` and
`npm run check`. `tools/pr-media.sh <files>` uploads screenshots for a PR
description (see [CONTRIBUTING.md](CONTRIBUTING.md#ui-changes-need-pictures)).

## Building

### Windows exe

Cross-compiles from Linux (or builds on Windows with MSYS2 mingw64). MSVC is
not needed.

```sh
rustup target add x86_64-pc-windows-gnu
sudo apt install mingw-w64
npm run build:win
# → desktop/target/x86_64-pc-windows-gnu/release/NoteClean.exe  (~1.9 MB)
```

- `desktop/build.rs` embeds all of `web/{ui,core,vendor}`, so nothing else
  needs to sit next to the exe.
- Release profile: `opt-level = "s"`, LTO, `panic = "abort"`, stripped.
  Keep the exe under 20 MB.
- At runtime it needs the WebView2 Runtime, which ships with Windows 10 and 11.
  If it's missing, the exe shows a message box with a download link.
- Data lives in `data/` next to the exe (`profiles`, `exports`, `tmp`).
  `PORTABLE_EXECUTABLE_DIR` moves it elsewhere.
- One instance runs per data folder. `NOTECLEAN_DEV=1` enables DevTools.
- Wine has no WebView2, so it can only show that the exe starts and reports a
  missing runtime. Test the UI in the browser and the exe on real Windows.

### Android APK

Requirements: JDK 17 and the Android SDK with platform 34 and build-tools 34.
Set `sdk.dir` in `android/local.properties` (git-ignored) or `ANDROID_HOME`.

```sh
npm run build:android
# → android/app/build/outputs/apk/release/app-release.apk
```

- Assets come straight from `../../web` (`sourceSets.main.assets.srcDirs`).
  There is no copy step.
- We recovered the original Android signing key and resumed using it in
  2.2.0. Keep `android/noteclean.keystore` (alias `noteclean`) out of Git
  and back it up securely. Set `NC_STORE_PASSWORD` and `NC_KEY_PASSWORD`
  for release builds.
- Gradle falls back to the debug key if the keystore is missing. Before
  publishing, run `apksigner verify --print-certs` on the release APK and
  confirm the signer certificate SHA-256 matches the original key
  (`87772d327b83e9d05e6fffb9600bead7a9e929ac9525e592cb1a2aae89eb3d7d`).
- Only 2.0.0 and 2.1.0 shipped with the debug key. See the
  [Android upgrade steps](README.md#install) for those versions.
- `./gradlew assembleDebug` builds `local.noteclean.debug`, which installs
  next to the release app. Debug builds allow screenshots (no `FLAG_SECURE`),
  and the WebView can be inspected through `chrome://inspect` or
  `adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>`.
- Bump `versionCode` / `versionName` in `android/app/build.gradle`, the
  `VERSION` in `web/ui/app.js` and `version` in `desktop/Cargo.toml`
  together.

### Releases

Build both artefacts, copy them to `dist/` (git-ignored) as
`NoteClean-<version>.exe` and `.apk`, then run
`gh release create v<version> dist/* --target main`. Put SHA-256 sums and any
signing caveats in the notes.

## Conventions

- **UI language.** Strings in the source are Russian. English lives in
  `web/ui/i18n.js`: an exact-string dictionary plus regex rules for composed
  strings. The engine walks text nodes and `placeholder`/`title`/`aria-label`/
  `data-short` attributes. User content is skipped (`data-nc-notr`). Add an
  English entry for every new string, and run `npm run check`.
  `node tools/check.mjs --dead` lists unused keys, but strings assembled from
  variables show up there too, so check before deleting.
- **CSP.** `index.html` forbids inline scripts and styles, including `style=""`
  attributes in markup and HTML strings. Use classes in `app.css`. Setting
  `el.style.x` from JS is fine. `connect-src 'none'`: the UI must never use the network.
- **Styling.** Tokens are on `body` in `app.css`. Light theme:
  `body[data-theme=light]`, or `prefers-color-scheme` when no theme is set.
  Android maps the same tokens onto Material 3 roles (`--md-*` in
  `android.css`), follows the theme too, and can take Material You colours
  from the wallpaper on Android 12+. Use one accent (`--accent`, coral) for selection,
  the current item and the primary signal. Node kinds use `--kind-*`, which
  `graph.js` reads at draw time. Spacing is on a 4px grid. Fonts are
  IBM Plex Sans and Mono, bundled.
- **Icons.** One SVG sprite at the top of `index.html`: 24px grid, 1.75
  stroke from `app.css`, round caps and joins. Use `<svg class="btn-ico"><use
  href="#ico-…"/></svg>`; no text glyphs (✕, ?, −) or emoji as icons.
- **Controls.** Checkboxes render as switches (`label.check`, switch on the
  right). File inputs go in a `label.file-pick` that shows the chosen name.
- **Motion.** Short and springy (`--ease`, `--spring`). Animate arrivals,
  moves and errors (`App.shake`), and respect `prefers-reduced-motion`.
- **Start screen.** `#start` holds the logo and two panes: `#scr-create`
  (welcome, then password; options under "Параметры") and `#scr-lock`
  (profile menu, password field with an inline go button). Keep both to one
  field and one button. Explanations go in options or Settings, not here.
- **Destructive actions.** Prefer an Undo toast
  (`App.toast(msg, kind, {label, onClick})`) over a confirm dialog when the
  action is reversible.
- **Data compatibility.** The `.nce` vault format (`web/core/vault.js`) and the
  sync protocol (`web/core/sync.js`) must stay compatible with 1.2.x. Chains
  were removed in 2.0. `Store.prototype.migrateChains` turns old chain records
  into checklist notes on unlock.
- **Hosts stay thin.** Logic belongs in `web/`. A new host capability needs
  three pieces: a `bridge.js` method, `desktop/host/host.js` with an IPC
  command in `desktop/src/main.rs`, and a `@JavascriptInterface` in
  `VaultBridge.java`.

## Security notes

See [SECURITY.md](SECURITY.md) for the crypto, the lockout, pairing and
platform hardening. Don't add network access, telemetry or third-party
runtime dependencies.
