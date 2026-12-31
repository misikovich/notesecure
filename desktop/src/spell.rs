// NoteClean desktop: орфография Windows (COM ISpellChecker, Windows 8+).
//
// WebView2 не отдаёт странице API «проверить слово / добавить в словарь»
// (issue MicrosoftEdge/WebView2Feedback#3632), поэтому хост сам спрашивает
// системный проверщик орфографии (MsSpellCheckingFacility.dll):
//   spellCheck(word)      -> { available, misspelled, suggestions[] }
//   spellCheckMany(words) -> { available, flags[] }  (пакетно, для подчёркиваний)
//   spellAdd(word)        -> { ok: true }
//
// Портативность: системный словарь только читается (Check/Suggest). Слова из
// «Добавить в словарь» пишутся в data/spell-user.txt рядом с exe (или в
// $PORTABLE_EXECUTABLE_DIR/data), а не в системный словарь Windows. Для
// добавленных слов проверка сразу отвечает «верно», подчёркивания в редакторе
// рисует наше зеркало (notes.js), нативный spellcheck у #note-body отключён.
// Язык выбирается по алфавиту слова: кириллица -> ru-RU, латиница -> en-US.

use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::Path;

use serde_json::{json, Value};
use windows::core::{GUID, HSTRING, PWSTR};
use windows::Win32::Foundation::S_OK;
use windows::Win32::Globalization::{
    IEnumSpellingError, ISpellChecker, ISpellCheckerFactory, ISpellingError,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};

// CLSID_SpellCheckerFactory (spellcheck.h)
const CLSID_SPELL_CHECKER_FACTORY: GUID = GUID::from_u128(0x7ab36653_1796_484b_bdfa_e74f1db7c1dc);
const MAX_WORD_CHARS: usize = 64;
const MAX_SUGGESTIONS: usize = 5;
const MAX_BATCH_WORDS: usize = 1000;
/// Portable user dictionary inside data/ (UTF-8, one word per line).
pub const USER_DICT_FILE: &str = "spell-user.txt";
const MAX_USER_DICT_BYTES: u64 = 1024 * 1024;

struct ComGuard;
impl Drop for ComGuard {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn com_init() -> Option<ComGuard> {
    let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    // S_OK / S_FALSE (уже инициализирован в этом потоке) — оба требуют CoUninitialize.
    if hr.is_ok() { Some(ComGuard) } else { None }
}

fn lang_for(word: &str) -> Option<&'static str> {
    let cyr = word.chars().any(|c| matches!(c, '\u{0400}'..='\u{04FF}'));
    let lat = word.chars().any(|c| c.is_ascii_alphabetic());
    if cyr && !lat {
        Some("ru-RU")
    } else if lat && !cyr {
        Some("en-US")
    } else {
        None
    }
}

fn valid_word(word: &str) -> bool {
    let chars: Vec<char> = word.chars().collect();
    if chars.is_empty() || chars.len() > MAX_WORD_CHARS {
        return false;
    }
    if !chars[0].is_alphabetic() || !chars[chars.len() - 1].is_alphabetic() {
        return false;
    }
    chars
        .iter()
        .all(|&c| c.is_alphabetic() || c == '-' || c == '\'' || c == '\u{2019}')
}

fn norm_word(word: &str) -> String {
    word.trim().trim_start_matches('\u{feff}').to_lowercase()
}

/// Слова из портативного словаря data/spell-user.txt (только валидные,
/// в нижнем регистре). Ошибки чтения = пустой словарь, не блокируют проверку.
fn load_user_words(root: &Path) -> HashSet<String> {
    let path = root.join(USER_DICT_FILE);
    let Ok(meta) = fs::metadata(&path) else {
        return HashSet::new();
    };
    if !meta.is_file() || meta.len() > MAX_USER_DICT_BYTES {
        return HashSet::new();
    }
    let Ok(text) = fs::read_to_string(&path) else {
        return HashSet::new();
    };
    text.lines()
        .map(norm_word)
        .filter(|w| valid_word(w))
        .collect()
}

fn open_checker(lang: &str) -> Result<ISpellChecker, String> {
    unsafe {
        let factory: ISpellCheckerFactory =
            CoCreateInstance(&CLSID_SPELL_CHECKER_FACTORY, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| format!("spell factory: {e}"))?;
        let tag = HSTRING::from(lang);
        let supported = factory.IsSupported(&tag).map(|b| b.as_bool()).unwrap_or(false);
        if !supported {
            return Err(format!("spell language {lang} is not supported"));
        }
        factory
            .CreateSpellChecker(&tag)
            .map_err(|e| format!("spell checker {lang}: {e}"))
    }
}

