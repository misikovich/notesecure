# Changelog

## 2.13.3

- **Marked data root and a Windows folder picker for auto backups.** Settings →
  Backup now shows the data folder root in a highlighted block (`Корень папки
  данных`) together with the folder where the copy is saved: the absolute
  `data` and `data\exports` paths next to the exe on Windows, the app data
  folder and `Download/NoteClean` on Android (`fileRoots` IPC in
  `desktop/src/main.rs` / `VaultBridge.paths()`; `NC.bridge.roots()`).
- **Choose the auto backup folder (Windows only).** The Windows build adds
  «Выбрать папку» / "Choose folder" and «Папка по умолчанию» / "Default
  folder" buttons: `IFileOpenDialog` with `FOS_PICKFOLDERS` in
  `desktop/src/sys.rs`, IPC `pickFolder`, and an optional `dir` for
  `saveExport` that writes atomically (tmp + rename) into the chosen absolute
  folder. The choice is stored locally per profile
  (`localStorage` `nc.autoBackupDir.<profile>`) and used only by automatic
  backups (`NoteClean-auto-ГГГГ-ММ-ДД.nce`); manual export, import and
  `.ncdata` stay in `data/exports`. Android has no folder picker and keeps
  `Download/NoteClean` (a stale stored path is ignored); the browser/dev mode
  keeps `data/exports` through a blob download.
- Tests: two Playwright tests cover the root block, choosing and resetting the
  folder, saving the automatic copy to the chosen folder, EN strings, Android
  ignoring a stored folder and hiding the picker.
- Version 2.13.3: `App.VERSION`, `package.json` / `package-lock.json`,
  `desktop/Cargo.toml` / `Cargo.lock`, `desktop/assets/app.rc` (2,13,3,0),
  Android `versionCode 39` / `versionName "2.13.3"`.

## 2.13.2

- **Right-click on a word in a note (Windows).** Instead of the long
  formatting menu, right-clicking a word now opens a short word menu. For a
  misspelled word it shows up to five spelling suggestions and «Добавить в
  словарь» / "Add to dictionary"; for a correctly spelled word it shows a
  compact edit menu (Cut / Copy / Paste / Select all). The check and
  suggestions come from the Windows system spell checker via the desktop
  host: `desktop/src/spell.rs` (`ISpellChecker` COM, read-only), IPC
  `spellCheck` / `spellCheckMany` / `spellAdd` in `desktop/src/main.rs`, and
  `ncWin.spellCheck` / `ncWin.spellCheckMany` / `ncWin.spellAdd` in
  `desktop/host/host.js`. The language is chosen by the word's alphabet
  (Cyrillic → `ru-RU`, Latin → `en-US`); the host accepts only words of
  letters and inner `-`, `'`, `’` up to 64 characters.
- **Portable user dictionary and own underlines.** «Add to dictionary»
  appends the word to `data/spell-user.txt` next to the exe (one lowercase
  word per line), so the feature stays portable and never touches the system
  dictionary in `%APPDATA%`. Native WebView2 underlines only know the system
  dictionary, so the note textarea turns native spell check off and
  `web/ui/notes.js` draws wavy underlines in the existing mirror layer
  (`spellCheckMany` checks unique words in one batch; added words are
  accepted at once and stay accepted after restarting NoteClean). The
  Settings → Spell check panel says that added words are stored in `data/`.
  If the spell host is unavailable, no custom underlines appear and the
  previous behaviour stays.
- **Selection and non-Windows behaviour kept.** Right-clicking a multi-word
  selection still opens the formatting menu; right-clicking empty space, a
  correctly spelled word, or any word when the spell host is unavailable
  (Android, browser) never shows the spell menu. The menu is translated
  (RU / EN) and closes on Escape, scroll, resize or an outside click.
- Tests: three Playwright tests cover the spell menu, adding a word, the
  custom underline layer, suggestions, the fallback edit menu, the English
  UI, multi-word selections, empty space and the no-host case.
- Version 2.13.2: `App.VERSION`, `package.json` / `package-lock.json`,
  `desktop/Cargo.toml` / `Cargo.lock`, `desktop/assets/app.rc` (2,13,2,0),
  Android `versionCode 38` / `versionName "2.13.2"`.

