#[cfg(not(target_os = "android"))]
pub mod desktop_llm;
#[cfg(not(target_os = "android"))]
pub mod desktop_player;
#[cfg(not(target_os = "android"))]
pub mod desktop_ytdlp;
pub mod fs_storage;
#[cfg(target_os = "linux")]
pub mod linux_mpd_player;
#[cfg(target_os = "linux")]
pub mod mpris_coordinator;
#[cfg(not(target_os = "android"))]
pub mod switchable_player;

pub use fs_storage::FsStorage;
