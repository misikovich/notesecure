# Changelog

## 2.7.0

- **The profile trash button now only hides the profile from the list —
  nothing is deleted.** On the lock screen the trash button removes the row
  at once, without asking for a password or key file: the app forgets the
  profile and stops asking for its password, while `vault.<id>.nce`, local
  settings, attempts and biometric data stay on disk. An «Undo» toast brings
  the profile back. Settings → Profiles now has «Remove profile from list…»
  instead of deleting: it shows a confirm-only dialog (no password fields)
  and the same Undo toast. Forgotten entries are recorded in `profiles.json`
  (`forgotten`) so a reload does not resurrect them via `vault.<id>.nce`;
  the profile list, active profile and Undo work exactly as before. If the
  active profile is hidden, the next one becomes active, or a temporary
  «Main» placeholder appears when the list is empty; a new vault created
  after that gets its own file and never reuses the forgotten `vault.nce`.
- **Record picker for readable exports (TXT / Markdown / HTML / DOCX).** The
  four buttons in Settings → «Export data (readable formats)» now open the
  same picker as `.ncdata` («Select all» / «Clear all», counter, per-section
  and per-record ticks, cancel / export). Notes are exported grouped by
  folder with archived ones marked «архив»; tables include evaluated formula
  results and drop empty trailing rows and columns; chains show statuses,
  comments and resolved links to notes/nodes; webs list nodes with their kind
  names and only the links whose both ends are among the selected nodes.
  Files are named `NoteClean-export-<date>.<ext>` and their content stays in
  Russian regardless of the UI language. For DOCX the profile-password dialog
  opens above the still-open picker, and cancelling it returns to the picker.
  Passwordless profiles still save a plain, unencrypted DOCX.
- Version 2.7.0: `App.VERSION`, `package.json`, `desktop/Cargo.toml` /
  `Cargo.lock`, `desktop/assets/app.rc` (2,7,0,0), Android `versionCode 27` /
  `versionName "2.7.0"`.
- Screenshots: `docs/screenshots/2.7-profile-forgotten.png`,
  `2.7-profile-remove-modal.png`, `2.7-export-picker.png`,
  `2.7-export-picker-classic.png`, `2.7-export-picker-android.png`.

## 2.6.0

- **Profile management on the start screen.** Each profile row in the profile
  picker now has a pencil and a trash button. A profile can be renamed in
  place (only the name in `profiles.json` changes; ID, vault files, password
  and keys stay the same) and deleted right from the list after the usual
  password / key-file confirmation for that profile. The same rename action
  is available in Settings → Profiles. Deleting a profile removes only its
  files and trust data; deleting the active profile switches to the next one.
- **Android: fixed the “Forget” button in Trusted devices.** The row now lets
  the device name/ID column shrink and truncate the ID, while the button keeps
  its full width and never wraps or clips.
- **Removed the bottom sidebar status line** (`Windows-ПК · WIN · main`);
  the lock button stays at the bottom of the sidebar.
- **Fixed after the 2.6.0 UI review:** profile-picker names are left-aligned
  and the pencil / trash icons are centered in equal hit areas in all three
  designs (including the classic phone layout); switching the interface
  design no longer leaves the active navigation highlight at the old
  position.
- **Android: fixed the floating “+” button on the lock screen.** The button
  lives in a dock outside `#app`, so after locking from the notes list it
  stayed on top of the lock and new-profile screens, often collapsed to a
  round “+” after scrolling. It is now hidden while the app is closed and
  comes back full size on the notes list after unlocking.
- Version 2.6.0: `App.VERSION`, `package.json`, `desktop/Cargo.toml` /
  `Cargo.lock`, `desktop/assets/app.rc` (2,6,0,0), Android `versionCode 26` /
  `versionName "2.6.0"`.

## 2.5.0

