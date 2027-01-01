<p align="center">
  <img src="web/ui/logo.svg" width="72" alt="">
</p>

<h1 align="center">NoteClean</h1>

<p align="center">
  A locked notebook for the facts you collect: notes, tables, and a web of who is connected to whom.<br>
  Everything stays on your device.
</p>

<p align="center">
  <a href="https://github.com/misikovich/notesecure/releases/latest"><b>Download for Windows or Android</b></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/media/notes-light.webp">
    <img src="docs/media/notes-dark.webp" alt="NoteClean with a note open: a checklist about a harbour meeting" width="900">
  </picture>
</p>

## Follow the thread

Put people, places, events and documents on a web and tie them together.
Pick two of them and NoteClean shows how they connect.

<p align="center">
  <img src="docs/media/path.webp" alt="Selecting Lydia Orlova, then I. Karpov: the path between them lights up" width="900">
</p>

## Mistakes are cheap

Notes take Markdown, folders, tags and checklists. If you delete or archive
something by accident, press Undo.

<p align="center">
  <img src="docs/media/undo.webp" alt="A note goes to the trash and comes back with Undo" width="900">
</p>

## Private by design

- **Encrypted with your password.** Notes are locked with AES-256, and
  password guessing is made deliberately slow. If you forget the password,
  nobody can recover the notes, including us.
- **Nothing leaves the device.** There's no account, no server, no telemetry
  and no ads. The app doesn't use the network at all: the Android app has no
  `INTERNET` permission, and links in notes open in your system browser only
  after you confirm the address.
- **Two devices, no cloud.** Sync a laptop and a phone directly over
  Bluetooth. On Android, open **Settings → Sync**. The first time, you check that both screens show the same code.

<img src="docs/media/phone-notes.webp" alt="NoteClean on a phone" width="260" align="right">

## On your phone too

The Android app has the same notes, tables and web. Unlock it with your
fingerprint, and sync it with your laptop over Bluetooth.

The interface is in Russian and English and follows your system language.
Switch it any time in Settings.

<br clear="right">

## Install

**Windows 10 or 11:** download the `.exe` and run it. There's no installer.
Your notes live in a `data` folder next to the exe, so moving that folder
moves your notes.

**Android 8 or newer:** download the `.apk` and open it. Allow installs from
your browser if Android asks. 2.13.3 installs in place over 2.13.2, 2.13.1,
2.13.0, 2.12.0 and all earlier key-compatible builds (2.11.0, 2.10.0, 2.9.1,
2.9.0, 2.8.0, 2.7.0, 2.6.0, 2.5.0, 2.4.0, 2.3.0, 2.2.0 and 1.3.1; same signing
key; `versionCode` 39).

> **Coming from 2.0.0 or 2.1.0 on Android?** Those two builds were signed with
> a debug key, so 2.13.3 can't install over them. Export a `vault.nce` backup
> first, uninstall the old app, install 2.13.3 and use "Restore from backup".
> Uninstalling deletes the app's local data.
>
> **Coming from 1.0–1.3.1?** The signing key is the original one again, so
> 2.13.3 installs over 1.3.1 as a regular update. (If a very old 1.x build
> refuses, export `vault.nce` in Settings → Backup and restore it after a
> clean install.)

## New in 2.13.3

