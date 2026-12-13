use sysinfo::System;

/// Return currently available physical RAM in MiB.
pub fn free_ram_mb() -> u64 {
    let mut sys = System::new();
    sys.refresh_memory();
    sys.available_memory() / (1024 * 1024)
}
