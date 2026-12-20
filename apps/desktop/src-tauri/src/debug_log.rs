pub const DEBUG_ENABLED: bool = cfg!(debug_assertions);

pub fn log_debug(msg: impl AsRef<str>) {
    if DEBUG_ENABLED {
        eprintln!("[UdeckDebug] {}", msg.as_ref());
    }
}