- **Data root shown, auto backup folder selectable on Windows.** Settings →
  Backup now has a highlighted block with the data folder root and the folder
  where the backup is saved: the absolute `data` and `data\exports` paths next
  to the exe on Windows, the app data folder and `Download/NoteClean` on
  Android. On Windows the auto backup section adds «Выбрать папку» ("Choose
  folder") and «Папка по умолчанию» ("Default folder"): the chosen folder is
  remembered locally per profile and used only for automatic copies
  (`NoteClean-auto-ГГГГ-ММ-ДД.nce`); manual export, import and `.ncdata` stay
  in `data/exports`. Android has no folder picker and keeps
  `Download/NoteClean`. The browser preview keeps `data/exports`.

## New in 2.13.2

- **Word menu on right-click (Windows).** Right-clicking a word in a note now
  opens a short word menu instead of the formatting menu: for a misspelled
  word up to five spelling suggestions and «Добавить в словарь» ("Add to
  dictionary"), for a correctly spelled word Cut / Copy / Paste / Select all.
  Added words are stored in `spell-user.txt` inside the portable `data`
  folder, so the red underline goes away at once, stays gone after a restart
  and moves together with your data. Selecting several words and
  right-clicking still opens the formatting menu. Android and the browser
  keep the previous behaviour.

## New in 2.13.1

- **Drop files into any section.** Drag images from Explorer (or another
  window) onto an open note to insert them where you drop them as inline photo
  chips, or onto Notes, Tables, Web, Chains, Settings or Sync to create a new
  note with the photo. Drop TXT / MD / DOCX on Notes to import notes,
  spreadsheets on Tables to import them (a range dragged from Excel is pasted
  into the grid), and `vault.nce` / `.ncdata` on Settings. Each section shows
  a drop hint, unsupported files get a clear toast, and a dropped file never
  opens in the window; a photo chip can no longer be dragged out by accident.
- **Encrypted `.ncdata` exports.** Exporting data asks for a password and
  writes an AES-256-GCM encrypted file (same KDF as the vault: Argon2id with
  PBKDF2-SHA512 fallback). Importing it asks for the password; a wrong
  password asks again without touching the vault, and Cancel stops the
  import. Old unencrypted `.ncdata` files still import without a password.

## New in 2.13.0

- **Folders you manage yourself.** Create, rename and delete note folders
  from the folder column on desktop or the "Папки" chip on the phone; move
  notes with "Move to folder" in the editor toolbar. Deleting a folder keeps
  its notes. "Все заметки" stays a filter, not a folder.
- **Drag notes into folders.** Press and hold a note card (touch, about
  0.4 s) or drag it with the mouse and drop it onto a folder in the folder
  column — or onto a folder chip on narrow windows and the phone. The note
  moves into that folder; reordering cards works as before.
- **Password-protected Word documents can be imported.** Choose a `.docx`
  saved with "Encrypt with Password" in Notes → «Импорт заметок», type the
  file's password in the dialog and the text is decrypted in memory (Agile
  4.4 and Standard 2.2–4.2) and imported as a note. A wrong password asks
  again; Cancel skips the file and imports nothing. Word files with
  unsupported encryption show a hint; old binary `.doc` files are not
  imported.
- **The «Папки» row stays put.** The note count is pinned to the right edge,
  and the rename/delete buttons appear over it on hover, focus or selection
  without shifting the row; the folder icon and buttons brighten together
  with the title.
- **Markdown ordered lists** in preview keep the starting number, accept
  `)` delimiters, keep loose lists together and split correctly on a change
  of list type or a paragraph.

## New in 2.12.0: Excel tables, both ways

- **Import and export `.xlsx`.** Tables → «Import from Excel» reads a workbook;
  the export button above a table writes one with live formulas, number
  formats, colours, borders, merged cells and sizes. You can set a password;
  without one, anyone who has the file can open it.
- **Formulas like in Excel.** About 190 functions, in English or Russian
  (`SUMIFS` / `СУММЕСЛИМН`), and links between sheets such as `'Rates'!B2`.
- **Copy a range in Excel and paste it into a table.** Undo reverts it.
- **What doesn't carry over:** charts, pivot tables, conditional formatting,
  data validation, comments, pictures and macros. A formula NoteClean can't
  calculate becomes its last value, and you are told how many there were.
  Formulas in old `.xls` files are imported as values.

## New in 2.11.0

- **No volume limits on your data.** Note, chain, graph and table text,
  names and tags are no longer cut off; tables can grow past 500 rows × 26
  columns (including formulas, Excel import, `.ncdata` and sync); photos in
  notes keep their original size and format; `.ncdata`, remote records and
  DOCX text no longer have fixed size caps. Large records are split into
  parts during Bluetooth sync between updated devices.
- **Structural limits only.** The handshake and profile header still fit
  into one 1.2.x message, old devices keep the per-message frame limit,
  DOCX export is ZIP32 (<4 GB), and passwords stay at least 8 characters.
  Details are in `SECURITY.md`.
- The note metadata line no longer shows the internal record version number.

## New in 2.10.0

- **Bluetooth sync with Android no longer gets stuck on an old Windows
  cache.** If the phone's GATT services changed since the devices were
  paired, Windows 10/11 could keep the old table and fail with `0x80070016`
  «Устройство не опознает команду» or `0x8000FFFF`. On connect the Android app
  now makes the Bluetooth stack send a standard Service Changed indication, so
  Windows drops the stale cache and opens the current services. Pairing and
  two-way sync were verified live with the official Windows 2.9.1 build and
  the updated Android build, including repeat syncs with a trusted device.

## New in 2.9.1

- **Bluetooth sync with Android on Windows 11/10** — the connection now opens a
  `GattSession` with `MaintainConnection` before discovering services (like
  WinRT BLE clients do), so Windows 11 no longer answers the first service
  request with `0x8000FFFF` «Catastrophic failure»; services and
  characteristics are enumerated without the UUID filter (which could be
  rejected with `0x80070016`), and a failed attempt closes the device/session
  and retries with a fresh one. If the stack still fails, the sync screen
  shows a plain hint to restart Bluetooth/sync instead of the raw Windows
  error.

## New in 2.8.0

- **Password-protected Excel files can be imported.** Choose a locked `.xlsx`
  (Excel 2007 and newer) or `.xls` (Office 97–2003) in Tables → «Import from
  Excel», type the file's password in the dialog and the sheets are decrypted
  and imported. A wrong password asks again; Cancel imports nothing.
- **Table zoom like Excel** — zoom out to 1% and in to 400% with the `− % +`
  buttons, `Ctrl`+wheel, trackpad/two-finger pinch or `Ctrl`+`−`/`+`/`0`;
  click the percentage to reset. Works with scrolling and frozen headers.
- **Excel tables keep their original look** — column widths and row heights
  from `.xlsx`/`.xls` are applied as in the source document, and cell fills,
  highlighted text (colour, bold, italic, underline, size, alignment) are
  preserved, including empty coloured cells. Text on coloured cells stays
  readable in the dark theme, and the focus highlight is shown over the fill.
  `.nce`/`.ncdata` keep the formatting, and old tables open unchanged.
- **Tables on Android are smoother** — large 500-row sheets no longer rebuild
  the grid on every save or freeze on each typed character, and pinch zoom is
  throttled to one update per frame.
- **Clearer hint when an Excel file is picked in `.ncdata` import** — it now
  points to the Tables section instead of complaining about UTF-8.
- **Photos in notes are shown as compact inline chips in the editor** — a
  thumbnail, the file name and × to remove (click to view), occupying a short
  `![](nc-att:ID)` token instead of the raw Markdown; old long tokens are
  shortened on open. Readable exports embed photos in DOCX (real pictures,
  also in password-protected DOCX), Markdown (`data:`-URI images) and HTML;
  TXT keeps the text placeholder `[фото: имя]`.
- **Windows: hide the window from screenshots and screen recording** (off by
  default). Settings → «Hide the window from screenshots and screen
  recording»; when on, Win+Shift+S, PrintScreen and screen sharing show the
  desktop behind the window instead of your notes. Requires Windows 10
  version 2004 or newer.

## New in 2.7.0

- **The profile trash button only hides the profile from the list.** Nothing
  is deleted and no password is asked: the app forgets the profile, keeps its
  files on disk, and an «Undo» toast brings it back. Settings → Profiles has
  «Remove profile from list…» with the same result.
- **Pick records for TXT / Markdown / HTML / DOCX exports.** The readable
  export buttons now open the same picker as `.ncdata`: notes (archive
  included), tables with calculated formulas, chains with links and webs with
  nodes and links. Tick whole sections or single records.

## New in 2.6.0

- **Rename and delete profiles from the profile list.** The profile picker on
  the lock screen has pencil and trash buttons on every row; Settings →
  Profiles also has a rename button. Deleting a profile still asks for its
  password (or key file) and removes only that profile's data (in 2.7.0 the
  trash button only hides the profile; files stay on disk).
