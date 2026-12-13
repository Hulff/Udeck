# Udeck Tauri 2 Android Spike (`SPIKE-03`)

Minimal Tauri 2 Android Kotlin plugin scaffold validating:
1. `youtubedl-android` initialization, runtime update, and M4A download.
2. Media3 `MediaSessionService` holding the playback queue in a foreground service for lock-screen playback and media notification controls.
3. Android SAF (`ACTION_OPEN_DOCUMENT_TREE` + `DocumentsContract.moveDocument` + copy/delete fallback) for `.trash` and temp-staged `lofty` tag access.

## Host Prerequisites (Missing on Current Dev Machine)

- Java Development Kit (JDK 17)
- Android Studio / Android SDK (`ANDROID_HOME`) + NDK (`ANDROID_NDK_HOME`) + `adb`
- Rust Android targets: `rustup target add aarch64-linux-android armv7-linux-androideabi`
- Guard desktop-only Tauri plugins/tray in `apps/desktop/src-tauri/src/lib.rs` with `#[cfg(desktop)]`

## Build & Device Verification Checklist

1. `cd apps/desktop && pnpm tauri android init`
2. Wire `spikes/tauri-android-spike/android` as a Tauri Android plugin (`tauri-plugin-udeck-android`).
3. Build debug APK: `pnpm tauri android build --debug --apk`
4. Install on physical device/emulator: `adb install -r gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`
5. Verify on device:
   - [ ] Pick SAF folder (`Music/Udeck`) and persist URI permission.
   - [ ] Download 1 track via `youtubedl-android` into SAF folder.
   - [ ] Enqueue 2+ tracks in `PlaybackService`, lock screen for 2+ minutes, confirm audio continues and lock-screen notification skips tracks.
   - [ ] Move 1 track to `.trash` via `SafStorage.moveToTrash` and restore it.