## 2.13.1

- **Drop files into any section.** Image files dropped from Explorer (or
  another window) into NoteClean now work everywhere, not only over an open
  note:
  - **Notes:** over the open note the image is inserted at the drop point as
    the same inline photo attachment (`![](nc-att:ID)`) you get from the
    clipboard or toolbar; several images at once go in order. Over the list,
    folders or an empty editor a new note with the photo is created. TXT / MD
    / DOCX files dropped on the section are imported as notes (protected DOCX
    asks for its password as usual).
  - **Tables:** XLSX / XLSM / XLS / CSV / TSV files are imported as tables; a
    cell range dragged from Excel is pasted into the grid under the cursor
    (like Ctrl+V, with undo); an image creates a note with the photo.
  - **Settings:** `vault.nce` opens the same restore confirmation as the
    import button, `.ncdata` / `.json` imports data (an encrypted `.ncdata`
    asks for its password), an image creates a note.
  - **Web, chains, sync:** a dropped image creates a note with the photo and
    opens it in Notes.
  Each section highlights and shows a drop hint while files are dragged over
  it; unsupported files are rejected with a clear toast. A dropped file never
  navigates the WebView window to `file://` (the global guard in `app.js`).
- **Photo chips stay in the note.** Chips in the editor are marked
  non-draggable (`draggable=false` and `dragstart` is cancelled), so a stray
  drag cannot pull the picture out of the note.
- **Bad or unknown files never change the vault.** A dropped image is decoded
  before the new note is created; the file type is recognized by extension
  when the OS sends an empty MIME type (Explorer often does).
- **`.ncdata` files are encrypted.** Exporting data now asks for a password
  (entered twice, checked for strength like the profile password) and writes
  an encrypted envelope (v2): the JSON payload from `Store.exportData` is
  sealed with AES-256-GCM under a key derived from that password by the same
  KDF as the vault (Argon2id, PBKDF2-SHA512 fallback), with a random salt and
  IV on every export. The payload format itself (`Store.exportData` /
  `Store.importData`) is unchanged, so an encrypted file imports back with the
  same additive merge and id remapping. Importing an encrypted `.ncdata` asks
  for its password (wrong password shows "Неверный пароль файла" and asks
  again, up to 10 tries; Cancel leaves the vault untouched). Old unencrypted
  `.ncdata` (v1) files still import without a password. The settings panel
  text, RU / EN strings and the `.ncdata` import hint are updated.
- All new strings are translated (RU / EN).
- Version 2.13.1: `App.VERSION`, `package.json` / `package-lock.json`,
  `desktop/Cargo.toml` / `Cargo.lock`, `desktop/assets/app.rc` (2,13,1,0),
  Android `versionCode 37` / `versionName "2.13.1"`.

## 2.13.0

- **Folder management for notes.** The folder list now holds only real
  folders: the "Без папки" row is gone (notes without a folder still live
  outside folders). Folders can be created, renamed and deleted from the
  folder column, and from the "Папки" chip (folder manager) on the phone
  layout. Renaming a folder moves every note in it; deleting a folder keeps
  its notes and returns them to "Без папки". "Все заметки" is a filter, not a
  folder, and has no rename/delete actions. The folder list is stored in the
  encrypted profile settings and syncs with the vault; older profiles keep
  their folder list derived from the notes.
- **Moving notes between folders.** The folder dropdown inside the note editor
  is replaced by a "Move to folder" button in the editor toolbar. It opens a
  picker with "Без папки", every folder and "Новая папка…"; the current folder
  is highlighted, the move is confirmed with a toast, and a new note inherits
  the folder selected in the list.
- **Drag notes into folders.** Press and hold a note card on a touch screen
  (about 0.4 s, then drag) or drag it with the mouse, and drop it onto a
  folder in the folder column — or onto a folder chip on narrow windows and
  the phone layout. The target folder is highlighted while hovering, and
  releasing moves the note into it. "Все заметки" and the note's current
  folder are not drop targets; reordering cards inside the list works as
  before. On phones the chip row stays pinned under the top bar while a card
  is being dragged, so folders scrolled out of view remain reachable.
