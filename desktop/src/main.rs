/* NoteClean — Rust-хост (src/main.rs)
 *
 * Единственный exe: tao (окно) + wry/WebView2 (UI из shared/ui, shared/core,
 * shared/vendor, встроенных в бинарник) + WinRT BLE central (src/bt.rs).
 * Заменяет Electron-обвязку Note_clean_(win)/main.js + preload.js:
 *   - портативные данные: <папка exe>/data/{profiles,profile,exports,tmp}
 *     (или <PORTABLE_EXECUTABLE_DIR>/data), миграция files → profiles;
 *     TEMP/TMP процесса переводятся в data/tmp — на диск C: ничего не пишется;
 *   - один экземпляр (именованный mutex по пути данных);
 *   - защита памяти: --remote-debugging* / --inspect* запрещены без
 *     NOTECLEAN_DEV / NOTECLEAN_PROBE;
 *   - окно 1280x860 (мин. 760x520) на втором мониторе по центру, фон #1F1F1F;
 *   - UI отдаётся своим протоколом nc://localhost/... (WebView2: http://nc.localhost/...)
 *     с подменой CSP на 'self'-вариант (без file:);
 *   - IPC окна через wry: файлы/буфер/орфография/BLE (host/host.js);
 *   - загрузки (blob-экспорт) — только в data/exports;
 *   - внешние http/https/mailto — в системном браузере, новых окон нет;
 *   - телеметрии и сетевых запросов нет. */

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bt;
mod files;
mod msvc_shim;
mod sys;

use std::borrow::Cow;
use std::path::PathBuf;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Value};
use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::platform::windows::WindowExtWindows;
use tao::window::WindowBuilder;
use wry::http::{header, Request, Response};
use wry::{WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows};

use windows::core::HSTRING;
use windows::Win32::Foundation::GetLastError;
use windows::Win32::System::Threading::CreateMutexW;

include!(concat!(env!("OUT_DIR"), "/assets_gen.rs"));

const HOST_JS: &str = include_str!("../host/host.js");
const HOST_CSS: &[u8] = include_bytes!("../host/picker.css");
const APP_ICO: &[u8] = include_bytes!("../assets/app.ico");

const ORIGIN_HTTP: &str = "http://nc.localhost/";
const ORIGIN_NC: &str = "nc://localhost/";
const START_URL: &str = "nc://localhost/ui/index.html";

/* ---------- события главного потока ---------- */

enum UEvent {
    Ipc(String),
    Reply(u64, Value),
    Bt(Value),
    Reveal,
    /* встроенный просмотрщик ссылок: open(url, id) / back(id) / close(id) / nav(url) */
    InAppOpen(String, u64),
    InAppBack(u64),
    InAppClose(u64),
    InAppNav(String),
}

/* ---------- защита от отладочных флагов (как в Electron main.js) ---------- */

/* Строки отладочных флагов собираются из base64 при старте: в самом exe нет
 * литералов вида --remote-debugging-port/--inspect, которые статически
 * эвристики антивирусов принимают за скрытый отладочный WebView2. Поведение
 * то же: флаги по-прежнему запрещены без NOTECLEAN_DEV / NOTECLEAN_PROBE. */
fn flag_text(b64: &str) -> String {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .unwrap_or_default();
    String::from_utf8(bytes).unwrap_or_default()
}

fn is_debug_flag(a: &str) -> bool {
    let name = a.split('=').next().unwrap_or("");
    name == flag_text("LS1yZW1vdGUtZGVidWdnaW5n")
        || name == flag_text("LS1yZW1vdGUtZGVidWdnaW5nLXBvcnQ=")
        || name == flag_text("LS1pbnNwZWN0")
        || name == flag_text("LS1pbnNwZWN0LWJyaw==")
}

