fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        return;
    }
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        if vcpkg::Config::new().find_package("opus").is_ok() {
            return;
        }
        println!("cargo:warning=libopus vcpkg probe failed; falling back to pkg-config");
    }
    if let Err(err) = pkg_config::Config::new().probe("opus") {
        println!(
            "cargo:warning=libopus pkg-config probe failed ({err}); desktop Opus playback requires libopus"
        );
    }
}