- **Folder row in the notes sidebar.** In the «Папки» column the note count
  is pinned to the right edge on one vertical line, and the rename/delete
  buttons appear over it on hover, focus or selection without shifting the
  row. The folder icon and the action buttons light up with the title
  instead of staying dim. Touch screens and the Android skin keep both
  buttons always visible in their own place; drop-target highlighting and
  the Office classic design are respected.
- **Password-protected DOCX import.** Notes → «Импорт заметок» now accepts
  Word files saved with "Encrypt with Password" (`.docx` wrapped in an
  OLE/CFB container, ECMA-376 Agile Encryption 4.4 and Standard Encryption
  2.2–4.2). The app asks for the file password, decrypts the package in
  memory and imports the text as a note. A wrong password asks again, Cancel
  skips the file with a toast and leaves the vault untouched; a file with
  unsupported Word encryption gets a clear hint, and old binary `.doc` files
  are still rejected. The decryption code is the same one already used for
  locked Excel files, so there is no new crypto or network code.
- **Markdown ordered lists are numbered correctly.** Preview now respects the
  first number (`5.` / `5)` renders `<ol start="5">`), supports `)` as the
  delimiter, keeps loose lists (blank lines between items) as one list, and
  starts a new list when the item type changes or a paragraph interrupts it.
- All new strings are translated (RU / EN).
- Version 2.13.0: `App.VERSION`, `package.json` / `package-lock.json`,
  `desktop/Cargo.toml` / `Cargo.lock`, `desktop/assets/app.rc` (2,13,0,0),
  Android `versionCode 35` / `versionName "2.13.0"`.

## 2.12.0

- **Tables can be exported to Excel.** The export button above a table (and
  `XLSX` in Settings → readable export) writes a real `.xlsx`: values, live
  formulas with their last results, number and date formats, fonts, fills,
  borders, alignment, merged cells, column widths and row heights. Sheets the
  formulas refer to are put in the same file. A password is optional
  (ECMA-376 Agile, AES-256); without one the file is not encrypted.
- **About 190 Excel functions instead of 14.** Lookup (`VLOOKUP`, `XLOOKUP`,
  `INDEX`/`MATCH`), conditional (`SUMIFS`, `COUNTIFS`, `IFERROR`), text, date,
  statistical and financial functions, with Russian names (`СУММ`, `ВПР`, …),
  Excel operator precedence and Excel error values.
- **Formulas work across sheets.** `'Sheet name'!A1` links sheets of the same
  imported workbook and other tables by name.
- **Import keeps more of the workbook.** Number and date formats, merged cells,
  borders, wrapping, strikethrough, line breaks and defined names. Shared
  formulas no longer damage sheet names, and an empty fill in the file no
  longer shifts the colours of all cells. A formula NoteClean cannot calculate
  becomes its last value, and the import message says how many there were.
- **Paste a range from Excel** into a cell: it fills the neighbouring cells and
  can be undone. `Alt+Enter` adds a line break in wrapped or multi-line cells.
- Not supported: charts, pivot tables, conditional formatting, data
  validation, comments, pictures, macros, multi-cell array formulas and
  structured table references. Formulas in old `.xls` files are still imported
  as values. Border colours and dash styles are not kept.
- The new table fields are additive: old vaults and `.ncdata` files open
  unchanged.
- Version 2.12.0: `App.VERSION`, `package.json` / `package-lock.json`,
  `desktop/Cargo.toml` / `Cargo.lock`, `desktop/assets/app.rc` (2,12,0,0),
  Android `versionCode 34` / `versionName "2.12.0"`.

## 2.11.0

- **No text or table volume limits.** Removed length caps and truncation for
  note titles/bodies/tags/folders, attachments names, sheet cells, chain
  titles, descriptions, comments and step count, graph node
  labels/descriptions, web names and profile names. Tables are no longer
  capped at 500 rows × 26 columns: adding/removing rows and columns, formulas
  (columns beyond Z, rows beyond 500), `.xlsx`/`.xls`/CSV/HTML import,
  `.ncdata` and sync keep every cell. The 512-style palette and 50000
  styled-cell limits are gone, and encrypted `.xlsx` decryption no longer
  rejects sheets over 512 MB. `.ncdata` no longer truncates fields, drops
  extra tags or rejects files by record/chain-step counts, and the 64 MiB
  export/import limit is gone. Profile transfer no longer has a 16 MiB cap
  or a 65534-part cap (the vault is sent in as many parts and frames as
  needed, frames are built one part at a time). Remote records no longer
  have an 8 MiB limit, and DOCX inflate has no 64 MiB output cap.