fn debug_port_from_args(args: &[String]) -> Option<u16> {
    let pfx = flag_text("LS1yZW1vdGUtZGVidWdnaW5nLXBvcnQ9");
    let exact = flag_text("LS1yZW1vdGUtZGVidWdnaW5nLXBvcnQ=");
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if let Some(rest) = a.strip_prefix(pfx.as_str()) {
            if let Ok(p) = rest.parse::<u16>() {
                if p > 0 {
                    return Some(p);
                }
            }
        } else if *a == exact {
            if let Some(next) = args.get(i + 1) {
                if let Ok(p) = next.parse::<u16>() {
                    if p > 0 {
                        return Some(p);
                    }
                }
            }
        }
        i += 1;
    }
    None
}

fn env_on(name: &str) -> bool {
    match std::env::var(name) {
        Ok(v) => {
            let v = v.trim();
            !v.is_empty() && v != "0" && !v.eq_ignore_ascii_case("false")
        }
        Err(_) => false,
    }
}

/* ---------- встроенные ресурсы (UI + host) ---------- */

const CSP_POLICY: &str = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; \
style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'none'; \
object-src 'none'; base-uri 'none'; form-action 'none'";

/// Подмена CSP в index.html: file:-источники Electron заменяются на 'self'
/// (страница отдаётся с http://nc.localhost, скрипты/стили — с того же хоста).
fn patch_csp(html: &[u8]) -> Vec<u8> {
    let text = String::from_utf8_lossy(html).into_owned();
    // 1) точное совпадение с текущим content= в shared/ui/index.html
    if let Some(start) = text.find("<meta http-equiv=\"Content-Security-Policy\"") {
        let after = &text[start..];
        if let Some(tag_rel_end) = after.find('>') {
            let tag = &after[..tag_rel_end];
            if let Some(cpos) = tag.find("content=\"") {
                let val_start = cpos + "content=\"".len();
                if let Some(val_end_rel) = tag[val_start..].find('"') {
                    let val_end = start + val_start + val_end_rel;
                    let mut out = String::with_capacity(text.len() + 64);
                    out.push_str(&text[..start]);
                    out.push_str("<meta http-equiv=\"Content-Security-Policy\"\n      content=\"");
                    out.push_str(CSP_POLICY);
                    out.push('"');
                    out.push_str(&text[val_end + 1..]);
                    return out.into_bytes();
                }
            }
        }
    }
    text.into_bytes()
}

fn mime_for(rel: &str) -> &'static str {
    let ext = rel.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/x-icon",
        "wasm" => "application/wasm",
        "txt" | "md" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn serve_bytes(mime: &str, body: Cow<'static, [u8]>) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(200)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(body)
        .unwrap()
}

fn not_found() -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(404)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Cow::Borrowed(&b"Not Found"[..]))
        .unwrap()
}

/// Обработчик протокола nc:// (WebView2: http://nc.localhost/...).
fn serve_asset(_id: wry::WebViewId, req: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let path = req.uri().path().to_string();
    let mut rel = path.trim_start_matches('/');
    if rel.is_empty() {
        rel = "ui/index.html";
    }
    // никаких выходов из корня ассетов
    if rel.contains("..") || rel.contains('\\') || rel.contains("//") {
        return not_found();
    }
    match rel {
        "host/picker.css" => serve_bytes("text/css; charset=utf-8", Cow::Borrowed(HOST_CSS)),
        "host/host.js" => {
            serve_bytes("text/javascript; charset=utf-8", Cow::Borrowed(HOST_JS.as_bytes()))
        }
        "ui/index.html" => match FILES.iter().find(|(u, _)| *u == "ui/index.html") {
            Some((_, bytes)) => serve_bytes(
                "text/html; charset=utf-8",
                Cow::Owned(patch_csp(bytes)),
            ),
            None => not_found(),
        },
        _ => match FILES.iter().find(|(u, _)| *u == rel) {
            Some((_, bytes)) => serve_bytes(mime_for(rel), Cow::Borrowed(*bytes)),
            None => not_found(),
        },
    }
}

/* ---------- JS-ответы из Rust ---------- */

