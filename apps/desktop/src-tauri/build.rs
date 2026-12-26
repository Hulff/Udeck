fn main() {
    println!("cargo:rerun-if-changed=../package.json");
    let pkg_json = std::fs::read_to_string("../package.json")
        .expect("Failed to read apps/desktop/package.json");
    let pkg_version = pkg_json
        .split("\"version\"")
        .nth(1)
        .and_then(|rest| rest.split(':').nth(1))
        .and_then(|val| val.split('"').nth(1))
        .expect("Missing \"version\" field in apps/desktop/package.json");
    let cargo_version = env!("CARGO_PKG_VERSION");
    assert_eq!(
        pkg_version, cargo_version,
        "Version mismatch: apps/desktop/package.json ({pkg_version}) != Cargo.toml workspace.package.version ({cargo_version})"
    );
    tauri_build::build();
}
