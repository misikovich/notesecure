// Сборка NoteClean (Rust-хост): встраивает UI/ядро из ../shared в exe
// (таблица файлов генерируется в OUT_DIR/assets_gen.rs) и ресурсы Windows
// (иконка, манифест, версия).

use std::fs;
use std::path::{Path, PathBuf};

fn collect(dir: &Path, prefix: &str, out: &mut Vec<(String, String)>) {
    let rd = match fs::read_dir(dir) {
        Ok(r) => r,
        Err(e) => panic!("не читается папка {}: {e}", dir.display()),
    };
    for entry in rd {
        let entry = entry.unwrap();
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            collect(&path, &format!("{prefix}/{name}"), out);
        } else {
            out.push((format!("{prefix}/{name}"), path.to_string_lossy().to_string()));
        }
    }
}

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let shared = manifest.join("..").join("shared");

    let mut files: Vec<(String, String)> = Vec::new();
    for sub in ["ui", "core", "vendor"] {
        collect(&shared.join(sub), sub, &mut files);
    }
    files.sort();

    let mut code = String::from("// сгенерировано build.rs — не редактировать\npub static FILES: &[(&str, &[u8])] = &[\n");
    for (url, abs) in &files {
        let abs_fwd = abs.replace('\\', "/");
        code.push_str(&format!("    ({url:?}, include_bytes!({abs_fwd:?})),\n"));
        println!("cargo:rerun-if-changed={abs}");
    }
    code.push_str("];\n");
    fs::write(out_dir.join("assets_gen.rs"), code).unwrap();

    println!("cargo:rerun-if-changed={}", shared.display());
    println!("cargo:rerun-if-changed=host/host.js");
    println!("cargo:rerun-if-changed=host/picker.css");
    println!("cargo:rerun-if-changed=assets/app.rc");
    println!("cargo:rerun-if-changed=assets/app.ico");
    println!("cargo:rerun-if-changed=assets/app.manifest");
    println!("cargo:rerun-if-changed=build.rs");

    // webview2-com-sys — локальный патч (vendor/webview2-com-sys), который
    // линкует WebView2LoaderStatic статически из native/ (один exe, без DLL).
    println!(
        "cargo:rustc-link-search=native={}",
        manifest.join("native").display()
    );
    println!("cargo:rerun-if-changed=native/libWebView2LoaderStatic.a");

    // Ресурсы Windows (иконка/манифест/версия). Если windres/rc недоступен —
    // сборка не валится, exe просто остаётся без встроенной иконки.
    if std::env::var("NOTECLEAN_NO_RC").is_err() {
        let _ = embed_resource::compile("assets/app.rc", embed_resource::NONE);
    }
}
