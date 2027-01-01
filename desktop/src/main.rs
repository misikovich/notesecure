// NoteClean desktop host: one portable exe.
//
// tao owns the window, wry/WebView2 renders the UI from web/ (embedded at
// build time by build.rs), and a small JSON IPC (host/host.js) gives the page
// file IO, clipboard, exports and the Bluetooth LE central in src/bt.rs.
//
// - Data lives next to the exe in data/ (or $PORTABLE_EXECUTABLE_DIR/data);
//   TEMP is redirected to data/tmp so nothing is written to the system drive.
// - One instance per data folder (named mutex).
// - The UI is served from nc://localhost (WebView2 maps it to
//   http://nc.localhost); the main WebView never navigates anywhere else.
//   External links go to the system browser.
// - NOTECLEAN_DEV=1 enables DevTools; adding NOTECLEAN_CDP_PORT=<port> opens a
//   local CDP endpoint for automated smoke checks of the exe. No telemetry and
//   no network IO.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bt;
mod files;
mod msvc_shim;
mod spell;
mod sys;

use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use serde_json::{json, Value};
use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::platform::windows::WindowExtWindows;
use tao::window::WindowBuilder;
use wry::http::{header, Request, Response};
use wry::{WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows};

use windows::core::HSTRING;
use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
use windows::Win32::System::Threading::CreateMutexW;

include!(concat!(env!("OUT_DIR"), "/assets_gen.rs"));

const HOST_JS: &str = include_str!("../host/host.js");
const HOST_CSS: &[u8] = include_bytes!("../host/picker.css");
const APP_ICO: &[u8] = include_bytes!("../assets/app.ico");

const ORIGIN_HTTP: &str = "http://nc.localhost/";
const ORIGIN_NC: &str = "nc://localhost/";
const START_URL: &str = "nc://localhost/ui/index.html";
/// Window and WebView background before the page paints (matches --bg in app.css).
const BG: (u8, u8, u8, u8) = (0x14, 0x14, 0x15, 0xFF);

enum UEvent {
    Ipc(String),
    Reply(u64, Value),
    Bt(Value),
    Reveal,
}

fn env_on(name: &str) -> bool {
    std::env::var(name)
        .map(|v| {
            let v = v.trim();
            !v.is_empty() && v != "0" && !v.eq_ignore_ascii_case("false")
        })
        .unwrap_or(false)
}

/* ---------- embedded assets ---------- */

fn mime_for(rel: &str) -> &'static str {
    match rel.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "wasm" => "application/wasm",
        "woff2" => "font/woff2",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn respond(status: u16, mime: &str, body: Cow<'static, [u8]>) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(body)
        .unwrap()
}

fn serve_asset(_id: wry::WebViewId, req: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let path = req.uri().path();
    let rel = match path.trim_start_matches('/') {
        "" => "ui/index.html",
        r => r,
    };
    let body: Option<(&str, &'static [u8])> = match rel {
        "host/picker.css" => Some(("text/css; charset=utf-8", HOST_CSS)),
        _ => FILES
            .iter()
            .find(|(u, _)| *u == rel)
            .map(|(_, bytes)| (mime_for(rel), *bytes)),
    };
    match body {
        Some((mime, bytes)) => respond(200, mime, Cow::Borrowed(bytes)),
        None => respond(404, "text/plain", Cow::Borrowed(&b"Not Found"[..])),
    }
}

/* ---------- replies into the page ---------- */

fn eval(webview: &WebView, js: String) {
    // U+2028/U+2029 are valid JSON but not valid in older JS string literals.
    let js = js.replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029");
    let _ = webview.evaluate_script(&js);
}

fn reply_js(webview: &WebView, id: u64, payload: &Value) {
    let arg = serde_json::to_string(&payload.to_string()).unwrap_or_else(|_| "\"{}\"".into());
    eval(webview, format!("window.NC_HOST&&window.NC_HOST._reply({id},{arg});"));
}

fn bt_js(webview: &WebView, ev: &Value) {
    eval(webview, format!("window.NC_HOST&&window.NC_HOST._btEvent({ev});"));
}

fn is_external(u: &str) -> bool {
    let l = u.trim().to_ascii_lowercase();
    l.starts_with("http://") || l.starts_with("https://") || l.starts_with("mailto:")
}

/* ---------- IPC from host/host.js ---------- */

static EXPORT_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

/// Абсолютный путь для показа пользователю (без \\?\ префикса).
fn abs_display(p: &Path) -> String {
    let abs = if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|c| c.join(p))
            .unwrap_or_else(|_| p.to_path_buf())
    };
    abs.to_string_lossy().to_string()
}

