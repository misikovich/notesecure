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

**If you are an AI agent:** this file is mandatory reading before you change
anything. The principles and goals below come from the project's planning and
dialogue journals; they are requirements, not suggestions.

## Principles we follow

### Product and privacy

- **Local-first, zero telemetry.** No accounts, servers, analytics, crash
  reporting, auto-update, ads or cloud. The UI never talks to the network
  (`connect-src 'none'`), and neither host has network code: the Android
  manifest has no `INTERNET` permission and no cleartext traffic. Links in
  notes (`http:`, `https:`, `mailto:`) are handed to the system browser or
  mail app after a confirmation that shows the address (`links.js` →
  `NC.bridge.openExternal`). There is no built-in browser or link viewer;
  the one from our 1.3.1 is intentionally not restored. Do not add a network
  call, permission or embedded browser.
- **Strong encryption, small overhead.** AES-256-GCM per record, Argon2id
  (64 MiB, t=3, PBKDF2-SHA512 fallback), authenticated manifest, wrapped DEK.
  Overhead is about 32 bytes per record; the size regression test must keep
  it far from 3×. Passwords are never stored or recoverable: lost password =
  lost data, and we say so.
- **Portable by default.** Windows: one exe, data only in `data/` next to it
  (`profiles`, `exports`, `tmp`, WebView2 `profile`, `spell-user.txt`), nothing
  in AppData, Documents or the registry; portable TEMP goes to `data/tmp`.
  The Windows spell checker (`ISpellChecker`) is only read for checking; words
  from «Добавить в словарь» / "Add to dictionary" are stored in
  `data/spell-user.txt`, never in the system dictionary. Android: data in the
  app's private folder, exports in `Download/NoteClean`, no install-time side
  effects.
- **Sync only on the user's command.** Bluetooth LE only, no background sync
  or daemon. First pairing shows the same 8-character SAS code on both
  devices and must be confirmed; then the device is trusted. Windows is the
  central (scanner), Android is the peripheral (advertiser + GATT server).
- **One app, two platforms.** Windows and Android share `web/`, the same
  `.nce` / `.ncdata` / export formats and the same behaviour (except where
  the OS forces a difference: biometrics, haptics, safe areas, file picker,
  keyboard). A feature is expected on both platforms and in RU and EN.
- **Honest security.** Document limits in SECURITY.md instead of overclaiming
  (e.g. "the window is narrowed, not eliminated"). Do not hide risks.

### Engineering

- **Plain JS, no build step.** `web/core` is pure JS without DOM; `web/ui` is
  classic scripts without a bundler or framework; no runtime dependencies
  beyond the bundled argon2 WASM and IBM Plex fonts. The same files run in a
  browser, WebView2 and Android WebView.
- **Thin hosts.** Hosts only do what a browser cannot: file IO, BLE,
  clipboard, biometrics, export, theme glue. A new capability goes through
  `bridge.js` → `desktop/host/host.js` + `desktop/src/main.rs` (IPC) and
  `VaultBridge.java` (`@JavascriptInterface`).
- **Data compatibility is sacred.** Existing `.nce` vaults, the sync
  protocol, `.ncdata`, TXT/MD/HTML/DOCX, tables, webs, chains and settings
  keep working and stay compatible with 1.2.x. New features are additive;
  imports never overwrite existing records; old record types keep working
  (in 2.3.0 old chain records open as chains again, not as checklists).
  Validate every imported value and enforce limits.
- **No user-data loss.** Save before you mutate; flush debounced edits on
  blur; write atomically (tmp + rename); an import error leaves the vault
  untouched; backups stay possible. Do not change the meaning of an existing
  field without a migration.
- **Minimal, deliberate UI.** No "AI slop": no emoji or text glyphs as icons
  (use the SVG sprite), no ALL-CAPS/letter-spacing tricks, no decorative
  dashboards, one accent per design; controls follow existing patterns
  (`.panel`, `.check`, `label.file-pick`, fields). Keep DOM ids, selectors
  and layout metrics intact unless the task explicitly asks to change them.
