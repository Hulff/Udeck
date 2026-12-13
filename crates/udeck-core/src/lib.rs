pub mod adapters;
pub mod capabilities;
pub mod config;
pub mod covers;
pub mod db;
pub mod error;
pub mod library_query;
pub mod platform;
pub mod ports;
pub mod scanner;
pub mod security;
pub mod tags;

pub use capabilities::{FolderPickerMode, MprisOverrideMode, RuntimeCapabilities};
pub use config::AppConfig;
pub use db::Database;
pub use error::{CoreError, CoreResult};
