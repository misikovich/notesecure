/* NoteClean — files.rs (Rust-хост)
 * Портативное хранилище: <data>/profiles (файлы профилей/реестр),
 * миграция из старой <data>/files, атомарная запись tmp+rename,
 * проверка имён safeName и уборка брошенных *.tmp-*.
 * Плюс портативный TEMP (<data>/tmp): WebView2/Chromium и дочерние
 * процессы не пишут временные файлы в %TEMP% пользователя на C:.
 * Логика файлов 1:1 повторяет Note_clean_(win)/main.js, чтобы данные
 * Electron и Rust-версии были взаимозаменяемы. */

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

/// Операции с файлами профиля идут из разных потоков (параллельные RPC
/// vault.nce + local.nce + profiles.json) — сериализуем их: уборка *.tmp-*
/// и атомарный rename не должны пересекаться с чужой записью.
static IO_LOCK: Mutex<()> = Mutex::new(());
static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

fn io_lock() -> MutexGuard<'static, ()> {
    IO_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// Корень данных: <PORTABLE_EXECUTABLE_DIR>/data (как у portable Electron),
/// иначе <папка exe>/data, либо родительская ../data, если локальной ещё нет.
pub fn data_root() -> PathBuf {
    if let Some(dir) = std::env::var_os("PORTABLE_EXECUTABLE_DIR") {
        if !dir.is_empty() {
            return PathBuf::from(dir).join("data");
        }
    }
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("."));
    let exec_dir = exe
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    let local = exec_dir.join("data");
    if local.exists() {
        return local;
    }
    if let Some(parent) = exec_dir.parent() {
        let up = parent.join("data");
        if up.exists() {
            return up;
        }
    }
    local
}

/// Портативный TEMP: создаёт <data>/tmp и подменяет TEMP/TMP процесса
/// (наследуется msedgewebview2.exe и другими дочерними процессами), чтобы
/// временные файлы и scoped_dir не появлялись в %TEMP% на диске C:.
pub fn setup_portable_temp(root: &Path) -> Option<PathBuf> {
    let tmp = root.join("tmp");
    fs::create_dir_all(&tmp).ok()?;
    let abs = if tmp.is_absolute() {
        tmp
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(&tmp))
            .unwrap_or(tmp)
    };
    std::env::set_var("TEMP", &abs);
    std::env::set_var("TMP", &abs);
    Some(abs)
}

/// Папка профилей: data/profiles. При необходимости переносит data/files →
/// data/profiles, создаёт папку и убирает брошенные временные файлы записи.
pub fn files_dir(root: &Path) -> PathBuf {
    let fresh = root.join("profiles");
    let legacy = root.join("files");
    let _ = fs::create_dir_all(root);

    if !fresh.exists() && legacy.exists() {
        // rename в пределах одной ФС атомарен и ничего не теряет
        let _ = fs::rename(&legacy, &fresh);
    } else if fresh.exists() && legacy.exists() {
        // обе папки есть: переносим недостающие файлы, папку убираем если пуста
        if let Ok(rd) = fs::read_dir(&legacy) {
            for e in rd.flatten() {
                let n = e.file_name();
                if n.to_string_lossy().contains(".tmp-") {
                    continue;
                }
                let to = fresh.join(&n);
                if !to.exists() {
                    let _ = fs::rename(e.path(), &to);
                }
            }
        }
        let _ = fs::remove_dir(&legacy);
    }

    if !fresh.exists() {
        let _ = fs::create_dir_all(&fresh);
    }
    // уборка брошенных временных файлов атомарной записи (до первой записи)
    if let Ok(rd) = fs::read_dir(&fresh) {
        for e in rd.flatten() {
            if e.file_name().to_string_lossy().contains(".tmp-") {
                let _ = fs::remove_file(e.path());
            }
        }
    }

    // миграция не удалась (например, нет прав на новую папку) — работаем со старой
    if !fresh.exists() && legacy.exists() {
        legacy
    } else {
        fresh
    }
}

/// Имя файла без путей и запрещённых Windows-символов (как safeName в main.js).
pub fn safe_name(name: &str) -> Result<&str, String> {
    if name.is_empty()
        || name.contains("..")
        || name
            .chars()
            .any(|c| matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
    {
        return Err("Недопустимое имя файла".to_string());
    }
    Ok(name)
}

fn err_text(e: &std::io::Error) -> String {
    format!("Файловая ошибка: {} ({:?})", e, e.kind())
}

pub fn op_read(root: &Path, name: &str) -> Result<Option<Vec<u8>>, String> {
    let name = safe_name(name)?;
    let _g = io_lock();
    let dir = files_dir(root);
    let target = dir.join(name);
    match fs::read(&target) {
        Ok(b) => Ok(Some(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(err_text(&e)),
    }
}

pub fn op_write(root: &Path, name: &str, data: &[u8]) -> Result<bool, String> {
    let name = safe_name(name)?;
    let _g = io_lock();
    let dir = files_dir(root);
    let target = dir.join(name);
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = dir.join(format!(
        "{}.tmp-{}-{}-{}",
        name,
        std::process::id(),
        seq,
        nonce
    ));
    if let Err(e) = fs::write(&tmp, data) {
        let _ = fs::remove_file(&tmp);
        return Err(err_text(&e));
    }
    // rename поверх существующего файла = атомарная замена (фолбэк от обрыва)
    if let Err(e) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        return Err(err_text(&e));
    }
    Ok(true)
}

pub fn op_list(root: &Path) -> Result<Vec<String>, String> {
    let _g = io_lock();
    let dir = files_dir(root);
    match fs::read_dir(&dir) {
        Ok(rd) => {
            let mut names: Vec<String> = rd
                .flatten()
                .map(|e| e.file_name().to_string_lossy().to_string())
                .filter(|n| !n.contains(".tmp-"))
                .collect();
            names.sort();
            Ok(names)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(err_text(&e)),
    }
}

pub fn op_delete(root: &Path, name: &str) -> Result<bool, String> {
    let name = safe_name(name)?;
    let _g = io_lock();
    let dir = files_dir(root);
    let target = dir.join(name);
    match fs::remove_file(&target) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(err_text(&e)),
    }
}
