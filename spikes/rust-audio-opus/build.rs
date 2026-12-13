fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    pkg_config::Config::new()
        .probe("opus")
        .expect("libopus development library must be installed (pkg-config opus)");
}