- **Designs are a user choice.** The design switcher is local and instant
  (`nc.design`: Ink / Material 3 · Pixel / Office · classic). Material 3 is
  the baseline dark Material 3 scheme (lavender `#D0BCFF`); Office classic is
  the full 1.3 look in `classic.css` (enabled only for classic; `android.css`
  is off in that mode and `classic.css` has its own 1.3 phone layout). Graph
  colours come from `--graph-*` tokens. Do not hard-code colours outside
  `design.css` / `classic.css` / `app.css` tokens.
- **Both languages, always.** Source strings are Russian; every new string,
  placeholder, title, aria-label and `data-short` needs an English entry in
  `web/ui/i18n.js` (plus a regex rule for composed strings) and
  `node tools/check.mjs` must pass. User content is never translated.
- **CSP and safety.** No inline scripts or styles, no `innerHTML` with user
  data (escape or use `textContent`), no `eval`, no untrusted URLs.
  `node --check` every JS file; `connect-src 'none'` stays.
- **Test everything you touch.** Core logic goes to `tests/core.test.js`;
  UI behaviour gets CDP checks; run `tools/check.mjs` and a smoke test on the
  final exe (and compare APK assets with `web/`) where possible. Never report
  success without a run, and if a check cannot be run (no phone, no adb, no
  git), say so explicitly instead of claiming a live test.

### Process and releases

- **Version discipline.** The next version follows the upstream GitHub
  repository (`misikovich/notesecure`): check its latest release, tag,
  `package.json` and `android/app/build.gradle` first. The current release is
  2.13.3 (`versionCode` 39), so the next minor is 2.14.0 (`versionCode` 40).
  Every released version keeps its `NoteClean-<version>.exe` / `.apk` in
  `release/` and its sum in `release/SHA256SUMS.txt`.
  Bump together: `VERSION` in
  `web/ui/app.js`, `package.json` + lock, `desktop/Cargo.toml` + lock,
  `desktop/assets/app.rc`, Android `versionCode` / `versionName`, and
  `tests/smoke-pack.js` where present. `versionCode` only goes up.
  `CHANGELOG.md` gets a new section; README, SECURITY and release notes
  follow the actual build.
- **Signing.** Release APKs use `android/noteclean.keystore` (alias
  `noteclean`, passwords supplied via
  `NC_STORE_PASSWORD` / `NC_KEY_PASSWORD`). Keep the same key and certificate
  forever: updates install over previous APKs only with the same key. The
  keystore is never committed, never put in the upload folder or release
  assets, and is backed up by the owner.
- **Release kit.** Before publishing: build both artifacts, verify the APK
  certificate (v2, same cert), compare the APK's bundled assets byte-for-byte
  with `web/`, compute SHA-256 sums, and prepare the GitHub release
  (`NoteClean-<version>.apk` + `.exe`, notes, sums). The publishing path is
  the local `гитхабрелиз_*` folder; the repository is upstream, branch `main`.
- **No secrets or personal data in the public repo.** No keystore,
  `local.properties`, `data/`, logs, build artifacts, journals or private
  contact addresses in the upload folder; keep it clean of them.
- **Work with the owner in Russian.** Keep answers short and concrete; do not
  silently rewrite earlier decisions or requirements. If something is
  impossible in the current environment (no phone, no git, no network), say
  so and deliver the local equivalent.

## Goals and tasks we set ourselves

The long-term goal is a trustworthy, local, encrypted notebook for Windows
and Android that works without a server and does not lose data.

**Product goal**
- One private place for notes, chains of investigation steps, a graph
  ("web") of people / places / events / documents and Excel-like tables —
  encrypted with the user's password, portable between machines, with two
  devices synced directly over Bluetooth on demand.
- Stay fast and small: no Electron in the Windows release (one exe), quick
  unlock and open (KDF parameters in the vault header, lazy search index,
  parallel frame decryption), small APK.

