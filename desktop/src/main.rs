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
//   External links open in the built-in viewer (a separate child WebView2 with
//   its own data/browser profile and no IPC bridge; ported from our 1.3.1) —
//   see UEvent::InApp*; other schemes go to the system handler.
// - NOTECLEAN_DEV=1 enables DevTools. There is no telemetry and no network IO.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bt;
mod files;
mod msvc_shim;
mod sys;

use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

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
    /* built-in link viewer (2.3): open(url, id) / back(id) / close(id) / nav(url) */
    InAppOpen(String, u64),
    InAppBack(u64),
    InAppClose(u64),
    InAppNav(String),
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

fn is_http_url(u: &str) -> bool {
    let l = u.trim().to_ascii_lowercase();
    l.starts_with("http://") || l.starts_with("https://")
}

/* ---------- built-in link viewer (child WebView2; ported from our 1.3.1) ----------
 * The page opens in a SEPARATE child WebView2 with its own data folder
 * (data/browser): no IPC bridge, no access to nc:// assets or the app's
 * localStorage. Only http/https are allowed; new windows, downloads and
 * permissions (camera/mic/geolocation) are denied. The address bar with
 * Back/Close buttons stays in the main UI (#inapp, 52 CSS px tall). */

const INAPP_BAR_LOGICAL: f64 = 52.0;

fn inapp_bounds(window: &tao::window::Window) -> wry::Rect {
    let size = window.inner_size();
    let scale = window.scale_factor();
    let bar = (INAPP_BAR_LOGICAL * scale).round().max(0.0) as i32;
    let w = size.width.max(1);
    let h = size.height.saturating_sub(bar.max(0) as u32).max(1);
    wry::Rect {
        position: wry::dpi::Position::Physical(wry::dpi::PhysicalPosition::new(0i32, bar)),
        size: wry::dpi::Size::Physical(wry::dpi::PhysicalSize::new(w, h)),
    }
}

fn inapp_js(webview: &WebView, ev: &Value) {
    let s = serde_json::to_string(ev).unwrap_or_else(|_| "null".into());
    eval(webview, format!("window.NC&&NC.inapp&&NC.inapp._event({s});"));
}

/* ---------- IPC from host/host.js ---------- */