/// Запись экспорта: по умолчанию в <data>/exports, либо в выбранную
/// пользователем абсолютную папку (автобэкап). Имя файла санитизируется,
/// запись атомарная: tmp + rename поверх существующего файла.
fn write_export(root: &Path, dir: Option<&str>, name: &str, bytes: &[u8]) -> Result<String, String> {
    let dir = match dir.map(str::trim).filter(|d| !d.is_empty()) {
        Some(d) => {
            let p = PathBuf::from(d);
            if !p.is_absolute() {
                return Err("backup folder must be an absolute path".to_string());
            }
            p
        }
        None => {
            let d = root.join("exports");
            std::fs::create_dir_all(&d).map_err(|e| format!("cannot create exports folder: {e}"))?;
            d
        }
    };
    /* выбранная пользователем папка должна существовать (диалог отдаёт только
     * существующие папки); не создаём произвольные пути по IPC */
    if !dir.is_dir() {
        return Err("exports path is not a folder".to_string());
    }
    let safe = sys::sanitize_export_name(name);
    let target = dir.join(&safe);
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = EXPORT_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = dir.join(format!("{}.tmp-{}-{}-{}", safe, std::process::id(), seq, nonce));
    if let Err(e) = std::fs::write(&tmp, bytes) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("cannot write export: {e}"));
    }
    if let Err(e) = std::fs::rename(&tmp, &target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("cannot write export: {e}"));
    }
    Ok(safe)
}

/// File IO and exports run off the UI thread; the result comes back as a Reply.
fn spawn_reply<F>(proxy: &EventLoopProxy<UEvent>, id: u64, job: F)
where
    F: FnOnce() -> Result<Value, String> + Send + 'static,
{
    let proxy = proxy.clone();
    thread::spawn(move || {
        let payload = match job() {
            Ok(r) => json!({ "ok": true, "r": r }),
            Err(e) => json!({ "ok": false, "e": e }),
        };
        let _ = proxy.send_event(UEvent::Reply(id, payload));
    });
}