- **Photos keep their original size and format.** Inserting a photo into a
  note no longer downscales it above 4096 px or recompresses it to JPEG when
  its data URL is over 2 MB; the original file bytes are stored.
- **Sync of large records between updated devices.** New handshakes
  advertise an extra `big` flag after signing (old peers ignore it); a
  message that would need more than 65535 frames is split into encrypted
  `part` messages and reassembled on the other side. Old peers keep the
  previous per-message frame limit.
- The note metadata line no longer shows the internal record version
  number (the character counter stays).
- Structural limits remain: handshake and profile header messages must fit
  into a single 1.2.x message (65535 frames), DOCX export is ZIP32 (<4 GB),
  BLE frames stay within the GATT payload, passwords are still at least 8
  characters, and natural memory/JS/DOM limits apply.
- Version 2.11.0: `App.VERSION`, `package.json` / `package-lock.json`,
  `desktop/Cargo.toml` / `Cargo.lock`, `desktop/assets/app.rc` (2,11,0,0),
  Android `versionCode 33` / `versionName "2.11.0"`.

## 2.10.0

- **Windows → Android sync no longer gets stuck on a stale Windows GATT
  cache (`0x80070016` / `0x8000FFFF`).** Windows keeps a GATT service cache
  for a bonded Pixel; after the phone's service table changes, Windows can
  rediscover services against that stale cache and fail the service request.
  On connect the Android peripheral now adds a temporary GATT service, so the
  Android Bluetooth stack sends the standard Service Changed indication
  (`0x2A05`, range up to `0xFFFF`); Windows drops the old cache and opens the
  live services. The temporary service is removed when the central
  disconnects, and the NoteClean service keeps the same sync protocol and
  UUIDs as before.
- Verified live with the official Windows 2.7.0 and 2.9.1 builds and the
  updated Android debug build: pairing with matching SAS, note transfers in
  both directions, and repeat syncs with a trusted device.
- Version 2.10.0: `App.VERSION`, `package.json` / `package-lock.json`,
  `desktop/Cargo.toml` / `Cargo.lock`, `desktop/assets/app.rc` (2,10,0,0),
  Android `versionCode 32` / `versionName "2.10.0"`.

## 2.9.1

- **Windows → Android sync: `0x8000FFFF` («Разрушительный сбой») on the first
  GATT service request.** The connection now creates a `GattSession`
  (`GattSession::FromDeviceIdAsync`) and sets `MaintainConnection = true`
  before calling `GetGattServicesWithCacheModeAsync(Uncached)` — Windows
  brings the BLE link up and keeps it during discovery instead of failing the
  first request with `E_UNEXPECTED` / `0x8000FFFF`. If an attempt still fails
  (including `0x8000FFFF`, `0x80070016` or «устройство недоступно»), the
  device and session are closed and the next attempt opens a fresh
  `BluetoothLEDevice` + `GattSession` (up to 3 attempts with 400/900 ms
  backoff); a failed attempt no longer reuses a possibly poisoned WinRT
  object.
- The sync screen maps a remaining `0x8000FFFF` / «Разрушительный сбой» to a
  plain hint (RU/EN): restart Bluetooth on the computer and sync on the phone.
- Version 2.9.1: `App.VERSION`, `package.json` / `package-lock.json`,
  `desktop/Cargo.toml` / `Cargo.lock`, `desktop/assets/app.rc` (2,9,1,0),
  Android `versionCode 31` / `versionName "2.9.1"`.
- Screenshots: `docs/screenshots/2.9.1-sync-hint.png`.

## 2.9.0

