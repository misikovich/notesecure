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
  and no ads. The app itself doesn't use the network. The one exception is
  the built-in link viewer: when you tap an http/https link in a note and
  confirm, the page opens in an isolated viewer without access to your data
  (it is the only reason the Android app asks for the `INTERNET` permission).
- **Two devices, no cloud.** Sync a laptop and a phone directly over
  Bluetooth. The first time, you check that both screens show the same code.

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
your browser if Android asks. 2.3.0 installs in place over 1.3.1 and 2.2.0
(same signing key; `versionCode` 23).

> **Coming from 2.0.0 or 2.1.0 on Android?** Those two builds were signed with
> a debug key, so 2.3.0 can't install over them. Export a `vault.nce` backup
> first, uninstall the old app, install 2.3.0 and use "Restore from backup".
> Uninstalling deletes the app's local data.
>
> **Coming from 1.0–1.3.1?** The signing key is the original one again, so
> 2.3.0 installs over 1.3.1 as a regular update. (If a very old 1.x build
> refuses, export `vault.nce` in Settings → Backup and restore it after a
> clean install.)

## Restored from our 1.3.1 in 2.3.0

- **Interface design** (Settings → Appearance → Interface design): the
  original 2.x **Ink** look (default), **Material 3 · Pixel** (baseline dark
  Material 3 palette: lavender `#D0BCFF` accent on `#141218`–`#36343B`
  surfaces, 12–28 px radii, pill buttons) and our pre-1.3.0 **Office ·
  classic** (`#1F1F1F`, `#0F6CBD` / `#60CDFF`, 4 px radii, Segoe UI). The
  choice is local to the device and not synced.
- **Chains** — several independent chains of steps with statuses, comments
  and links to notes/nodes.
- **`.ncdata` export/import** of selected sections (notes, tables, chains,
  webs) as plain JSON.
- **Haptic feedback** on Android (Settings → Haptic feedback).
- **Custom spell-check dictionary** (Russian/English youth and internet words).
- **Built-in link viewer** for http/https links in notes (isolated viewer;
  the Android app asks for `INTERNET` again for it only).

## More

- [What changed in 2.3](CHANGELOG.md)
- [How your data is protected](SECURITY.md)
- [Building from source](AGENTS.md)
- [Contributing](CONTRIBUTING.md)
