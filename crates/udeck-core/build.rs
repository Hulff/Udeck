fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        return;
    }
    if let Err(err) = pkg_config::Config::new().probe("opus") {
        println!("cargo:warning=libopus pkg-config probe failed ({err}); desktop Opus playback requires libopus");
    }
}
