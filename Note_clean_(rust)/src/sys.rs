/* NoteClean — sys.rs (Rust-хост)
 * Нативные мелочи Windows: рабочие области мониторов (окно на втором
 * мониторе по центру), иконка окна из assets/app.ico (WM_SETICON),
 * текстовый буфер обмена и открытие внешних ссылок в системном браузере. */

use std::ptr;
use std::thread;
use std::time::Duration;

use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::{HANDLE, HGLOBAL, HWND, LPARAM, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO,
};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::UI::HiDpi::{
    GetDpiForMonitor, SetProcessDpiAwarenessContext, MDT_EFFECTIVE_DPI,
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateIconFromResourceEx, SendMessageW, HICON, ICON_BIG, ICON_SMALL, IMAGE_FLAGS, SW_SHOWNORMAL,
    WM_SETICON,
};

const CF_UNICODETEXT: u32 = 13;

/* ---------- DPI ---------- */

/// Per-monitor DPI awareness v2 (в manifest не выносим — см. assets/app.rc).
/// Вызывать до создания окна и любых оконных/мониторных API.
pub fn enable_dpi_awareness() {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}

/* ---------- мониторы ---------- */

#[derive(Clone, Copy, Debug)]
pub struct WorkArea {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub dpi: u32,
    pub primary: bool,
}

unsafe extern "system" fn monitor_cb(
    hmon: HMONITOR,
    _hdc: HDC,
    _rect: *mut RECT,
    lparam: LPARAM,
) -> windows::core::BOOL {
    let list = &mut *(lparam.0 as *mut Vec<WorkArea>);
    let mut mi = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if GetMonitorInfoW(hmon, &mut mi).as_bool() {
        let mut dx: u32 = 96;
        let mut dy: u32 = 96;
        let dpi = if GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dx, &mut dy).is_ok() && dx > 0 {
            dx
        } else {
            96
        };
        let wa = mi.rcWork;
        list.push(WorkArea {
            x: wa.left,
            y: wa.top,
            w: (wa.right - wa.left).max(1),
            h: (wa.bottom - wa.top).max(1),
            dpi,
            primary: mi.dwFlags & 1 != 0, /* MONITORINFOF_PRIMARY */
        });
    }
    true.into()
}

/// Рабочие области всех мониторов. Приоритет — второй (не основной) монитор.
pub fn pick_work_area() -> Option<WorkArea> {
    let mut list: Vec<WorkArea> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(
            None,
            None,
            Some(monitor_cb),
            LPARAM(&mut list as *mut Vec<WorkArea> as isize),
        );
    }
    if list.is_empty() {
        return None;
    }
    list.iter()
        .copied()
        .find(|m| !m.primary)
        .or_else(|| list.iter().copied().find(|m| m.primary))
        .or_else(|| list.first().copied())
}

/* ---------- иконка окна ---------- */

struct IcoEntry {
    w: u32,
    size: usize,
    off: usize,
}

fn ico_entries(ico: &[u8]) -> Vec<IcoEntry> {
    let mut out = Vec::new();
    if ico.len() < 6 {
        return out;
    }
    let count = u16::from_le_bytes([ico[4], ico[5]]) as usize;
    for i in 0..count {
        let o = 6 + i * 16;
        if o + 16 > ico.len() {
            break;
        }
        let w = match ico[o] {
            0 => 256,
            v => v as u32,
        };
        let size = u32::from_le_bytes([ico[o + 8], ico[o + 9], ico[o + 10], ico[o + 11]]) as usize;
        let off = u32::from_le_bytes([ico[o + 12], ico[o + 13], ico[o + 14], ico[o + 15]]) as usize;
        if off + size <= ico.len() && size > 0 {
            out.push(IcoEntry { w, size, off });
        }
    }
    out
}

fn make_icon(ico: &[u8], entry: &IcoEntry) -> Option<HICON> {
    let bits = &ico[entry.off..entry.off + entry.size];
    // 0x00030000 — версия формата иконки (3.0), как в ресурсах RT_ICON
    match unsafe { CreateIconFromResourceEx(bits, true, 0x0003_0000, 0, 0, IMAGE_FLAGS(0)) } {
        Ok(h) if !h.0.is_null() => Some(h),
        _ => None,
    }
}