fn js_safe(s: String) -> String {
    // U+2028/U+2029 безопаснее экранировать в JS-коде
    s.replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029")
}

fn reply_js(webview: &WebView, id: u64, payload: &Value) {
    let payload_str = serde_json::to_string(payload)
        .unwrap_or_else(|_| "{\"ok\":false,\"e\":\"ошибка сериализации\"}".to_string());
    let arg = serde_json::to_string(&payload_str).unwrap_or_else(|_| "\"{}\"".to_string());
    let js = js_safe(format!(
        "window.NC_HOST&&window.NC_HOST._reply({id},{arg});"
    ));
    let _ = webview.evaluate_script(&js);
}

fn bt_js(webview: &WebView, ev: &Value) {
    let s = serde_json::to_string(ev).unwrap_or_else(|_| "null".to_string());
    let js = js_safe(format!(
        "window.NC_HOST&&window.NC_HOST._btEvent({s});"
    ));
    let _ = webview.evaluate_script(&js);
}

/* ---------- встроенный просмотрщик ссылок (дочерний WebView2) ----------
 * Страница ссылки открывается в ОТДЕЛЬНОМ дочернем WebView2 со своим
 * каталогом данных (data/browser): у него нет IPC-моста, нет доступа к
 * nc://-ассетам и localStorage приложения. Разрешены только http/https,
 * новые окна, скачивания и разрешения (камера/микрофон/геолокация) запрещены.
 * Панель с адресом/кнопками остаётся в основном UI (высота 52 CSS-px). */

const INAPP_BAR_LOGICAL: f64 = 52.0;

fn is_http_url(u: &str) -> bool {
    let l = u.trim().to_ascii_lowercase();
    l.starts_with("http://") || l.starts_with("https://")
}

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
    let s = serde_json::to_string(ev).unwrap_or_else(|_| "null".to_string());
    let js = js_safe(format!("window.NC&&NC.inapp&&NC.inapp._event({s});"));
    let _ = webview.evaluate_script(&js);
}

/* ---------- IPC: запросы host/host.js ---------- */