fn write_export(root: &Path, name: &str, bytes: &[u8]) -> Result<String, String> {
    let dir = root.join("exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create exports folder: {e}"))?;
    let safe = sys::sanitize_export_name(name);
    std::fs::write(dir.join(&safe), bytes).map_err(|e| format!("cannot write export: {e}"))?;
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
        // Exports go straight to data/exports, bypassing WebView2's download prompt.
        "saveExport" => {
            let (root, name, b64) = (root.to_path_buf(), s("name"), s("d"));
            spawn_reply(proxy, id, move || {
                let bytes = B64.decode(b64).map_err(|_| "invalid file data".to_string())?;
                write_export(&root, &name, &bytes).map(|n| json!(n))
            });
        }
        "clipRead" => ok(json!(sys::clip_read())),
        "clipWrite" => ok(json!(sys::clip_write(&s("text")))),
        "monoNow" => ok(json!(sys::mono_ms())),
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
            let _ = bt_tx.send(bt::BtIn::Start { all });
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
        /* built-in link viewer: commands go to the main thread */
        "inAppOpen" => {
            let _ = proxy.send_event(UEvent::InAppOpen(s("url"), id));
        }
        "inAppBack" => {
            let _ = proxy.send_event(UEvent::InAppBack(id));
        }
        "inAppClose" => {
            let _ = proxy.send_event(UEvent::InAppClose(id));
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
    let nav_proxy = proxy.clone();
    let nw_proxy = proxy.clone();

    let webview = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_url(START_URL)
        .with_initialization_script(HOST_JS)
        .with_background_color(BG)
        .with_clipboard(true)
        .with_devtools(dev)
        .with_additional_browser_args(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection",
        )
        .with_ipc_handler(move |req: Request<String>| {
            // Only our own page may talk to the host.
            let uri = req.uri().to_string();
            if uri.starts_with(ORIGIN_HTTP) || uri.starts_with(ORIGIN_NC) {
                let _ = ipc_proxy.send_event(UEvent::Ipc(req.body().clone()));
            }
        })
        .with_navigation_handler(move |url: String| {
            if url.starts_with(ORIGIN_HTTP) || url.starts_with(ORIGIN_NC) || url == "about:blank" {
                return true;
            }
            /* http/https -> built-in viewer (child WebView, id=0: no reply);
             * other schemes (mailto: etc.) -> system handler; the main WebView
             * itself never goes online. */
            if is_http_url(&url) {
                let _ = nav_proxy.send_event(UEvent::InAppOpen(url, 0));
            } else {
                sys::open_external(&url);
            }
            false
        })
        .with_new_window_req_handler(move |url: String, _features| {
            if is_http_url(&url) {
                let _ = nw_proxy.send_event(UEvent::InAppOpen(url, 0));
            } else {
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
    /* child WebView2 for links (2.3) and its WebContext (must outlive the child) */
    let mut inapp: Option<WebView> = None;
    let mut inapp_ctx: Option<WebContext> = None;

    event_loop.run(move |event, _target, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested | WindowEvent::Destroyed,
                ..
            } => *control_flow = ControlFlow::Exit,
            Event::WindowEvent {
                event: WindowEvent::Resized(_),
                ..
            } => {
                /* the child viewer fills the area below the 52 px bar */
                if let Some(child) = inapp.as_ref() {
                    let _ = child.set_bounds(inapp_bounds(&window));
                }
            }
            Event::UserEvent(UEvent::Ipc(body)) => handle_ipc(&body, &root, &bt_tx, &proxy, &webview),
            Event::UserEvent(UEvent::Reply(id, payload)) => reply_js(&webview, id, &payload),
            Event::UserEvent(UEvent::Bt(ev)) => bt_js(&webview, &ev),
            Event::UserEvent(UEvent::InAppOpen(url, id)) => {
                let payload: Value;
                if !is_http_url(&url) {
                    payload = json!({ "ok": false, "e": "only http/https links are allowed" });
                } else if let Some(child) = inapp.as_ref() {
                    /* viewer already exists: navigate to the new link */
                    let _ = child.set_bounds(inapp_bounds(&window));
                    let _ = child.set_visible(true);
                    match child.load_url(&url) {
                        Ok(_) => {
                            let _ = child.focus();
                            payload = json!({ "ok": true, "r": true });
                        }
                        Err(e) => {
                            payload = json!({ "ok": false, "e": format!("could not open link: {e}") });
                        }
                    }
                } else {
                    if inapp_ctx.is_none() {
                        let dir = root.join("browser");
                        let _ = std::fs::create_dir_all(&dir);
                        inapp_ctx = Some(WebContext::new(Some(dir)));
                    }
                    let nav_proxy = proxy.clone();
                    let bounds = inapp_bounds(&window);
                    let built = {
                        let ctx = inapp_ctx.as_mut().expect("browser context");
                        WebViewBuilder::new_with_web_context(ctx)
                            .with_url(&url)
                            .with_background_color(BG)
                            .with_bounds(bounds)
                            .with_navigation_handler(move |u: String| {
                                if is_http_url(&u) {
                                    let _ = nav_proxy.send_event(UEvent::InAppNav(u));
                                    true
                                } else {
                                    false
                                }
                            })
                            .with_new_window_req_handler(|_url: String, _features| {
                                wry::NewWindowResponse::Deny
                            })
                            .with_download_started_handler(|_url: String, _path: &mut PathBuf| -> bool {
                                false
                            })
                            .with_permission_handler(|_kind| wry::PermissionResponse::Deny)
                            .build_as_child(&window)
                    };
                    match built {
                        Ok(child) => {
                            let _ = child.focus();
                            inapp = Some(child);
                            payload = json!({ "ok": true, "r": true });
                        }
                        Err(e) => {
                            payload = json!({ "ok": false, "e": format!("could not create viewer: {e}") });
                        }
                    }
                }
                reply_js(&webview, id, &payload);
            }
            Event::UserEvent(UEvent::InAppNav(url)) => {
                let can_back = inapp
                    .as_ref()
                    .and_then(|c| c.can_go_back().ok())
                    .unwrap_or(false);
                inapp_js(&webview, &json!({ "t": "url", "url": url, "canBack": can_back }));
            }
            Event::UserEvent(UEvent::InAppBack(id)) => {
                let can_back = inapp
                    .as_ref()
                    .and_then(|c| c.can_go_back().ok())
                    .unwrap_or(false);
                if can_back {
                    if let Some(child) = inapp.as_ref() {
                        let _ = child.go_back();
                    }
                } else {
                    /* no history left: close the viewer */
                    if let Some(child) = inapp.take() {
                        let _ = child.set_visible(false);
                        drop(child);
                    }
                    inapp_js(&webview, &json!({ "t": "closed" }));
                }
                reply_js(&webview, id, &json!({ "ok": true, "r": true }));
            }
            Event::UserEvent(UEvent::InAppClose(id)) => {
                if let Some(child) = inapp.take() {
                    let _ = child.set_visible(false);
                    drop(child);
                }
                let _ = webview.focus();
                reply_js(&webview, id, &json!({ "ok": true, "r": true }));
            }
            Event::UserEvent(UEvent::Reveal) if !revealed => {
                revealed = true;
                window.set_visible(true);
                window.set_focus();
                if dev {
                    webview.open_devtools();
                }
            }
            _ => {}
        }
    });
}