**What the product must keep supporting**
- Notes: Markdown, folders, tags, attachments, archive, trash, undo, search,
  formatting toolbar, character count, TXT/MD/DOCX import.
- Chains: several independent chains, ordered steps, statuses (planned /
  lead / done), comments, links to notes and nodes.
- Web: several webs, tree and map layouts, node cards, search, path between
  nodes, collapse, inspector, keyboard shortcuts.
- Tables: separate section, several tables, Excel formulas with links between
  sheets, `.xlsx` import and export (formulas, number formats, styles, borders,
  merged cells), `.xls` and CSV import, pasting ranges from Excel.
- Data exchange: `vault.nce` backup/export/import, `.ncdata` selective
  export/import of sections or individual records (additive, encrypted with a
  file password; old plain v1 still imports), auto backup
  (day / week / month), readable exports TXT / MD / HTML / DOCX
  (password-protected DOCX).
- Sync: BLE pairing with SAS, trusted devices, conflict forks without data
  loss, profile transfer between devices, sync only by button press.
- Security: Argon2id, key file as a second factor, password strength,
  lockout with a monotonic clock anchor, Android biometrics, screenshot
  protection toggle, action log.
- Interface: RU / EN, design switcher (Ink / Material 3 / Office classic),
  Android haptics, edge-to-edge and Material 3 skin, phone layout,
  reduced-motion support.

**Open and not yet verified (honest status)**
- A Windows release build and an Android debug build completed BLE pairing
  with matching codes, note transfers in both directions and reconnection after
  restarting Windows NoteClean on real hardware. The 2.10.0 Android Service
  Changed cache-refresh was verified live with the official Windows 2.9.1 build
  (first pairing and repeat trusted syncs). Test vaults showed conflicts on
  cardSize and actionLog settings. Profile transfer remains unverified.
- Android haptics, biometrics, safe areas, file picker and handing links to
  the system browser still need dedicated device tests.
- VirusTotal: 1.2.11 was checked (APK 0/65, EXE 1/68 Microsoft ML heuristic);
  newer builds have not been submitted.
- GitHub publishing goes to upstream `misikovich/notesecure`: merge the
  release to `main`, create tag `vX.Y.Z` and attach `NoteClean-X.Y.Z.exe`,
  `NoteClean-X.Y.Z.apk`, `SHA256SUMS.txt` and the release notes. If `gh`
  auth is unavailable in the work environment, prepare `гитхабрелиз_*` and
  the owner uploads it.
- Android 2.0.0 and 2.1.0 were signed with the debug key; users on them need
  export → uninstall → install 2.3.0+ → restore. 2.3.0 restored the original
  certificate (`87772d32…3d7d`); 2.13.3 keeps it (`versionCode` 39).

**Definition of done for a task**
- Behaviour implemented in the shared `web/` layer where possible, both
  platforms, RU and EN.
- `node --test`, `node tools/check.mjs`, CDP checks for new UI flows, a build
  and smoke check of the exe (`NoteClean-<version>.exe`) and the APK
  (`apksigner`, asset comparison, `versionCode`).
- Docs updated: `CHANGELOG.md`, `README.md`, `SECURITY.md`, `AGENTS.md` when
  needed; release notes and SHA-256 in the upload folder.
- No secrets or personal data in the upload folder.
- The answer to the owner states what was verified and what was not (no
  phone, no live sync, etc.).

## Layout

