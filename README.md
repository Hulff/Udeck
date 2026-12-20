<div align="center">
  <img src="apps/desktop/public/logo_mint.svg" alt="Udeck logo" width="88" height="88" />
  <h1>Udeck</h1>
  <p><strong>Local-first, chat-first music library manager and player</strong> powered by a pure Rust core (<code>crates/udeck-core</code>) and standalone <strong>Tauri 2</strong> apps for <strong>Linux</strong>, <strong>Windows</strong>, and <strong>Android</strong> — licensed under <strong>GPL-3.0</strong>.</p>
  <p>
    <img src="docs/feature-banner.svg" alt="Udeck feature graphic" width="100%" />
  </p>
</div>

## Architecture

- **Core (`crates/udeck-core`):** Pure Rust library with SQLite (`rusqlite`), audio tagging & covers (`lofty`), MusicBrainz metadata/album resolution (`reqwest`), deterministic intent parser, deduplication, reversible `.trash`, download job queue, and ports (`Storage`, `Downloader`, `Player`, `LlmEngine`).
- **Desktop (`apps/desktop` + `apps/desktop/src-tauri`):**
  - Native audio player via `symphonia` + `libopus` + `rodio` + `souvlaki` (MPRIS on Linux, SMTC on Windows).
  - Optional external MPD mode on Linux (`LinuxMpdPlayer`) with dynamic D-Bus `NameOwnerChanged` coordination for `mpDris2`, manual MPRIS override (`auto` / `force_on` / `force_off`), and `.trash/.mpdignore`.
  - Bundled `yt-dlp`, `ffmpeg`, `QuickJS`, and optional CPU `llama-server` (with on-demand GGUF download).
- **Android (`crates/tauri-plugin-udeck-android`):**
  - Kotlin plugin bridging `SafStorage` (Scoped Storage / SAF), `YtdlpDownloader` (`youtubedl-android` with native HLS download & cover embedding + foreground `DownloadService`), and `Media3Player` (`MediaSessionService` + `ExoPlayer` for lock-screen & Bluetooth controls).
  - Debug-only diagnostics (`UdeckDebugLog` / `UdeckDebug` logcat tag gated on `FLAG_DEBUGGABLE` and `cfg!(debug_assertions)`).
  - LLM disabled in v1 (`NoopLlmEngine`).

## Key Features

- **Library & Metadata:**
  - Real-time library scan progress card with 15s per-track watchdog, 5s heartbeat, skip-track, and cancel controls.
  - List, Albums (with multi-artist compilation grouping), and Grid views plus facet filters (format, status, genre, label, and year).
  - MusicBrainz lookup for individual tracks and full albums with before/after diff preview and optional track title correction.
  - Local cover art caching (`udeck://cover/...`), automatic letterbox crop detection, automatic library indexing after downloads, and reversible `.trash` with history undo.
- **Mobile Player (`< 768px` / Android):**
  - Full-bleed rotating Picture-Disc (`252px` / `30dvh`) with translucent grooves, stationary specular sheen, and animated tonearm.
  - Track metadata header, favorite toggle, technical codec/bitrate/size strip, and expandable file details drawer.
  - Isolated tactile waveform scrubber (`Pointer Events` seek without re-rendering the disc or queue).
  - 3D horizontal vinyl queue shelf with scroll-snap, peeking cover vinyls, and `Atual` / `Consumir` / `Limpar` chips.
  - Fluid Focus Mode (`5s` idle timer or manual toggle) with dynamic geometry centering and `WakeShield` tap-to-wake.
- **Downloads:**
  - Chat-driven YouTube search & download via `yt-dlp` (native HLS on Android with cover embedding) and in-app `yt-dlp` binary updates.

## Development & Verification

```bash
# Rust core tests
cargo test -p udeck-core

# Frontend & contract checks
pnpm test:tokens
pnpm test:contracts
pnpm --filter @udeck/desktop test --minWorkers=1 --maxWorkers=2
pnpm --filter @udeck/desktop build
```

### Android Local Debug Build

```bash
cd apps/desktop
ANDROID_HOME=/home/hulff/Android/Sdk \
NDK_HOME=/home/hulff/Android/Sdk/ndk/26.1.10909125 \
ANDROID_NDK_HOME=/home/hulff/Android/Sdk/ndk/26.1.10909125 \
npx --yes @tauri-apps/cli@2 android build --debug --apk --target aarch64

# Install & capture debug-only diagnostics
adb install -r apps/desktop/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
adb logcat -v threadtime | grep -E "UdeckDebug|RustStdoutStderr|AndroidRuntime|ANR|chromium"
```

## Bundled Desktop Binaries & QuickJS

Desktop installers bundle platform-specific native binaries under `apps/desktop/src-tauri/resources/bin/<platform>/` (`win-x64` or `linux-x64`):
- **QuickJS (`qjs` / `qjs.exe`):** `quickjs-ng/quickjs` official prebuilt release (`qjs-windows-x86_64.exe` / `qjs-linux-x86_64`, MIT).
- **yt-dlp (`yt-dlp` / `yt-dlp.exe`):** `yt-dlp/yt-dlp` official release (Unlicense).
- **FFmpeg (`ffmpeg` / `ffmpeg.exe`):** `BtbN/FFmpeg-Builds` GPL build.
- **llama-server:** `ggml-org/llama.cpp` CPU release (MIT).

Before executing any bundled binary, `udeck-core` verifies file existence, minimum size, and executable header (`MZ` on Windows, `\x7fELF` on Linux).

### Troubleshooting `qjs.exe` on Windows
If Windows reports *"Aplicação de 16 Bits Não Suportada"* or Udeck reports a corrupted binary:
```powershell
$f = "$env:LOCALAPPDATA\Udeck\resources\bin\win-x64\qjs.exe"
(Get-Item $f).Length         # should be > 100 KB
Format-Hex $f -Count 16      # valid PE starts with 4D 5A (MZ)
& $f -e "console.log(1)"     # should print 1
```
Re-run `node scripts/fetch-desktop-bins.mjs` and `node scripts/verify-desktop-bins.mjs` when building locally, or reinstall from the latest GitHub Release.

## Next Up / Known Items

- Prevent mobile player tap/click events from bleeding through to underlying library items.
- Add an **Artists** view mode alongside List, Albums, and Grid.
- Polish library filter controls and review/fix the Duplicates tab.

## License

Udeck is free software under the **GNU General Public License v3.0** (`LICENSE`). See `THIRD_PARTY_LICENSES.md` for bundled binary licenses.
