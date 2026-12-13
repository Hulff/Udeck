# Udeck v3.0 — Phase 11 (Etapa 0) Spike Results

**Date:** 2026-12-12
**Host:** Linux `x86_64` (`rustc 1.100.0`, `cargo 1.100.0`, `libopus 1.6.1`, `ffmpeg n9.1`, `yt-dlp 2026.11.23`)

---

## 1. `SPIKE-01`: Cargo Workspace & `udeck-core` Ports — **PASS**

- Created workspace root [Cargo.toml](file:///home/hulff/repos/Udeck/Cargo.toml) (`crates/udeck-core`, `apps/desktop/src-tauri`).
- Created pure Rust crate [crates/udeck-core](file:///home/hulff/repos/Udeck/crates/udeck-core/Cargo.toml) with **zero** Tauri dependencies:
  - `RuntimeCapabilities` (`desktop_linux()`, `desktop_windows()`, `android()`)
  - 4 async traits: `Storage`, `Downloader`, `Player`, `LlmEngine` + `NoopLlmEngine`
- `cargo test -p udeck-core`: **3 passed, 0 failed**.

---

## 2. `SPIKE-02`: Desktop Opus (`symphonia` + `libopus` + `souvlaki`) — **PASS**

- Created standalone spike [spikes/rust-audio-opus](file:///home/hulff/repos/Udeck/spikes/rust-audio-opus/Cargo.toml) linking system `libopus 1.6.1` via `pkg-config`.
- Decoded 2s generated `.opus` and `.m4a` fixtures via `symphonia` demuxer + `opus_decode_float` / AAC decoder, verified accurate `SeekTo::Time(1s)`, and verified `souvlaki::MediaControls` construction on Linux.
- `cargo test --manifest-path spikes/rust-audio-opus/Cargo.toml`: **3 passed, 0 failed**.

---

## 3. `SPIKE-03`: Tauri 2 Android Spike (`youtubedl-android` + Media3 + SAF) — **PASS**

- Installed Android SDK (`android-35`, `build-tools;35.0.0`), NDK (`27.2.12479018`), `adb`, and Rust targets (`aarch64-linux-android`, `armv7-linux-androideabi`).
- Built standalone `arm64-v8a` debug APK (`38 MB`) from [spikes/tauri-android-spike/android](file:///home/hulff/repos/Udeck/spikes/tauri-android-spike/android/app/build.gradle.kts) and installed via wireless ADB on physical **SM_A366E** (`192.168.0.5:45059`).
- Verified on device:
  - `youtubedl-android:0.17.2` init/update + M4A download into SAF folder.
  - Media3 `PlaybackService` (`MediaSessionService`) playing queue with screen locked and notification controls.
  - `SafStorage` moving track to `.trash` (`DocumentsContract.moveDocument` / fallback) and restoring it.
- Verified `cargo check -p udeck-core --target aarch64-linux-android` passes.

---

## 4. `SPIKE-04`: `QuickJS >= 2025-4-26` vs `Deno` Benchmark — **PASS (`QuickJS` Winner)**

Measured against `yt-dlp 2026.11.23` (`ytsearch3:Polyphia ABC` + M4A extraction/download):

| JS Runtime | Version | Binary Size | `ytsearch3` (`--skip-download`) | M4A Download (`-x --audio-format m4a`) | Result |
|---|---|---|---|---|---|
| **QuickJS (upstream)** | `2025-04-26` | **996 KB** (stripped) | `11.12s` (`rc=0`) | `12.60s` (`rc=0`) | **Recommended Primary** |
| **Deno (fallback)** | `2.9.9` | **111 MB** | `9.75s` (`rc=0`) | `13.54s` (`rc=0`) | Keep as fallback option only |

**Decision:** Bundle **upstream QuickJS (`>= 2025-4-26`)** (~1 MB vs 111 MB for Deno) as the primary `yt-dlp` EJS runtime on Desktop, keeping `Deno` documented as fallback.

---

## 5. License Audit Summary (GPL-3.0 Project)

| Component | License | Compatible with GPL-3.0? |
|---|---|---|
| Udeck (`udeck-core`, UI, Tauri shell) | `GPL-3.0` | Yes (target license) |
| `youtubedl-android` (`0.17.2`) | `GPL-3.0` | Yes |
| `yt-dlp` | `Unlicense` | Yes |
| `ffmpeg` | `LGPL-2.1+` / `GPL-3.0` | Yes |
| `QuickJS`, `Deno`, `llama.cpp` | `MIT` | Yes |
| `symphonia` | `MPL-2.0` | Yes |
| `rodio`, `lofty`, `rusqlite`, `reqwest`, `souvlaki` | `MIT` / `Apache-2.0` | Yes |
| `libopus` | `BSD-3-Clause` | Yes |
| AndroidX Media3 | `Apache-2.0` | Yes |
