# NoteClean for Windows (Rust host)

One portable exe: a tao window with a wry (WebView2) view. The web UI from
`../web` is embedded at build time. Build instructions are in the
[AGENTS.md](../AGENTS.md#windows-exe).

| File | Role |
|---|---|
| `src/main.rs` | Window, asset protocol, IPC dispatch, single-instance mutex, link handling |
| `src/files.rs` | Portable data folder (`data/profiles`, `data/exports`, `data/tmp`), atomic writes, file-name checks |
| `src/sys.rs` | DPI awareness, window icon, clipboard, opening links in the system browser, system folder picker (`IFileOpenDialog`), monotonic clock |
| `src/bt.rs` | BLE central over WinRT: scan, GATT connect to the Android peripheral, framed writes and notifications |
| `src/spell.rs` | Word spell check via Windows `ISpellChecker` COM (`ru-RU` / `en-US`, read-only) and the portable user dictionary `data/spell-user.txt` |
| `src/msvc_shim.rs` | MSVC CRT symbols that the static `WebView2LoaderStatic` expects under MinGW |
| `host/host.js` | Init script that exposes `window.ncWin` (files, export, data roots, folder picker, clipboard, Bluetooth, spell check, `openExternal`) over IPC |
| `host/picker.css` | Styles for the Bluetooth device picker overlay |
| `vendor/webview2-com-sys/` | `webview2-com-sys` 0.39.1, patched to link `WebView2LoaderStatic` statically on the GNU target |
| `native/libWebView2LoaderStatic.a` | That loader library, with the `.drectve` section removed so GNU ld accepts it |
| `assets/` | Icon, version resource, manifest |
| `build.rs` | Generates `assets_gen.rs` from `../web` and compiles the resources |

IPC messages are JSON `{id, cmd, a}`, and replies go back through
`window.NC_HOST._reply`. Commands: `read`, `write`, `list`, `delete`,
`saveExport`, `fileRoots`, `pickFolder`, `clipRead`, `clipWrite`, `monoNow`,
`spellCheck`, `spellCheckMany`, `spellAdd`, `openExternal`, `btInfo`, `btStart`,
`btSelect`, `btCancel`, `btSend`, `btClose`, `ready`.

`fileRoots` returns the absolute `data` folder next to the exe and its
`exports` subfolder for the Settings → Backup block. `pickFolder({current,
title})` opens the native folder dialog (`IFileOpenDialog` with
`FOS_PICKFOLDERS`); it returns an absolute path or `null` when cancelled.
`saveExport({name, d, dir?})` decodes the base64 bytes and writes them
atomically (tmp + rename) into `data/exports`, or into the absolute `dir`
folder chosen by the user for automatic backups (`NoteClean-auto-*.nce`).
`dir` is accepted only as an absolute path to an existing folder; the file
name is sanitised as before.

`openExternal` hands `http:`, `https:` and `mailto:` links to the system
handler; the WebView itself never navigates away from `nc://localhost`.

`spellCheck({word})` returns `{available, misspelled, suggestions}`,
`spellCheckMany({words})` returns `{available, flags}` (up to 1000 words, one
batch), and `spellAdd({word})` returns `{ok: true}`. The system spell checker
is only read (`Check` / `Suggest`); `ISpellChecker::Add` is not called.
`spellAdd` appends the lowercase word to `data/spell-user.txt` inside the
portable `data/` folder, so nothing is written to the Windows user dictionary
(`%APPDATA%\Microsoft\Spelling`). The page ignores added words when drawing
the wavy underlines in a note: the note editor disables native WebView2
spell check and paints its own `.nb-miss` marks from the batched host reply.
Settings → Spell check tells the user that added words stay in `data/`.