- **Windows → Android Bluetooth sync no longer fails with `0x80070016`
  («Устройство не опознает команду»).** On Windows 11 the WinRT calls
  `GetGattServicesForUuidAsync` / `GetCharacteristicsForUuidAsync` (ATT Find
  By Type Value) can be rejected by the Android GATT server with
  `ERROR_BAD_COMMAND (0x80070016)`, even though the NoteClean service is
  present. Discovery now enumerates all services and characteristics (Read By
  Group Type, `BluetoothCacheMode::Uncached`) and picks the NoteClean ones, so
  the bad ATT command is never sent; the initial service lookup is retried up
  to three times with a short backoff if the first exchange after connecting
  fails, and the idle liveness probe uses the same unfiltered discovery. If
  the stack still returns `0x80070016`, the sync screen replaces the raw
  Windows error with a plain hint to restart sync on the phone.
- Version 2.9.0: `App.VERSION`, `package.json` / `package-lock.json`,
  `desktop/Cargo.toml` / `Cargo.lock`, `desktop/assets/app.rc` (2,9,0,0),
  Android `versionCode 30` / `versionName "2.9.0"`.
- Screenshots: `docs/screenshots/2.9-sync-hint.png`.

## 2.8.0

- **Excel files with a password can now be imported as tables.** Picking a
  password-protected `.xlsx`/`.xlsm`/`.xls` in Tables → «Import from Excel» no
  longer fails with «The file is password-protected»: a dialog asks for the
  file's password (with the file name, an empty-field hint and «Wrong file
  password. Try again.» on a wrong one), decrypts the workbook locally and
  imports the sheets as usual. Supported schemes:
  - `.xlsx`/`.xlsm` — ECMA-376 Agile Encryption (Excel 2010+): AES-128/192/256,
    SHA-1/256/384/512, 4096-byte segments, HMAC integrity check;
  - `.xlsx`/`.xlsm` — ECMA-376 Standard Encryption (Excel 2007): AES-128/192/256-ECB,
    SHA-1, 50000 iterations;
  - `.xls` (BIFF8) — FILEPASS RC4 CryptoAPI (Office 2003+, key 40–128 bit) and
    Office 97 RC4 (40-bit key, MD5 derivation).

  Cancelling the dialog imports nothing and shows no error; in a batch of
  files the dialog is shown only for the encrypted ones. Plain-text `.ncdata`
  import is untouched.
- **Clearer message for the wrong import button.** Choosing an Excel/ODS/CSV
  file in Settings → «Import data (.ncdata)» now says «This is a spreadsheet
  file, not an .ncdata file. Excel and CSV tables are imported in the Tables
  section.» instead of «The file is not UTF-8 encoded».
- Rare Excel encryption schemes (Extensible Encryption, XOR obfuscation in
  old `.xls`) are still not decrypted; they get an explicit message suggesting
  to re-save the file without a password.
- **Windows: hiding the window from screenshots and screen recording
  (optional, off by default).** Settings → «Screenshots and screen recording»
  now also appears on Windows with the switch «Hide the window from
  screenshots and screen recording». When enabled (per profile) the exe calls
  `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` on its window, so
  Win+Shift+S, PrintScreen, screen recorders and screen sharing show only the
  desktop behind it; DevTools/CDP screenshots in dev builds still work. Works
  on Windows 10 2004 (build 19041)+; on older Windows the switch reverts and
  explains that protection is unavailable. Just like Android, it is not
  protection against a camera or hardware capture. The Android switch keeps
  its old behaviour and default (screenshots forbidden).
- **Photos in the note editor look like chat attachments, not raw Markdown.**
  An inserted image (toolbar button, Ctrl+V, Android picker) is stored as a
  short standard markdown token `![](nc-att:ID)` (6-character id) plus the
  `att` attachment (file name, mime, base64); in the editor the token is
  covered by a compact chip of the same width — thumbnail, file name and ×
  (click opens the photo, × removes it from the note). Text flows right after
  the chip, nothing raw is visible, and the chip follows scrolling, resizing
  and line wrapping (on a wrapped line the thumbnail stays on the first part,
  the name and × on the last). Preview mode still renders the full image.
  Old notes with the previous long token `![name · mime](nc-att:ID)` are
  normalized to the short form when opened (tokens with a custom alt text are
  left untouched). Readable TXT/Markdown/DOCX exports print `[photo: name]`
  instead of the raw token. Also fixed: inserting an image right after typing
  could drop the fresh attachment when the pending autosave committed the old
  body first.
