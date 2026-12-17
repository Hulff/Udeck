fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        return;
    }
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        let mut cfg = vcpkg::Config::new();
        let has_vcpkg_root = std::env::var_os("VCPKG_ROOT")
            .is_some_and(|v| !v.is_empty());
        if !has_vcpkg_root {
            if let Some(root) = std::env::var_os("VCPKG_INSTALLATION_ROOT")
                .filter(|v| !v.is_empty())
            {
                cfg.vcpkg_root(std::path::PathBuf::from(root));
            }
        }
        match cfg.find_package("opus") {
            Ok(_) => return,
            Err(err) => {
                println!(
                    "cargo:warning=libopus vcpkg probe failed ({err}); falling back to pkg-config"
                );
            }
        }
    }
    if let Err(err) = pkg_config::Config::new().probe("opus") {
        println!(
            "cargo:warning=libopus pkg-config probe failed ({err}); desktop Opus playback requires libopus"
        );
    }
}