- **Selective `.ncdata` export.** Settings → «Export data» now opens a picker
  listing every note (archive included), table, chain and web. Tick whole
  sections or individual records, see how many are selected, and export only
  those. For a web, only its nodes and the links whose both ends are selected
  are written. `Store.exportData` accepts either `true` (whole section) or an
  array of record IDs; the old call shape keeps working and imports stay
  additive with remapped IDs.
- **Character count in notes.** The note metadata line shows
  `Символов: N` / `Characters: N` for the note text, updates as you type and
  counts Unicode code points (an emoji is one character).
- **Fixed note switching during autosave.** Switching to another note inside
  the 600 ms debounce window could write the previous editor text into the
  newly opened note; a deferred save now remembers its target note.
- Version 2.5.0: `App.VERSION`, `package.json`, `desktop/Cargo.toml` /
  `Cargo.lock`, `desktop/assets/app.rc` (2,5,0,0), Android `versionCode 25` /
  `versionName "2.5.0"`.
- Screenshots: `docs/screenshots/2.5-export-picker.png`,
  `2.5-export-picker-classic.png`, `2.5-note-chars.png`,
  `2.5-android-export-picker.png`.

## 2.4.0

- **Office · classic now looks like 1.3.** The classic option is a separate
  full skin, `web/ui/classic.css`, enabled only while Office is selected
  (`#design-css-classic`; on the phone it also replaces `android.css` for
  that mode): Outlook-like sidebar with the blue active row, 220 px menu,
  `#2B2B2B` bordered panels with 10 px gaps, flat square buttons and boxed
  inputs, native square checkboxes, note cards without dates, the 1.3 boxed
  editor with its text-glyph formatting toolbar (`Ж К Ч З | H == aA …`),
  1.3-style settings cards, logs, modals, toasts and context menus, the
  graph panel with the two-row toolbar and `#171717` canvas, boxed title
  fields for notes, tables and chains, and the 1.3 phone layout (bottom
  navigation, grid cards, round blue FAB, full-screen editor without the
  navigation bar, keyboard-aware layout).
- Ink and Material 3 · Pixel are untouched: `design.css` keeps only the
  Material 3 tokens, and `theme.js` only toggles the classic and
  `android.css` stylesheets when Office is chosen.
- Version 2.4.0: `App.VERSION`, `package.json`, `desktop/Cargo.toml` /
  `Cargo.lock`, `desktop/assets/app.rc` (2,4,0,0), Android `versionCode 24` /
  `versionName "2.4.0"`.
- Screenshots: `docs/screenshots/2.3-design-classic-notes.png` (updated),
  `2.4-classic-note.png`, `2.4-classic-chain.png`, `2.4-classic-sheet.png`,
  `2.4-classic-settings.png`, `2.4-classic-android-notes.png`,
  `2.4-classic-android-note.png`, `2.4-classic-android-chain.png`,
  `2.4-classic-android-settings.png`, `2.3-android-classic-chains.png`.

## 2.3.0

- Android: moved Sync from the bottom navigation bar to Settings.
- Sync now stops on a transport error or disconnect, dismisses pending pairing
  prompts and allows cancellation. Android waits for the NoteClean subscription
  and ignores disconnects from unrelated Bluetooth devices.
- Windows now queries both Bluetooth characteristics directly on each connection.
  An empty Windows cache could make a compatible phone appear unsupported.
- The Bluetooth device picker follows the current NoteClean theme and design.

