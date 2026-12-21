// NoteClean: локальная (vendored) копия webview2-com-sys 0.39.1.
//
// Отличие от crates.io-версии одно: WebView2LoaderStatic линкуется статически
// на всех таргетах (в оригинале — только на MSVC; на GNU подключался
// WebView2Loader.dll, и exe требовал DLL рядом). Чтобы получился один exe,
// здесь всегда используется статический архив
// native/libWebView2LoaderStatic.a (см. build.rs).
//
// Текст API (bindings.rs) не изменён.

#[allow(
    non_snake_case,
    non_upper_case_globals,
    non_camel_case_types,
    dead_code,
    clippy::all
)]
pub mod Microsoft {
    pub mod Web {
        pub mod WebView2 {
            pub mod Win32 {
                mod windows_core {
                    macro_rules! link_webview2 {
                        ($library:literal $abi:literal fn $($function:tt)*) => (
                            #[link(name = "WebView2LoaderStatic", kind = "static")]
                            extern $abi {
                                pub fn $($function)*;
                            }
                        )
                    }

                    pub(crate) use ::windows_core::*;
                    pub(crate) use link_webview2 as link;
                }

                include!("bindings.rs");
            }
        }
    }
}

pub mod declared_interfaces;