```
web/
  core/        crypto, vault file format, store, BLE sync protocol (no DOM), spell.js (2.3),
               formula.js + numfmt.js (Excel formulas and number formats), zip.js
  ui/          index.html, app.css, one script per area (notes, graph, sheets, chains, sync, settings);
               android.css + m3.js are the Material 3 phone skin; design.css holds the
               Material 3 · Pixel tokens; classic.css is the full 1.3 Office skin (with its
               own phone layout); theme.js switches between Ink / Material 3 / Office classic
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
- The word context menu (right-click in a note) asks `spellCheck` /
  `spellAdd` (`desktop/src/spell.rs`, Windows `ISpellChecker` COM + portable
  `data/spell-user.txt`). Only letters plus inner `-`, `'`, `’` (1..64 chars)
  are accepted; the language comes from the alphabet (Cyrillic → `ru-RU`,
  Latin → `en-US`). `spellAdd` appends the word (lowercase, one per line) to
  `data/spell-user.txt` inside the portable folder; the system dictionary is
  never modified. Because native WebView2 underlines only consult the system
  dictionary, `#note-body` gets `spellcheck="false"` on Windows and
  `notes.js` draws its own wavy underlines in `#note-mirror` using
  `spellCheckMany` (≤1000 words per batch). Android has no spell-check IPC,
  keeps native spell check and the formatting/edit menu behaviour.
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
- Release signing uses `android/noteclean.keystore` (not in git), with
  passwords from `NC_STORE_PASSWORD` / `NC_KEY_PASSWORD` (alias
  `noteclean`). Without the keystore, the release
  build is signed with the debug key. That APK installs, but it can't update
  an install signed with the real key. Since 2.2.0 the original keystore is
  used again (same certificate SHA-256 `87772d32…3d7d` as 1.3.1 and 2.2.0;
  `versionCode` 32 installs over them). 2.0.0 and 2.1.0 were signed with the
  debug key (`adf38494…96e9`) and need export → uninstall → install →
  restore. Back up the keystore: losing it breaks updates.
- `./gradlew assembleDebug` builds `local.noteclean.debug`, which installs
  next to the release app. Debug builds allow screenshots (no `FLAG_SECURE`),
  and the WebView can be inspected through `chrome://inspect` or
  `adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>`.
- Bump `versionCode` / `versionName` in `android/app/build.gradle`, the
  `VERSION` in `web/ui/app.js` and `version` in `desktop/Cargo.toml`
  together.

### Releases

Build both artefacts and archive them in `release/` as
`NoteClean-<version>.exe` and `NoteClean-<version>.apk`, then add both sums to
`release/SHA256SUMS.txt`. Stage the upload copy in `dist/` (git-ignored) and
run `gh release create v<version> dist/* --target main`. Put SHA-256 sums and
any signing caveats in the notes.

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
  from the wallpaper on Android 12+. The design switcher: `design.css` holds
  only the Material 3 · Pixel overrides under `html[data-design="m3"]`
  (baseline dark Material 3, lavender `#D0BCFF`); `classic.css` is a separate
  full Office skin (our 1.3 look) enabled by `theme.js` via `#design-css-classic`
  only when `classic` is chosen — in that mode `#android-css` is disabled and
  `classic.css` carries its own 1.3 phone layout; `ink` is the untouched
  default. Never let a classic rule leak into Ink or Material 3. Use one
  accent (`--accent`, coral in Ink) for selection, the current item and the
  primary signal. Node kinds use `--kind-*`, which `graph.js` reads at draw
  time. Spacing is on a 4px grid. Fonts are IBM Plex Sans and Mono, bundled
  (Segoe UI in Office classic).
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
  are a normal record type again since 2.3.0 (restored from our 1.3.1):
  `Store.prototype.migrateChains` was removed, old chain records open as
  chains. `.ncdata` export/import lives in `Store.exportData` / `importData`
  (the payload format v1 is unchanged); the file envelope is encrypted in
  `web/core/crypto.js` (`sealDataxfer` / `openDataxfer`, v2), and the password
  prompts live in `web/ui/dataxfer.js`. Old plain `.ncdata` v1 files still
  import without a password.
- **Hosts stay thin.** Logic belongs in `web/`. A new host capability needs
  three pieces: a `bridge.js` method, `desktop/host/host.js` with an IPC
  command in `desktop/src/main.rs`, and a `@JavascriptInterface` in
  `VaultBridge.java`.

## Security notes

See [SECURITY.md](SECURITY.md) for the crypto, the lockout, pairing and
platform hardening. Don't add network access, telemetry, an embedded browser
or third-party runtime dependencies. Links leave the app only through
`openExternal` to the system handler, after the address confirmation.