Our own follow-up to 2.2.0: the features and designs from our local 1.3.1
(`shared/` in the main project) that 2.x had dropped are brought back, on top
of the 2.2.0 code base. Vault format and sync protocol are unchanged.
`versionCode` 23 (above 2.2.0's 22), signed with the same `noteclean.keystore`
as 1.3.1 and 2.2.0.

**Design (switcher from our 1.3.0/1.3.1; Material palette retuned)**
- Settings → Appearance → **Interface design** (`#st-design`, local device
  setting, `localStorage nc.design`, not synced):
  - **NoteClean 2 · Ink** — the original 2.x look (default, unchanged);
  - **Material 3 · Pixel** — the baseline dark Material 3 (Material You)
    scheme, seed `#6750A4`: lavender primary `#D0BCFF` with `#381E72`
    on-primary, primary-container `#4F378B`, secondary-container `#4A4458`,
    tertiary `#EFB8C8`, surfaces `#141218` → `#1D1B20` → `#211F26` →
    `#2B2930` → `#36343B`, text `#E6E0E9` / `#CAC4D0` / `#938F99`, outline
    `#49454F`, 12–28 px radii, pill buttons; on Android it also overrides the
    Material 3 roles (`--md-*`). (The sage palette of our 1.3.1 was dropped —
    the tone looked bad.)
  - **Office · classic** — our design before 1.3.0: `#1F1F1F` background,
    `#0F6CBD` / `#60CDFF` accents, `#C792EA` links, 4 px radii, Segoe UI.
- New files `web/ui/theme.js` and `web/ui/design.css` (loaded after
  `app.css` / `android.css`); `graph.js` re-reads the canvas palette on a
  design change; `m3.js` keeps both alternative designs dark for the system
  bars. Both are dark even when the theme setting is light.

**Restored from our 1.3.1**
- **Chains** (`#view-chains`, `web/ui/chains.js`, `web/core/store.js`): several
  independent chains of steps with title, description, ordered steps, step
  status (planned / lead / done), comments, links to notes/nodes, search
  indexing, sync and `.ncdata`. The 2.0 `migrateChains()` (chains → checklist
  notes) is removed: old chain records open as chains again.
- **`.ncdata` export/import** (`web/ui/dataxfer.js`, `Store.exportData` /
  `Store.importData`): Settings → «Export and import data (.ncdata)» with
  checkboxes for notes (including archive), tables, chains and webs (nodes and
  edges). Both directions use the same 64 MiB limit for plain UTF-8 JSON.
  Import assigns new record IDs and remaps chain links and web edges.
  Export waits for the native host to confirm the write.
- **Haptic feedback (Android)** (`web/ui/haptics.js`, `VaultBridge.haptic`,
  `VIBRATE` permission, Settings → «Haptic feedback» → «Vibrate on actions»):
  short system vibrations for taps, toggles, drags, confirmations and errors;
  local device setting (`localStorage nc.haptics`), respects the system
  "touch vibration" switch.
- **Custom spell-check dictionary** (`web/core/spell.js`, 312 Russian/English
  youth and internet words): `App.applySpell` sends the list through
  `NC.bridge.setSpellCheck` to Android's user dictionary
  (`VaultBridge.setSpellCheck`).

**Also**
- Links stay offline: the built-in link viewer from our 1.3.1 is not
  restored. `http:`, `https:` and `mailto:` links in notes open in the system
  browser or mail app after the address confirmation, as in 2.2.0; the
  Android manifest has no `INTERNET` permission and no cleartext traffic.
- Version 2.3.0: `App.VERSION`, `package.json`, `desktop/Cargo.toml` /
  `Cargo.lock`, `desktop/assets/app.rc` (2,3,0,0), Android `versionCode 23` /
  `versionName "2.3.0"`.
- Tests: `tests/core.test.js` now covers chains (creation, steps, statuses,
  search, deletion), `.ncdata` export/import (new ids, links, validation,
  size limits) and the spell dictionary. Browser tests cover locking with a
  chain open, external links, large transfers and failed writes.
- `AGENTS.md`: added the project principles and goals (privacy, encryption,
  portability, compatibility, design, RU/EN, testing, versioning and signing
  rules) distilled from the planning and dialogue journals, so AI agents and
  new contributors follow them.
- Screenshots of the result: `docs/screenshots/2.3-chains-ink.png`,
  `2.3-design-m3-notes.png`, `2.3-design-m3-settings.png`,
  `2.3-design-classic-notes.png`, `2.3-android-m3-chains.png`,
  `2.3-android-m3-notes.png`, `2.3-android-classic-chains.png`,
  `2.3-android-chains-detail-ink.png`.

## 2.2.0

An Android redesign. The vault format and the sync protocol are unchanged,
and 2.2.0 installs over 2.0.0 and 2.1.0.

**Changed (Android)**
- The app follows Material 3. It has a bottom navigation bar with five tabs
  (lock moved to the top bar), a floating "New" button, a search bar, filter
  chips for folders and tags, and rounded cards, dialogs and menus.
- Light and dark themes follow the system or Settings → Appearance → Theme.
  Before, Android was always dark.
- Android 12+ can take colours from the wallpaper (Settings → Appearance →
  Colors).
- Screens animate in the Material way: the editor slides in from the list,
  dialogs grow from the centre, and the web inspector is a bottom sheet. With
  reduced motion this is cut down to fades.
- Status and navigation bars take the app's colour, and content no longer
  runs under them.
- The web view pans the selected node above the inspector sheet. The legend
  stays clear of the add button.
- Table columns fit the phone, and row numbers line up with the cells.

**Fixed**
- Two backup and delete-profile texts stayed in Russian in English mode.

**Note for 1.x users:** Android can't install 2.x over 1.x because the
signing key changed. Export a backup, uninstall, install, then "Restore from
backup" (see the README).

## 2.1.0

A sign-in and polish release. The vault format and the sync protocol are
unchanged.

**Changed**
- Creating a vault is a welcome step, then one password field. Options
  (profile name, passwordless vault) sit under "Options".
- Unlocking is a profile menu and one password field with a go button. A new
  profile can be created from the profile menu.
- Icons come from one consistent set, checkboxes are switches, and menus,
  sheets, toasts and screen changes animate (less with reduced motion).
- Markdown preview renders checklists as boxes.
- Note previews skip checklist and list markers and a heading that repeats
  the title.
- The web view's mode hint floats over the canvas, so the graph no longer
  jumps.
- "Tables" instead of "Tbl." in the English phone tab bar.

## 2.0.0

A cleanup release: about half of the code is gone, and the interface was
redesigned. The vault format and the sync protocol are unchanged.

**Changed**
- One web UI in `web/` is shared by Windows and Android, replacing three copies.
- New look: IBM Plex type (bundled, works offline), quiet dark and light
  themes, a single coral accent. Settings → Appearance → Theme follows the
  system or can be fixed.
- Web view: node colour shows the type (person, place, event, document,
  note, other), coral marks the selection and found paths, plus a type legend
  and an empty state. "Fit" accounts for label width.
- Deleting or archiving a note no longer asks for confirmation. A toast offers
  Undo for 6 seconds instead.
- Toasts pause while hovered and can carry an action.
- Links in notes open in the system browser after an address confirmation.
- The interface language follows the system on first run (Russian for
  ru/uk/be/kk, English otherwise).
- Dates in note lists are short and locale-aware.
- Password-protected DOCX export uses WebCrypto instead of a bundled SHA-512.

**Removed**
- The Electron build for Windows. The Rust exe (about 1.7 MB) is the Windows app.
- The built-in link viewer, together with the Android INTERNET permission.
- Investigation chains. Existing chains become checklist notes in the folder
  "Цепочки" on first unlock.
- Spell-check dictionary plumbing (the system spell checker still works),
  "human input" checks, and debug-flag obfuscation in the exe.

**Developer**
- `npm run dev`, `npm test`, `npm run test:e2e` (Playwright), `npm run check`
  (i18n and CSP checker).
- Cross-compiles the Windows exe from Linux (`x86_64-pc-windows-gnu`).
- Android release builds fall back to the debug key when
  `android/noteclean.keystore` is absent.

## 1.x

The 1.x history (1.0 to 1.2.15, in Russian) is in git: see
`git show 127ec0b:CHANGELOG.md`.
