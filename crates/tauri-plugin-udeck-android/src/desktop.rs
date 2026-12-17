use serde::de::DeserializeOwned;
use tauri::{plugin::PluginApi, AppHandle, Runtime};

pub fn init<R: Runtime, C: DeserializeOwned>(
    app: &AppHandle<R>,
    _api: PluginApi<R, C>,
) -> Result<UdeckAndroid<R>, Box<dyn std::error::Error>> {
    Ok(UdeckAndroid(app.clone()))
}

pub struct UdeckAndroid<R: Runtime>(pub AppHandle<R>);
