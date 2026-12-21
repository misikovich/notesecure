// NoteClean: статический WebView2Loader для одного exe (см. src/lib.rs).

use std::path::PathBuf;

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let native = manifest.join("..").join("..").join("native");
    println!("cargo:rustc-link-search=native={}", native.display());
    println!("cargo:rerun-if-changed={}", native.join("libWebView2LoaderStatic.a").display());
    println!("cargo:rustc-link-lib=advapi32");
}