fn handle_ipc(
    body: &str,
    root: &Path,
    bt_tx: &std::sync::mpsc::Sender<bt::BtIn>,
    proxy: &EventLoopProxy<UEvent>,
    webview: &WebView,
    hwnd: isize,
) {
    let Ok(v) = serde_json::from_str::<Value>(body) else { return };
    let Some(id) = v.get("id").and_then(Value::as_u64) else { return };
    let cmd = v.get("cmd").and_then(Value::as_str).unwrap_or("");
    let a = v.get("a").cloned().unwrap_or(Value::Null);
    let s = |k: &str| a.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let ok = |r: Value| reply_js(webview, id, &json!({ "ok": true, "r": r }));

    match cmd {
        "read" => {
            let (root, name) = (root.to_path_buf(), s("name"));
            spawn_reply(proxy, id, move || {
                files::op_read(&root, &name).map(|o| o.map_or(Value::Null, |b| json!(B64.encode(b))))
            });
        }
        "write" => {
            let (root, name, b64) = (root.to_path_buf(), s("name"), s("b64"));
            spawn_reply(proxy, id, move || {
                let bytes = B64.decode(b64).map_err(|_| "invalid file data".to_string())?;
                files::op_write(&root, &name, &bytes).map(|_| json!(true))
            });
        }
        "list" => {
            let root = root.to_path_buf();
            spawn_reply(proxy, id, move || files::op_list(&root).map(|v| json!(v)));
        }
        "delete" => {
            let (root, name) = (root.to_path_buf(), s("name"));
            spawn_reply(proxy, id, move || files::op_delete(&root, &name).map(|b| json!(b)));
        }
        // Exports go straight to data/exports (or a user-picked auto backup
        // folder in abs a["dir"]), bypassing WebView2's download prompt.
        "saveExport" => {
            let (root, name, b64, dir) = (
                root.to_path_buf(),
                s("name"),
                s("d"),
                a.get("dir").and_then(Value::as_str).unwrap_or("").to_string(),
            );
            spawn_reply(proxy, id, move || {
                let bytes = B64.decode(b64).map_err(|_| "invalid file data".to_string())?;
                let custom = if dir.trim().is_empty() { None } else { Some(dir.as_str()) };
                write_export(&root, custom, &name, &bytes).map(|n| json!(n))
            });
        }
        /* реальные пути для блока «Резервная копия» (корень данных и exports) */
        "fileRoots" => {
            ok(json!({
                "data": abs_display(root),
                "exports": abs_display(&root.join("exports")),
            }));
        }
        /* выбор папки автобэкапа: модальный системный диалог в UI-потоке */
        "pickFolder" => {
            let title = s("title");
            let current = s("current");
            match sys::pick_folder(hwnd, &title, &current) {
                Ok(path) => ok(path.map_or(Value::Null, |p| json!(p))),
                Err(e) => reply_js(webview, id, &json!({ "ok": false, "e": e })),
            }
        }
        /* скриншоты и запись экрана: allow=false → WDA_EXCLUDEFROMCAPTURE
         * (окно исчезает из штатного захвата; Windows 10 2004+). */
        "setCapture" => {
            let allow = a.get("allow").and_then(Value::as_bool).unwrap_or(true);
            ok(json!(sys::set_capture_protection(hwnd, !allow)));
        }
        "clipRead" => ok(json!(sys::clip_read())),
        "clipWrite" => ok(json!(sys::clip_write(&s("text")))),
        "monoNow" => ok(json!(sys::mono_ms())),
        /* орфография: системный проверщик Windows (ISpellChecker, только
         * чтение) + портативный словарь data/spell-user.txt. В фоновом
         * потоке: первый вызов подгружает словарь языка. */
        "spellCheck" => {
            let (root, word) = (root.to_path_buf(), s("word"));
            spawn_reply(proxy, id, move || Ok(spell::check(&word, &root)));
        }
        "spellCheckMany" => {
            let root = root.to_path_buf();
            let words: Vec<String> = a
                .get("words")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .map(|w| w.as_str().unwrap_or("").to_string())
                        .collect()
                })
                .unwrap_or_default();
            spawn_reply(proxy, id, move || spell::check_many(&words, &root));
        }
        "spellAdd" => {
            let (root, word) = (root.to_path_buf(), s("word"));
            spawn_reply(proxy, id, move || spell::add(&word, &root));
        }
        "openExternal" => {
            let url = s("url");
            if is_external(&url) {
                sys::open_external(url.trim());
            }
            ok(json!(true));
        }
        "btInfo" => spawn_reply(proxy, id, || Ok(json!({ "available": bt::adapter_available() }))),
        "btStart" => {
            let all = a.get("all").and_then(Value::as_bool).unwrap_or(false);
            let attempt = a.get("attempt").and_then(Value::as_u64).unwrap_or(0);
            let _ = bt_tx.send(bt::BtIn::Start { all, attempt });
            ok(json!(true));
        }
        "btSelect" => {
            let _ = bt_tx.send(bt::BtIn::Select { id: s("id") });
            ok(json!(true));
        }
        "btCancel" => {
            let _ = bt_tx.send(bt::BtIn::Cancel);
            ok(json!(true));
        }
        "btSend" => match B64.decode(s("d")) {
            Ok(data) => {
                let sid = a.get("id").and_then(Value::as_u64).unwrap_or(0);
                let _ = bt_tx.send(bt::BtIn::Send { id: sid, data });
                ok(json!(true));
            }
            Err(_) => reply_js(webview, id, &json!({ "ok": false, "e": "invalid BLE packet" })),
        },
        "btClose" => {
            let _ = bt_tx.send(bt::BtIn::Close);
            ok(json!(true));
        }
        "ready" => {
            ok(json!(true));
            let _ = proxy.send_event(UEvent::Reveal);
        }
        _ => reply_js(webview, id, &json!({ "ok": false, "e": "unknown command" })),
    }
}

/* ---------- single instance ---------- */

fn fnv1a(s: &str) -> u64 {
    s.bytes().fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ b as u64).wrapping_mul(0x0100_0000_01b3))
}

