use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime,
};

pub mod models;

#[cfg(not(target_os = "android"))]
mod desktop;
#[cfg(target_os = "android")]
mod mobile;

#[cfg(not(target_os = "android"))]
pub use desktop::UdeckAndroid;
#[cfg(target_os = "android")]
pub use mobile::UdeckAndroid;

pub trait UdeckAndroidExt<R: Runtime> {
    fn udeck_android(&self) -> &UdeckAndroid<R>;
}

impl<R: Runtime, T: Manager<R>> UdeckAndroidExt<R> for T {
    fn udeck_android(&self) -> &UdeckAndroid<R> {
        self.state::<UdeckAndroid<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("udeck-android")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            let plugin = mobile::init(app, api)?;
            #[cfg(not(target_os = "android"))]
            let plugin = desktop::init(app, api)?;
            app.manage(plugin);
            Ok(())
        })
        .build()
}