fn has_error(sc: &ISpellChecker, word: &HSTRING) -> Result<bool, String> {
    unsafe {
        let en: IEnumSpellingError = sc.Check(word).map_err(|e| format!("spell check: {e}"))?;
        let mut err: Option<ISpellingError> = None;
        // Next возвращает S_OK, если ошибка есть, и S_FALSE, если слово верное.
        Ok(en.Next(&mut err) == S_OK)
    }
}

fn suggestions(sc: &ISpellChecker, word: &HSTRING) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    unsafe {
        let Ok(en) = sc.Suggest(word) else {
            return out;
        };
        let mut buf = [PWSTR::null()];
        while out.len() < MAX_SUGGESTIONS {
            if en.Next(&mut buf, None) != S_OK {
                break;
            }
            let p = buf[0];
            if p.is_null() {
                break;
            }
            let s = p.to_string().unwrap_or_default();
            CoTaskMemFree(Some(p.0 as *const core::ffi::c_void));
            if !s.is_empty() && s.chars().count() <= 64 && !out.contains(&s) {
                out.push(s);
            }
        }
    }
    out
}

/// Проверить слово. Возвращает `available: false`, если системный словарь
/// недоступен (тогда страница показывает обычное меню правки).
pub fn check(word: &str, root: &Path) -> Value {
    let word = word.trim();
    let unavailable = json!({ "available": false, "misspelled": false, "suggestions": [] });
    if !valid_word(word) {
        return unavailable;
    }
    if load_user_words(root).contains(&norm_word(word)) {
        return json!({ "available": true, "misspelled": false, "suggestions": [] });
    }
    let Some(lang) = lang_for(word) else {
        return unavailable;
    };
    let Some(_com) = com_init() else {
        return unavailable;
    };
    let Ok(sc) = open_checker(lang) else {
        return unavailable;
    };
    let w = HSTRING::from(word);
    let misspelled = match has_error(&sc, &w) {
        Ok(b) => b,
        Err(_) => return unavailable,
    };
    let sug = if misspelled { suggestions(&sc, &w) } else { Vec::new() };
    json!({ "available": true, "misspelled": misspelled, "suggestions": sug })
}

/// Пакетная проверка слов для подчёркиваний в редакторе: один COM-поток,
/// один checker на язык. `flags[i]` = слово с ошибкой; портативный словарь
/// и слова без поддерживаемого языка дают false (подчёркивания нет).
pub fn check_many(words: &[String], root: &Path) -> Result<Value, String> {
    if words.len() > MAX_BATCH_WORDS {
        return Err("too many words".into());
    }
    let custom = load_user_words(root);
    let mut flags = vec![false; words.len()];
    let Some(_com) = com_init() else {
        return Ok(json!({ "available": false, "flags": flags }));
    };
    let mut ru: Option<ISpellChecker> = None;
    let mut en: Option<ISpellChecker> = None;
    for (i, raw) in words.iter().enumerate() {
        let w = raw.trim();
        if !valid_word(w) || custom.contains(&norm_word(w)) {
            continue;
        }
        let Some(lang) = lang_for(w) else {
            continue;
        };
        let slot = if lang == "ru-RU" { &mut ru } else { &mut en };
        if slot.is_none() {
            *slot = open_checker(lang).ok();
        }
        let Some(sc) = slot.as_ref() else {
            continue;
        };
        let h = HSTRING::from(w);
        flags[i] = has_error(sc, &h).unwrap_or(false);
    }
    Ok(json!({ "available": true, "flags": flags }))
}

/// Добавить слово в портативный словарь data/spell-user.txt (UTF-8, без BOM,
/// одно слово в строке). Системный словарь Windows не меняется.
pub fn add(word: &str, root: &Path) -> Result<Value, String> {
    let word = word.trim();
    if !valid_word(word) {
        return Err("invalid word".into());
    }
    lang_for(word).ok_or_else(|| "unsupported word".to_string())?;
    let key = norm_word(word);
    if load_user_words(root).contains(&key) {
        return Ok(json!({ "ok": true }));
    }
    fs::create_dir_all(root).map_err(|e| format!("cannot create data folder: {e}"))?;
    let path = root.join(USER_DICT_FILE);
    let mut f = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("cannot open {USER_DICT_FILE}: {e}"))?;
    // Если файл правили вручную и он не кончается переводом строки — отделяем.
    let mut prefix = "";
    if let Ok(bytes) = fs::read(&path) {
        if bytes.last().copied().is_some_and(|b| b != b'\n') {
            prefix = "\n";
        }
    }
    f.write_all(format!("{prefix}{key}\n").as_bytes())
        .map_err(|e| format!("cannot write {USER_DICT_FILE}: {e}"))?;
    Ok(json!({ "ok": true }))
}