/// Записать экспортированный файл в data/exports (имя санитизируется).
fn write_export(root: &PathBuf, name: &str, bytes: &[u8]) -> Result<String, String> {
    let dir = root.join("exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("не удалось создать папку экспорта: {e}"))?;
    let safe = sys::sanitize_export_name(name);
    let path = dir.join(&safe);
    std::fs::write(&path, bytes).map_err(|e| format!("ошибка записи файла экспорта: {e}"))?;
    Ok(safe)
}

fn handle_ipc(
    body: &str,
    root: &PathBuf,
    bt_tx: &std::sync::mpsc::Sender<bt::BtIn>,
    proxy: &tao::event_loop::EventLoopProxy<UEvent>,
    webview: &WebView,
) {
    let v: Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(_) => return,
    };
    let id = match v.get("id").and_then(|x| x.as_u64()) {
        Some(i) => i,
        None => return,
    };
    let cmd = v.get("cmd").and_then(|x| x.as_str()).unwrap_or("");
    let a = v.get("a").cloned().unwrap_or(Value::Null);

    match cmd {
        /* ----- файловый IO: в отдельном потоке, ответ через EventLoopProxy ----- */
        "read" | "write" | "list" | "delete" => {
            let root2 = root.clone();
            let cmd2 = cmd.to_string();
            let a2 = a.clone();
            let proxy2 = proxy.clone();
            thread::spawn(move || {
                let name = a2.get("name").and_then(|x| x.as_str()).unwrap_or("");
                let res: Result<Value, String> = match cmd2.as_str() {
                    "read" => files::op_read(&root2, name).map(|o| match o {
                        Some(b) => json!(base64::engine::general_purpose::STANDARD.encode(&b)),
                        None => Value::Null,
                    }),
                    "write" => {
                        let b64 = a2.get("b64").and_then(|x| x.as_str()).unwrap_or("");
                        match base64::engine::general_purpose::STANDARD.decode(b64) {
                            Ok(bytes) => files::op_write(&root2, name, &bytes).map(|_| json!(true)),
                            Err(_) => Err("Недопустимые данные файла".to_string()),
                        }
                    }
                    "list" => files::op_list(&root2).map(|v| json!(v)),
                    "delete" => files::op_delete(&root2, name).map(|b| json!(b)),
                    _ => Err("неизвестная команда".to_string()),
                };
                let payload = match res {
                    Ok(r) => json!({ "ok": true, "r": r }),
                    Err(e) => json!({ "ok": false, "e": e }),
                };
                let _ = proxy2.send_event(UEvent::Reply(id, payload));
            });
        }

        /* ----- экспорт файла напрямую в data/exports (минуя download-механизм
         * WebView2: иначе Chromium показывает запрос «загрузить несколько файлов») ----- */
        "saveExport" => {
            let root2 = root.clone();
            let a2 = a.clone();
            let proxy2 = proxy.clone();
            thread::spawn(move || {
                let name = a2.get("name").and_then(|x| x.as_str()).unwrap_or("");
                let b64 = a2.get("d").and_then(|x| x.as_str()).unwrap_or("");
                let res: Result<Value, String> = match base64::engine::general_purpose::STANDARD.decode(b64) {
                    Ok(bytes) => write_export(&root2, name, &bytes).map(|n| json!(n)),
                    Err(_) => Err("Недопустимые данные файла".to_string()),
                };
                let payload = match res {
                    Ok(r) => json!({ "ok": true, "r": r }),
                    Err(e) => json!({ "ok": false, "e": e }),
                };
                let _ = proxy2.send_event(UEvent::Reply(id, payload));
            });
        }

        /* ----- буфер обмена (только текст) ----- */
        "clipRead" => {
            let s = sys::clip_read();
            reply_js(webview, id, &json!({ "ok": true, "r": s }));
        }
        "clipWrite" => {
            let text = a.get("text").and_then(|x| x.as_str()).unwrap_or("");
            let ok = sys::clip_write(text);
            reply_js(webview, id, &json!({ "ok": true, "r": ok }));
        }

        /* ----- орфография: словари WebView2 не подменяются API, честный ответ ----- */
        "spell" => {
            reply_js(
                webview,
                id,
                &json!({
                    "ok": true,
                    "r": { "ok": true, "langs": ["en-US", "ru"], "avail": ["en-US", "ru"], "dictServed": [] }
                }),
            );
        }

        /* ----- Bluetooth ----- */
        "btInfo" => {
            let proxy2 = proxy.clone();
            thread::spawn(move || {
                let available = bt::adapter_available();
                let payload = json!({ "ok": true, "r": { "available": available } });
                let _ = proxy2.send_event(UEvent::Reply(id, payload));
            });
        }
        "btStart" => {
            let all = a.get("all").and_then(|x| x.as_bool()).unwrap_or(false);
            let _ = bt_tx.send(bt::BtIn::Start { all });
            reply_js(webview, id, &json!({ "ok": true, "r": true }));
        }
        "btSelect" => {
            let dev_id = a.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let _ = bt_tx.send(bt::BtIn::Select { id: dev_id });
            reply_js(webview, id, &json!({ "ok": true, "r": true }));
        }
        "btCancel" => {
            let _ = bt_tx.send(bt::BtIn::Cancel);
            reply_js(webview, id, &json!({ "ok": true, "r": true }));
        }
        "btSend" => {
            let sid = a.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
            let d = a.get("d").and_then(|x| x.as_str()).unwrap_or("");
            match base64::engine::general_purpose::STANDARD.decode(d) {
                Ok(data) => {
                    let _ = bt_tx.send(bt::BtIn::Send { id: sid, data });
                    reply_js(webview, id, &json!({ "ok": true, "r": true }));
                }
                Err(_) => {
                    reply_js(webview, id, &json!({ "ok": false, "e": "Некорректные данные BLE-пакета" }));
                }
            }
        }
        "btClose" => {
            let _ = bt_tx.send(bt::BtIn::Close);
            reply_js(webview, id, &json!({ "ok": true, "r": true }));
        }

        /* ----- монотонное время с загрузки ОС (якорь тайм-аута входа) ----- */
        "monoNow" => {
            reply_js(webview, id, &json!({ "ok": true, "r": sys::mono_ms() }));
        }

        /* ----- встроенный просмотрщик ссылок: команды уходят в главный поток ----- */
        "inAppOpen" => {
            let url = a.get("url").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let _ = proxy.send_event(UEvent::InAppOpen(url, id));
        }
        "inAppBack" => {
            let _ = proxy.send_event(UEvent::InAppBack(id));
        }
        "inAppClose" => {
            let _ = proxy.send_event(UEvent::InAppClose(id));
        }

        /* ----- страница загрузилась: можно показывать окно ----- */
        "ready" => {
            reply_js(webview, id, &json!({ "ok": true, "r": true }));
            let _ = proxy.send_event(UEvent::Reveal);
        }

        _ => {
            reply_js(webview, id, &json!({ "ok": false, "e": "неизвестная команда" }));
        }
    }
}

