# NoteClean for Windows (Rust host)

One portable exe: a tao window with a wry (WebView2) view. The web UI from
`../web` is embedded at build time. Build instructions are in the
[AGENTS.md](../AGENTS.md#windows-exe).

| File | Role |
|---|---|
| `src/main.rs` | Window, asset protocol, IPC dispatch, single-instance mutex, link handling |
| `src/files.rs` | Portable data folder (`data/profiles`, `data/exports`, `data/tmp`), atomic writes, file-name checks |
| `src/sys.rs` | DPI awareness, window icon, clipboard, opening links in the system browser, monotonic clock |
| `src/bt.rs` | BLE central over WinRT: scan, GATT connect to the Android peripheral, framed writes and notifications |
| `src/msvc_shim.rs` | MSVC CRT symbols that the static `WebView2LoaderStatic` expects under MinGW |
| `host/host.js` | Init script that exposes `window.ncWin` (files, export, clipboard, Bluetooth, `openExternal`) over IPC |
| `host/picker.css` | Styles for the Bluetooth device picker overlay |
| `vendor/webview2-com-sys/` | `webview2-com-sys` 0.39.1, patched to link `WebView2LoaderStatic` statically on the GNU target |
| `native/libWebView2LoaderStatic.a` | That loader library, with the `.drectve` section removed so GNU ld accepts it |
| `assets/` | Icon, version resource, manifest |
| `build.rs` | Generates `assets_gen.rs` from `../web` and compiles the resources |

IPC messages are JSON `{id, cmd, a}`, and replies go back through
`window.NC_HOST._reply`. Commands: `read`, `write`, `list`, `delete`,
`saveExport`, `clipRead`, `clipWrite`, `monoNow`, `openExternal`, `inAppOpen`,
`inAppBack`, `inAppClose`, `btInfo`, `btStart`, `btSelect`, `btCancel`,
`btSend`, `btClose`, `ready`.

The built-in link viewer (2.3.0, ported from our 1.3.1) creates a separate
child WebView2 with its own profile in `data/browser`; it has no IPC bridge,
allows only http/https and reports navigation/close events into the page as
`NC.inapp._event(...)`. Downloads, new windows and permission requests are
denied there.
