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
  and no ads. The app doesn't use the network at all.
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
your browser if Android asks. Starting with 2.2.0, NoteClean uses the original
Android signing key again. If you have a 1.x release signed with that key or
version 2.2.0 or later, install the newer APK over your existing app.

> **Upgrading from 2.0.0 or 2.1.0 on Android?** These two releases used a
> different signing key, so Android requires a one-time reinstall.
> **Uninstalling erases local data.** Back up every vault first.
>
> 1. In each profile, open Settings → Backup → Export vault.nce. Check that
>    each backup is saved in Downloads → NoteClean under a distinct name.
> 2. Uninstall the old app, then install the new one.
> 3. On the start screen, tap Restore from backup, pick the file in
>    Downloads → NoteClean and enter your old password. Repeat for each vault.

## More

- [What changed in 2.0](CHANGELOG.md)
- [How your data is protected](SECURITY.md)
- [Building from source](AGENTS.md)
- [Contributing](CONTRIBUTING.md)
