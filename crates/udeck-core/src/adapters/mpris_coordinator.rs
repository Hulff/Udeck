use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use dbus::blocking::Connection;

use crate::capabilities::MprisOverrideMode;

pub const MPDRIS2_BUS_NAME: &str = "org.mpris.MediaPlayer2.mpd";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActivePlayerBackend {
    Native,
    ExternalMpd,
}

/// Decide whether Udeck should publish its own MPRIS D-Bus service.
/// - `Native`: always publishes (unless `ForceOff`).
/// - `ExternalMpd` + `Auto`: suppresses MPRIS whenever `mpDris2` owns `org.mpris.MediaPlayer2.mpd`
///   to avoid duplicate players in waybar/playerctl; publishes when `mpDris2` is absent.
/// - `ForceOn` / `ForceOff`: handles ambiguous multi-MPD setups where `mpDris2` is bound to another MPD.
pub fn should_publish_mpris(
    backend: ActivePlayerBackend,
    override_mode: MprisOverrideMode,
    mpdris2_present: bool,
) -> bool {
    match override_mode {
        MprisOverrideMode::ForceOn => true,
        MprisOverrideMode::ForceOff => false,
        MprisOverrideMode::Auto => match backend {
            ActivePlayerBackend::Native => true,
            ActivePlayerBackend::ExternalMpd => !mpdris2_present,
        },
    }
}

pub struct MprisCoordinator {
    backend: Mutex<ActivePlayerBackend>,
    override_mode: Mutex<MprisOverrideMode>,
    mpdris2_present: Arc<AtomicBool>,
    stop_flag: Arc<AtomicBool>,
}

impl MprisCoordinator {
    pub fn new(backend: ActivePlayerBackend, override_mode: MprisOverrideMode) -> Self {
        let initial_mpdris2 = Self::probe_mpdris2_bus();
        Self {
            backend: Mutex::new(backend),
            override_mode: Mutex::new(override_mode),
            mpdris2_present: Arc::new(AtomicBool::new(initial_mpdris2)),
            stop_flag: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn probe_mpdris2_bus() -> bool {
        let Ok(conn) = Connection::new_session() else {
            return false;
        };
        let proxy = conn.with_proxy("org.freedesktop.DBus", "/org/freedesktop/DBus", Duration::from_millis(500));
        let res: Result<(bool,), _> = proxy.method_call(
            "org.freedesktop.DBus",
            "NameHasOwner",
            (MPDRIS2_BUS_NAME,),
        );
        res.map(|(has,)| has).unwrap_or(false)
    }

    pub fn should_publish(&self) -> bool {
        let backend = *self.backend.lock().unwrap();
        let mode = *self.override_mode.lock().unwrap();
        let present = self.mpdris2_present.load(Ordering::Relaxed);
        should_publish_mpris(backend, mode, present)
    }

    pub fn set_backend(&self, backend: ActivePlayerBackend) {
        if let Ok(mut g) = self.backend.lock() {
            *g = backend;
        }
    }

    pub fn set_override_mode(&self, mode: MprisOverrideMode) {
        if let Ok(mut g) = self.override_mode.lock() {
            *g = mode;
        }
    }

    /// Observe D-Bus `NameOwnerChanged` for `org.mpris.MediaPlayer2.mpd` dynamically on a background thread.
    pub fn start_name_owner_watcher<F>(&self, on_change: F)
    where
        F: Fn(bool) + Send + Sync + 'static,
    {
        let present_flag = Arc::clone(&self.mpdris2_present);
        let stop = Arc::clone(&self.stop_flag);
        std::thread::spawn(move || {
            let Ok(conn) = Connection::new_session() else {
                return;
            };
            let rule = format!(
                "type='signal',sender='org.freedesktop.DBus',interface='org.freedesktop.DBus',member='NameOwnerChanged',arg0='{MPDRIS2_BUS_NAME}'"
            );
            let _ = conn.add_match_no_cb(&rule);
            while !stop.load(Ordering::Relaxed) {
                let _ = conn.process(Duration::from_millis(400));
                if let Some(msg) = conn.channel().pop_message() {
                    if msg.member().as_deref() == Some("NameOwnerChanged") {
                        let (_name, _old_owner, new_owner): (
                            Option<String>,
                            Option<String>,
                            Option<String>,
                        ) = msg.get3();
                        if let Some(new_own) = new_owner {
                            let is_present = !new_own.is_empty();
                            present_flag.store(is_present, Ordering::Relaxed);
                            on_change(is_present);
                        }
                    }
                }
            }
        });
    }
}

impl Drop for MprisCoordinator {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_mpris_policy_for_mpdris2_and_manual_overrides() {
        // Native mode publishes unless ForceOff
        assert!(should_publish_mpris(ActivePlayerBackend::Native, MprisOverrideMode::Auto, true));
        assert!(!should_publish_mpris(ActivePlayerBackend::Native, MprisOverrideMode::ForceOff, false));

        // External MPD Auto dynamically flips based on NameOwnerChanged state
        assert!(!should_publish_mpris(ActivePlayerBackend::ExternalMpd, MprisOverrideMode::Auto, true));
        assert!(should_publish_mpris(ActivePlayerBackend::ExternalMpd, MprisOverrideMode::Auto, false));

        // Manual overrides resolve multi-MPD ambiguity
        assert!(should_publish_mpris(ActivePlayerBackend::ExternalMpd, MprisOverrideMode::ForceOn, true));
        assert!(!should_publish_mpris(ActivePlayerBackend::ExternalMpd, MprisOverrideMode::ForceOff, false));
    }
}
