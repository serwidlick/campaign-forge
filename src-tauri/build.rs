fn main() {
    align_android_library_to_16kb_pages();
    tauri_build::build()
}

/// Android devices with 16 KB memory pages need the library's segments aligned
/// to 16 KB. NDK 28 and later do it by default, NDK 27 and earlier need these
/// flags. They are set here because Tauri's Android build overrides any
/// `rustflags` in `.cargo/config.toml`. 32-bit targets never run on such devices.
/// https://developer.android.com/guide/practices/page-sizes
fn align_android_library_to_16kb_pages() {
    let target = |key: &str| std::env::var(key).unwrap_or_default();
    if target("CARGO_CFG_TARGET_OS") == "android"
        && target("CARGO_CFG_TARGET_POINTER_WIDTH") == "64"
    {
        println!("cargo:rustc-link-arg-cdylib=-Wl,-z,max-page-size=16384");
        println!("cargo:rustc-link-arg-cdylib=-Wl,-z,common-page-size=16384");
    }
}
