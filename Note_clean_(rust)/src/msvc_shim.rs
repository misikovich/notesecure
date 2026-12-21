/* NoteClean — msvc_shim.rs
 *
 * Минимальные заглушки символов MSVC CRT, которых не хватает при
 * статической линковке WebView2LoaderStatic.lib (внутри — объекты MSVC)
 * компилятором MinGW/GNU:
 *   __security_cookie / __security_check_cookie  — stack cookie;
 *   _Init_thread_header/footer/epoch             — thread-safe static init;
 *   ??_U / ??_V / ??3                            — operator new[]/delete[]/delete.
 *
 * Нужны только для того, чтобы WebView2Loader был вшит в exe (один файл,
 * без WebView2Loader.dll рядом). Вызываются редко (инициализация среды
 * WebView2), поэтому простые реализации достаточны. */

extern "C" {
    fn malloc(size: usize) -> *mut core::ffi::c_void;
    fn free(p: *mut core::ffi::c_void);
}

#[no_mangle]
pub static mut __security_cookie: usize = 0x0000_2B99_2DDF_A232;

#[no_mangle]
pub unsafe extern "C" fn __security_check_cookie(_cookie: usize) {
    // проверка stack cookie не нужна: код на Rust не повреждает стек MSVC-объектов
}

/// Эпоха инициализации static-локальных (MSVC TLS). Значение не важно:
/// заглушки ниже сами выставляют guard в -1 на время инициализации.
#[no_mangle]
pub static mut _Init_thread_epoch: u32 = 0;

#[no_mangle]
pub unsafe extern "C" fn _Init_thread_header(guard: *mut i32) {
    if !guard.is_null() && *guard == 0 {
        *guard = -1; // «идёт инициализация» — код выполнит тело static-init
    }
}

#[no_mangle]
pub unsafe extern "C" fn _Init_thread_footer(guard: *mut i32) {
    if !guard.is_null() {
        *guard = 1; // «уже инициализировано»
    }
}

/* std::nothrow (тег для operator new(size_t, const std::nothrow_t&)) */
#[allow(non_upper_case_globals)]
#[export_name = "?nothrow@std@@3Unothrow_t@1@B"]
pub static std_nothrow: u8 = 0;

/* operator new(size_t, const std::nothrow_t&) */
#[export_name = "??2@YAPEAX_KAEBUnothrow_t@std@@@Z"]
pub unsafe extern "C" fn op_new_nothrow(size: usize, _tag: *const u8) -> *mut core::ffi::c_void {
    malloc(if size == 0 { 1 } else { size })
}

/* operator new[](size_t) */
#[export_name = "??_U@YAPEAX_K@Z"]
pub unsafe extern "C" fn op_new_array(size: usize) -> *mut core::ffi::c_void {
    let n = if size == 0 { 1 } else { size };
    malloc(n)
}

/* operator delete[](void*) */
#[export_name = "??_V@YAXPEAX@Z"]
pub unsafe extern "C" fn op_delete_array(p: *mut core::ffi::c_void) {
    if !p.is_null() {
        free(p);
    }
}

/* operator delete(void*, size_t) */
#[export_name = "??3@YAXPEAX_K@Z"]
pub unsafe extern "C" fn op_delete_sized(p: *mut core::ffi::c_void, _size: usize) {
    if !p.is_null() {
        free(p);
    }
}