- **Readable exports embed photos where the format allows it.** DOCX now
  embeds note photos as real inline pictures (`word/media/imageN.*`, sizes
  taken from the image header and fitted to the page), so Word shows them
  instead of «[фото: имя]»; password-protected DOCX keeps the images too, and
  the CFB writer learned DIFAT sectors so encrypted DOCX larger than ~7 MB
  (several photos) no longer fails. Markdown embeds photos as `data:`-URI
  images (`![имя](data:image/png;base64,…)`), HTML already did, TXT stays
  plain text (`[фото: имя]`). PNG, JPEG, GIF and BMP are embedded; other image
  types (for example WebP) fall back to the text placeholder in DOCX.
- **Tables: Excel-like zoom from 1% to 400%.** A `−  %  +` group in the table
  toolbar, `Ctrl`+mouse wheel (and trackpad pinch), two-finger pinch on a touch
  screen, and `Ctrl`+`−` / `+` / `0` on the keyboard zoom the whole sheet.
  Clicking the percentage resets to 100%. Zoom is done with CSS `zoom` on the
  grid, so scrolling, sticky row/column headers, cell hit-testing and typing
  keep working at any scale; the deep zoom-out (down to 1%) shows a 500-row
  table as a small overview. The zoom level is stored locally (`nc.sheetZoom`)
  and shared by all tables, like window zoom in Excel; the 100% layout is
  unchanged.
- **Excel tables keep the original column widths, row heights and cell
  colours.** Imported `.xlsx`/`.xlsm` and `.xls` sheets now store optional
  `colWidths`, `rowHeights`, `styles` and `cellStyles` fields (old sheets
  without them render exactly as before):
  - column widths (`<cols>` / `COLINFO`) and row heights (`ht` / `ROW`,
    including defaults: 8.43 characters ≈ 64px and 15pt = 20px) are applied in
    pixels, so the sheet looks like the original document — not stretched to
    96px/36px editor defaults; empty formatted cells (for example a filled
    summary cell) are kept and expand the grid;
  - cell fills, text colour, bold, italic, underline, font size and horizontal
    alignment come from `styles.xml` (RGB, theme colours with tint, indexed
    colours) and BIFF8 `FONT`/`XF` records (palette colours). If a cell has a
    fill but Excel did not specify a font colour, the text gets a contrasting
    colour (black on light fills, white on dark ones) instead of blending with
    the dark theme, and the hover/focus highlight is drawn on top of the fill
    instead of being hidden by it. The values are validated in `Store`
    (sizes 8–1600px, colours `#rrggbb`, font 6–96px, at most 50000 styled
    cells), survive `.nce` and `.ncdata` export/import, and are kept in sync
    when rows/columns are added or removed;
  - formulas, dates and plain CSV/HTML/SpreadsheetML imports are unchanged.
- **Tables on Android: fewer freezes on large sheets.** Cell events are
  delegated to the grid instead of 13 000×4 per-input listeners, cells are
  built in a DocumentFragment, saving/blurring a cell or editing the sheet
  title no longer rebuilds the grid, formula results are recalculated only
  when the sheet actually has formulas (and only formula cells are updated),
  two-finger pinch applies zoom once per animation frame, zoom persistence is
  debounced, and the 100% grid width is cached between zoom steps. In desktop
  Chromium a 500×26 table opens in ~0.25s, typing in a cell costs <0.2ms and
  blur-save ~20ms (measured in the CDP check; Android devices were not
  measured directly).
- Version 2.8.0: `App.VERSION`, `package.json`, `desktop/Cargo.toml` /
  `Cargo.lock`, `desktop/assets/app.rc` (2,8,0,0), Android `versionCode 29` /
  `versionName "2.8.0"`.
- Screenshots: `docs/screenshots/2.8-excel-password.png`,
  `2.8-excel-password-android.png`, `2.8-excel-format.png`,
  `2.8-excel-format-android.png`, `2.8-photo-chip.png`,
  `2.8-photo-chip-android.png`, `2.8-table-zoom.png`,
  `2.8-table-zoom-android.png`.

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