fn main() {
    sys::enable_dpi_awareness();
    let dev = env_on("NOTECLEAN_DEV");
    // Dev-only CDP endpoint for automated smoke checks of the exe:
    // NOTECLEAN_DEV=1 NOTECLEAN_CDP_PORT=9333. Ignored in normal runs.
    let cdp_port: Option<String> = if dev {
        std::env::var("NOTECLEAN_CDP_PORT").ok().and_then(|p| {
            let p = p.trim().to_string();
            let ok = !p.is_empty()
                && p.len() <= 5
                && p.chars().all(|c| c.is_ascii_digit())
                && p.parse::<u16>().map(|n| n > 0).unwrap_or(false);
            ok.then_some(p)
        })
    } else {
        None
    };
    let browser_args = match &cdp_port {
        Some(p) => format!(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
             --remote-debugging-port={p} --remote-allow-origins=*"
        ),
        None => "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection".to_string(),
    };
    let open_devtools_on_reveal = dev && cdp_port.is_none();

    let root = files::data_root();
    let _ = std::fs::create_dir_all(&root);
    let _tmp_dir = files::setup_portable_temp(&root);
    let _files_dir = files::files_dir(&root); // migrates the old data/files layout

    let _mutex = {
        let key = root.to_string_lossy().to_lowercase();
        let name = HSTRING::from(format!("Local\\NoteClean-{:016x}", fnv1a(&key)));
        let handle = unsafe { CreateMutexW(None, true, &name) };
        if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
            std::process::exit(0);
        }
        handle.ok()
    };

    let event_loop = EventLoopBuilder::<UEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let window = WindowBuilder::new()
        .with_title("NoteClean")
        .with_inner_size(LogicalSize::new(1280.0, 860.0))
        .with_min_inner_size(LogicalSize::new(760.0, 520.0))
        .with_background_color(BG)
        .with_visible(false)
        .build(&event_loop)
        .expect("cannot create the NoteClean window");

    if let Some(m) = window.current_monitor().or_else(|| window.primary_monitor()) {
        let (mp, ms, ws) = (m.position(), m.size(), window.outer_size());
        window.set_outer_position(PhysicalPosition::new(
            mp.x + (ms.width as i32 - ws.width as i32).max(0) / 2,
            mp.y + (ms.height as i32 - ws.height as i32).max(0) / 2,
        ));
    }
    sys::set_window_icon(window.hwnd(), APP_ICO);

    // WebView2 profile (localStorage, Chromium cache) stays in data/profile.
    let profile_dir = root.join("profile");
    let _ = std::fs::create_dir_all(&profile_dir);
    let mut web_context = WebContext::new(Some(profile_dir));

    let emit_proxy = proxy.clone();
    let emit: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |v: Value| {
        let _ = emit_proxy.send_event(UEvent::Bt(v));
    });
    let bt_tx = bt::spawn(emit);

    let exports_dir = root.join("exports");
    let ipc_proxy = proxy.clone();

    let webview = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_url(START_URL)
        .with_initialization_script(HOST_JS)
        .with_background_color(BG)
        .with_clipboard(true)
        .with_devtools(dev)
        .with_additional_browser_args(browser_args)
        .with_ipc_handler(move |req: Request<String>| {
            // Only our own page may talk to the host.
            let uri = req.uri().to_string();
            if uri.starts_with(ORIGIN_HTTP) || uri.starts_with(ORIGIN_NC) {
                let _ = ipc_proxy.send_event(UEvent::Ipc(req.body().clone()));
            }
        })
        .with_navigation_handler(|url: String| {
            if url.starts_with(ORIGIN_HTTP) || url.starts_with(ORIGIN_NC) || url == "about:blank" {
                return true;
            }
            if is_external(&url) {
                sys::open_external(&url);
            }
            false
        })
        .with_new_window_req_handler(|url: String, _features| {
            if is_external(&url) {
                sys::open_external(&url);
            }
            wry::NewWindowResponse::Deny
        })
        .with_download_started_handler(move |_url: String, path: &mut PathBuf| -> bool {
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("export.bin");
            let safe = sys::sanitize_export_name(name);
            if std::fs::create_dir_all(&exports_dir).is_err() {
                return false;
            }
            *path = exports_dir.join(safe);
            true
        })
        .with_custom_protocol("nc".into(), serve_asset)
        .build(&window);
    let webview = match webview {
        Ok(w) => w,
        Err(e) => {
            sys::fatal(&format!(
                "NoteClean needs the Microsoft Edge WebView2 Runtime, and it could not be started.\n\n\
                 Install it from https://go.microsoft.com/fwlink/p/?LinkId=2124703 and run NoteClean again.\n\n\
                 Details: {e}"
            ));
            return;
        }
    };

    // Show the window once the page reports ready, with a fallback in case it never does.
    let fallback = proxy.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(3));
        let _ = fallback.send_event(UEvent::Reveal);
    });

    let _context = web_context; // must outlive the WebView
    let mut revealed = false;

    event_loop.run(move |event, _target, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested | WindowEvent::Destroyed,
                ..
            } => *control_flow = ControlFlow::Exit,
            Event::UserEvent(UEvent::Ipc(body)) => {
                handle_ipc(&body, &root, &bt_tx, &proxy, &webview, window.hwnd())
            }
            Event::UserEvent(UEvent::Reply(id, payload)) => reply_js(&webview, id, &payload),
            Event::UserEvent(UEvent::Bt(ev)) => bt_js(&webview, &ev),
            Event::UserEvent(UEvent::Reveal) if !revealed => {
                revealed = true;
                window.set_visible(true);
                window.set_focus();
                if open_devtools_on_reveal {
                    webview.open_devtools();
                }
            }
            _ => {}
        }
    });
}