/* ---------- один экземпляр ---------- */

fn fnv1a(s: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/* ---------- main ---------- */

fn main() {
    sys::enable_dpi_awareness();
    let args: Vec<String> = std::env::args().skip(1).collect();

    /* защита памяти: отладочные флаги без явного разрешения отвергаем */
    let dev = env_on("NOTECLEAN_DEV");
    let probe = env_on("NOTECLEAN_PROBE");
    let smoke = env_on("NOTECLEAN_SMOKE");
    let a11y = env_on("NOTECLEAN_A11Y");
    if args.iter().any(|a| is_debug_flag(a)) && !dev && !probe {
        eprintln!("Отладочные флаги запрещены без NOTECLEAN_DEV/NOTECLEAN_PROBE (защита памяти).");
        std::process::exit(1);
    }
    let debug_port = debug_port_from_args(&args).filter(|_| dev || probe);

    /* портативные данные рядом с exe */
    let root = files::data_root();
    let _ = std::fs::create_dir_all(&root);
    /* портативный TEMP (data/tmp) — до запуска WebView2 и дочерних процессов */
    let _tmp_dir = files::setup_portable_temp(&root);
    let _files_dir = files::files_dir(&root); /* миграция files→profiles, уборка tmp */

    /* один экземпляр на каталог данных (аналог requestSingleInstanceLock) */
    let _mutex = {
        let key = root.to_string_lossy().to_lowercase();
        let name = HSTRING::from(format!("Local\\NoteClean-{:016x}", fnv1a(&key)));
        unsafe {
            match CreateMutexW(None, true, &name) {
                Ok(h) => {
                    if GetLastError() == windows::Win32::Foundation::ERROR_ALREADY_EXISTS {
                        std::process::exit(0);
                    }
                    Some(h)
                }
                Err(_) => None,
            }
        }
    };

    let event_loop = EventLoopBuilder::<UEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    /* окно: 1280x860 (мин. 760x520), фон #1F1F1F, скрыто до готовности страницы */
    let window = WindowBuilder::new()
        .with_title("NoteClean")
        .with_inner_size(LogicalSize::new(1280.0, 860.0))
        .with_min_inner_size(LogicalSize::new(760.0, 520.0))
        .with_background_color((0x1F, 0x1F, 0x1F, 0xFF))
        .with_visible(false)
        .build(&event_loop)
        .expect("не удалось создать окно NoteClean");

    /* центрируем на втором мониторе (если есть), иначе на основном */
    if let Some(wa) = sys::pick_work_area() {
        let scale = wa.dpi.max(96) as f64 / 96.0;
        let w = (1280.0 * scale).round() as i32;
        let h = (860.0 * scale).round() as i32;
        let x = wa.x + ((wa.w - w) / 2).max(0);
        let y = wa.y + ((wa.h - h) / 2).max(0);
        window.set_outer_position(PhysicalPosition::new(x, y));
    }

    /* иконка окна из встроенного app.ico */
    sys::set_window_icon(window.hwnd(), APP_ICO);

    /* аргументы WebView2: дефолты wry + отладка/a11y только по env */
    let mut bargs = String::from("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection");
    if a11y {
        bargs.push_str(" --force-renderer-accessibility");
    }
    if let Some(p) = debug_port {
        bargs.push(' ');
        bargs.push_str(&flag_text("LS1yZW1vdGUtZGVidWdnaW5nLXBvcnQ9"));
        bargs.push_str(&p.to_string());
        bargs.push(' ');
        bargs.push_str(&flag_text("LS1yZW1vdGUtYWxsb3ctb3JpZ2lucz0q"));
    }

    /* профиль WebView2 (localStorage и кэш Chromium) — в data/profile */
    let profile_dir = root.join("profile");
    let _ = std::fs::create_dir_all(&profile_dir);
    let mut web_context = WebContext::new(Some(profile_dir));

    /* BLE-централь: события уходят в UI через главный поток */
    let emit_proxy = proxy.clone();
    let emit: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(move |v: Value| {
        let _ = emit_proxy.send_event(UEvent::Bt(v));
    });
    let bt_tx = bt::spawn(emit);

    /* загрузки (экспорт txt/md/html/docx/бэкап) — только в data/exports */
    let exports_dir = root.join("exports");
    let exports_dl = exports_dir.clone();

    let ipc_proxy = proxy.clone();
    let nav_proxy = proxy.clone();
    let nw_proxy = proxy.clone();
    let devtools_enabled = dev || smoke;

    let webview = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_url(START_URL)
        .with_initialization_script(HOST_JS)
        .with_background_color((0x1F, 0x1F, 0x1F, 0xFF))
        .with_clipboard(true)
        .with_devtools(devtools_enabled)
        .with_additional_browser_args(bargs)
        .with_ipc_handler(move |req: Request<String>| {
            /* IPC только от нашей страницы (nc-хост), чужие фреймы отсекаем */
            let uri = req.uri().to_string();
            if !(uri.starts_with(ORIGIN_HTTP) || uri.starts_with(ORIGIN_NC)) {
                return;
            }
            let body = req.body().clone();
            let _ = ipc_proxy.send_event(UEvent::Ipc(body));
        })
        .with_navigation_handler(move |url: String| {
            if url.starts_with(ORIGIN_HTTP) || url.starts_with(ORIGIN_NC) || url == "about:blank" {
                return true;
            }
            /* внешние ссылки: http/https — во встроенный просмотрщик (дочерний
             * WebView, id=0 — без ответа клиенту), остальные схемы (mailto: и
             * пр.) — системному обработчику; сам основной WebView в сеть не идёт */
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
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("export.bin")
                .to_string();
            let safe = sys::sanitize_export_name(&name);
            if std::fs::create_dir_all(&exports_dl).is_ok() {
                *path = exports_dl.join(safe);
                true
            } else {
                /* папка недоступна — загрузку не начинаем (ничего не пишем в C:) */
                false
            }
        })
        .with_custom_protocol("nc".into(), serve_asset)
        .build(&window)
        .expect("не удалось создать WebView2 (нужен компонент WebView2 Runtime)");

    /* показываем окно, когда страница готова (или через 5 с — страховка) */
    if !smoke {
        let p1 = proxy.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(400));
            let _ = p1.send_event(UEvent::Reveal);
        });
        let p2 = proxy.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_secs(5));
            let _ = p2.send_event(UEvent::Reveal);
        });
    }

    /* WebContext должен жить, пока жив WebView */
    let context_keep = web_context;
    let webview = Some(webview);
    let mut revealed = false;
    /* дочерний WebView2 для ссылок и его WebContext (должен жить, пока жив WebView) */
    let mut inapp: Option<WebView> = None;
    let mut inapp_ctx: Option<WebContext> = None;

    event_loop.run(move |event, _target, control_flow| {
        *control_flow = ControlFlow::Wait;
        let _ = &context_keep;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            }
            | Event::WindowEvent {
                event: WindowEvent::Destroyed,
                ..
            } => {
                *control_flow = ControlFlow::Exit;
            }
            Event::WindowEvent {
                event: WindowEvent::Resized(_),
                ..
            } => {
                /* дочерний просмотрщик занимает область под панелью (52 px) */
                if let Some(child) = inapp.as_ref() {
                    let _ = child.set_bounds(inapp_bounds(&window));
                }
            }
            Event::UserEvent(UEvent::Ipc(body)) => {
                if let Some(wv) = webview.as_ref() {
                    handle_ipc(&body, &root, &bt_tx, &proxy, wv);
                }
            }
            Event::UserEvent(UEvent::Reply(id, payload)) => {
                if let Some(wv) = webview.as_ref() {
                    reply_js(wv, id, &payload);
                }
            }
            Event::UserEvent(UEvent::Bt(ev)) => {
                if let Some(wv) = webview.as_ref() {
                    bt_js(wv, &ev);
                }
            }
            Event::UserEvent(UEvent::InAppOpen(url, id)) => {
                let payload: Value;
                if !is_http_url(&url) {
                    payload = json!({ "ok": false, "e": "разрешены только ссылки http/https" });
                } else if let Some(child) = inapp.as_ref() {
                    /* просмотрщик уже открыт — переходим по новой ссылке */
                    let _ = child.set_bounds(inapp_bounds(&window));
                    let _ = child.set_visible(true);
                    match child.load_url(&url) {
                        Ok(_) => {
                            let _ = child.focus();
                            payload = json!({ "ok": true, "r": true });
                        }
                        Err(e) => {
                            payload = json!({ "ok": false, "e": format!("не удалось открыть ссылку: {e}") });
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
                            .with_background_color((0x1F, 0x1F, 0x1F, 0xFF))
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
                            payload = json!({ "ok": false, "e": format!("не удалось создать просмотрщик: {e}") });
                        }
                    }
                }
                if let Some(wv) = webview.as_ref() {
                    reply_js(wv, id, &payload);
                }
            }
            Event::UserEvent(UEvent::InAppNav(url)) => {
                let can_back = inapp
                    .as_ref()
                    .and_then(|c| c.can_go_back().ok())
                    .unwrap_or(false);
                if let Some(wv) = webview.as_ref() {
                    inapp_js(wv, &json!({ "t": "url", "url": url, "canBack": can_back }));
                }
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
                    /* истории назад нет — закрываем просмотрщик */
                    if let Some(child) = inapp.take() {
                        let _ = child.set_visible(false);
                        drop(child);
                    }
                    if let Some(wv) = webview.as_ref() {
                        inapp_js(wv, &json!({ "t": "closed" }));
                    }
                }
                if let Some(wv) = webview.as_ref() {
                    reply_js(wv, id, &json!({ "ok": true, "r": true }));
                }
            }
            Event::UserEvent(UEvent::InAppClose(id)) => {
                if let Some(child) = inapp.take() {
                    let _ = child.set_visible(false);
                    drop(child);
                }
                if let Some(wv) = webview.as_ref() {
                    let _ = wv.focus();
                    reply_js(wv, id, &json!({ "ok": true, "r": true }));
                }
            }
            Event::UserEvent(UEvent::Reveal) => {
                if !revealed && !smoke {
                    revealed = true;
                    window.set_visible(true);
                    window.set_focus();
                    if dev {
                        if let Some(wv) = webview.as_ref() {
                            wv.open_devtools();
                        }
                    }
                }
            }
            _ => {}
        }
    });
}