/// Ставит иконку окна (большую и малую) из ICO-файла через WM_SETICON.
/// Иконки живут до конца процесса (окно владеет ими).
pub fn set_window_icon(hwnd_isize: isize, ico: &[u8]) {
    let hwnd = HWND(hwnd_isize as *mut core::ffi::c_void);
    let entries = ico_entries(ico);
    if entries.is_empty() {
        return;
    }
    // большая: максимальная из ≤128 (или 256, если больше ничего нет)
    let pick = |max: u32| -> Option<&IcoEntry> {
        let mut best: Option<&IcoEntry> = None;
        for e in &entries {
            if e.w <= max && best.map(|b| e.w > b.w).unwrap_or(true) {
                best = Some(e);
            }
        }
        best.or_else(|| entries.iter().min_by_key(|e| e.w))
    };
    let big = pick(128).or_else(|| pick(256));
    let small = entries
        .iter()
        .filter(|e| e.w <= 32)
        .max_by_key(|e| e.w)
        .or(big);
    unsafe {
        if let Some(e) = big {
            if let Some(h) = make_icon(ico, e) {
                SendMessageW(
                    hwnd,
                    WM_SETICON,
                    Some(WPARAM(ICON_BIG as usize)),
                    Some(LPARAM(h.0 as isize)),
                );
            }
        }
        if let Some(e) = small {
            if let Some(h) = make_icon(ico, e) {
                SendMessageW(
                    hwnd,
                    WM_SETICON,
                    Some(WPARAM(ICON_SMALL as usize)),
                    Some(LPARAM(h.0 as isize)),
                );
            }
        }
    }
}

/* ---------- буфер обмена (только текст) ---------- */

fn open_clipboard_retry() -> bool {
    for _ in 0..10 {
        if unsafe { OpenClipboard(None) }.is_ok() {
            return true;
        }
        thread::sleep(Duration::from_millis(25));
    }
    false
}

/// Монотонное время с загрузки ОС в миллисекундах (не зависит от перевода часов).
pub fn mono_ms() -> i64 {
    unsafe { windows::Win32::System::SystemInformation::GetTickCount64() as i64 }
}

pub fn clip_read() -> String {
    if !open_clipboard_retry() {
        return String::new();
    }
    let mut out = String::new();
    unsafe {
        if let Ok(handle) = GetClipboardData(CF_UNICODETEXT) {
            if !handle.0.is_null() {
                let hglobal = HGLOBAL(handle.0);
                let ptr = GlobalLock(hglobal) as *const u16;
                if !ptr.is_null() {
                    let bytes = GlobalSize(hglobal);
                    let max_units = bytes / 2;
                    let mut len = 0usize;
                    while len < max_units {
                        let ch = *ptr.add(len);
                        if ch == 0 {
                            break;
                        }
                        len += 1;
                    }
                    let slice = std::slice::from_raw_parts(ptr, len);
                    out = String::from_utf16_lossy(slice);
                    let _ = GlobalUnlock(hglobal);
                }
            }
        }
        let _ = CloseClipboard();
    }
    out
}

pub fn clip_write(text: &str) -> bool {
    if !open_clipboard_retry() {
        return false;
    }
    let mut ok = false;
    unsafe {
        if EmptyClipboard().is_ok() {
            let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
            let bytes = wide.len() * 2;
            if let Ok(hglobal) = GlobalAlloc(GMEM_MOVEABLE, bytes) {
                let ptr = GlobalLock(hglobal) as *mut u16;
                if !ptr.is_null() {
                    ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
                    let _ = GlobalUnlock(hglobal);
                    // при успехе память переходит во владение системы
                    if SetClipboardData(CF_UNICODETEXT, Some(HANDLE(hglobal.0))).is_ok() {
                        ok = true;
                    }
                }
            }
        }
        let _ = CloseClipboard();
    }
    ok
}

/* ---------- внешние ссылки ---------- */

/// Открыть http/https/mailto в системном браузере (ShellExecuteW).
pub fn open_external(url: &str) {
    if !(url.starts_with("http://") || url.starts_with("https://") || url.starts_with("mailto:")) {
        return;
    }
    let op = HSTRING::from("open");
    let target = HSTRING::from(url);
    unsafe {
        ShellExecuteW(
            None,
            &op,
            &target,
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
    }
}

/// Безопасное имя файла экспорта (только имя, без путей и запрещённых символов).
pub fn sanitize_export_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let cleaned: String = base
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/') || (c as u32) < 32 {
                '_'
            } else {
                c
            }
        })
        .collect();
    let cleaned = cleaned.trim_matches(|c| c == '.' || c == ' ');
    if cleaned.is_empty() || cleaned.contains("..") {
        "export.bin".to_string()
    } else {
        cleaned.to_string()
    }
}
