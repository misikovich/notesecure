# Changelog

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