- **Android trusted devices:** the “Forget” button now fits and never clips.
- **Sidebar status line removed** — the lock button stays at the bottom.
- **Design switch fixed:** the active menu highlight always follows the
  selected item; profile-menu icons are centered and aligned.
- **Android floating “+” fixed:** it no longer stays on the lock or
  new-profile screen after locking from the notes list.

## New in 2.5.0

- **Selective `.ncdata` export.** Settings → Export data opens a picker with
  every note (archive included), table, chain and web. Tick whole sections or
  individual records, see how many are selected, and export only those. A
  chosen web brings its nodes and the links whose both ends are selected.
- **Character count in notes.** The note metadata line shows how many
  characters are in the text and updates while you type.

## Restored from our 1.3.1 in 2.3.0

- **Interface design** (Settings → Appearance → Interface design): the
  original 2.x **Ink** look (default), **Material 3 · Pixel** (baseline dark
  Material 3 palette: lavender `#D0BCFF` accent on `#141218`–`#36343B`
  surfaces, 12–28 px radii, pill buttons) and **Office · classic** — the full
  1.3 look: Outlook-like sidebar, `#2B2B2B` panels, boxed fields, the
  text-glyph formatting toolbar and its own phone layout (in 2.4.0). The
  choice is local to the device and not synced.
- **Chains** — several independent chains of steps with statuses, comments
  and links to notes/nodes.
- **`.ncdata` export/import** of selected sections (notes, tables, chains,
  webs) as plain JSON, without a file-size limit.
- **Haptic feedback** on Android (Settings → Haptic feedback).
- **Custom spell-check dictionary** (Russian/English youth and internet words).

## More

- [What changed in 2.8](CHANGELOG.md)
- [How your data is protected](SECURITY.md)
- [Building from source](AGENTS.md)
- [Contributing](CONTRIBUTING.md)
