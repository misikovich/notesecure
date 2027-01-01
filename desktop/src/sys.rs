// Small Win32 helpers: DPI awareness, window icon from the embedded .ico,
// plain-text clipboard, opening external links, export file names.

use std::ptr;
use std::thread;
use std::time::Duration;

use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::{HANDLE, HGLOBAL, HWND, LPARAM, WPARAM};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Shell::{
    FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName, ShellExecuteW,
    FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateIconFromResourceEx, MessageBoxW, SendMessageW, SetWindowDisplayAffinity, HICON,
    ICON_BIG, ICON_SMALL, IMAGE_FLAGS, MB_ICONERROR, MB_OK, SW_SHOWNORMAL, WDA_EXCLUDEFROMCAPTURE,
    WDA_NONE, WM_SETICON,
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

/* ---------- защита от скриншотов и записи экрана ---------- */

/// Скрыть окно от штатного захвата экрана (Windows 10 2004+):
/// `WDA_EXCLUDEFROMCAPTURE` — окно не попадает на скриншоты (Win+Shift+S,
/// PrintScreen), в запись и демонстрацию экрана; `WDA_NONE` — вернуть как
/// обычно. Возвращает false, если система не поддерживает (старые Windows).
pub fn set_capture_protection(hwnd_isize: isize, hide: bool) -> bool {
    let hwnd = HWND(hwnd_isize as *mut core::ffi::c_void);
    let affinity = if hide { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE };
    unsafe { SetWindowDisplayAffinity(hwnd, affinity).is_ok() }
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

/// Startup failure the user must see: the exe has no console, so show a message box.
pub fn fatal(text: &str) {
    let text = HSTRING::from(text);
    let title = HSTRING::from("NoteClean");
    unsafe {
        MessageBoxW(None, &text, &title, MB_OK | MB_ICONERROR);
    }
}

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

/* ---------- выбор папки (системный диалог) ---------- */

/// Системный диалог выбора папки (IFileOpenDialog + FOS_PICKFOLDERS).
/// Вызывать из UI-потока: модальный диалог крутит собственный цикл сообщений.
/// Ok(None) — пользователь отменил выбор; Ok(Some(path)) — абсолютный путь.
pub fn pick_folder(hwnd_isize: isize, title: &str, current: &str) -> Result<Option<String>, String> {
    const CANCELLED: i32 = 0x8007_04C7u32 as i32;
    unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        // S_OK / S_FALSE — инициализировали COM сами (парный CoUninitialize);
        // RPC_E_CHANGED_MODE — COM уже инициализирован в этом потоке иначе.
        let initialized = hr.0 >= 0;
        let result = (|| -> Result<Option<String>, String> {
            let dialog: IFileOpenDialog =
                CoCreateInstance::<_, IFileOpenDialog>(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("cannot create folder dialog: {e}"))?;
            let opts = dialog
                .GetOptions()
                .map_err(|e| format!("cannot read folder dialog options: {e}"))?;
            dialog
                .SetOptions(
                    opts | FOS_PICKFOLDERS
                        | FOS_FORCEFILESYSTEM
                        | FOS_PATHMUSTEXIST
                        | FOS_NOCHANGEDIR,
                )
                .map_err(|e| format!("cannot set folder dialog options: {e}"))?;
            if !title.trim().is_empty() {
                let t = HSTRING::from(title.trim());
                dialog
                    .SetTitle(&t)
                    .map_err(|e| format!("cannot set folder dialog title: {e}"))?;
            }
            if !current.trim().is_empty() {
                let cur = HSTRING::from(current.trim());
                if let Ok(folder) = SHCreateItemFromParsingName::<_, _, IShellItem>(&cur, None) {
                    let _ = dialog.SetFolder(&folder);
                }
            }
            let hwnd = HWND(hwnd_isize as *mut core::ffi::c_void);
            match dialog.Show(Some(hwnd)) {
                Ok(()) => {
                    let item = dialog
                        .GetResult()
                        .map_err(|e| format!("cannot read chosen folder: {e}"))?;
                    let pw = item
                        .GetDisplayName(SIGDN_FILESYSPATH)
                        .map_err(|e| format!("cannot read chosen folder path: {e}"))?;
                    let path = pw.to_string();
                    CoTaskMemFree(Some(pw.0 as *const core::ffi::c_void));
                    let path = path.map_err(|e| format!("invalid chosen folder path: {e}"))?;
                    Ok(Some(path))
                }
                Err(e) if e.code().0 == CANCELLED => Ok(None),
                Err(e) => Err(format!("folder dialog failed: {e}")),
            }
        })();
        if initialized {
            CoUninitialize();
        }
        result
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
