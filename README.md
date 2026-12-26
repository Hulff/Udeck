<div align="center">
  <img src="apps/desktop/public/logo_mint.svg" alt="Udeck logo" width="88" height="88" />
  <h1>Udeck</h1>
  <p><strong>Local-first, chat-first music library manager and player</strong> powered by a pure Rust core (<code>crates/udeck-core</code>) and standalone <strong>Tauri 2</strong> apps for <strong>Linux</strong>, <strong>Windows</strong>, and <strong>Android</strong> — licensed under <strong>GPL-3.0-or-later</strong>.</p>
  <p>
    <img src="docs/feature-banner.svg" alt="Udeck feature graphic" width="100%" />
  </p>
</div>

## Architecture

- **Core (`crates/udeck-core`):**
  - SQLite (`rusqlite`) with WAL mode, `busy_timeout`, transactional migrations, indexed queries, SQLite `fold_text` search, and persisted chat sessions & album source plans.
  - Atomic audio tagging & cover embedding (`lofty`), MusicBrainz metadata/album resolution & read-only library album analysis (`reqwest`), and multi-source online cover search (iTunes, Deezer, MusicBrainz/Cover Art Archive with SSRF protection & square cropping).
  - Deterministic intent parser, deduplication, title normalization, atomic `0600` YouTube cookies storage, reversible `.trash` with snapshot-backed undo, download job queue with cancellation/retry/orphan recovery, and ports (`Storage`, `Downloader`, `Player`, `LlmEngine`).
- **Desktop (`apps/desktop` + `apps/desktop/src-tauri`):**
  - Streaming native audio player via `symphonia` + `libopus` + `rodio` + `souvlaki` (MPRIS with media control callbacks on Linux, SMTC on Windows).
  - Linux D-Bus `NameOwnerChanged` coordination (`mpris_coordinator`) with manual MPRIS override (`auto` / `force_on` / `force_off`) and automatic Wayland + NVIDIA WebKitGTK fallback (`WEBKIT_DISABLE_DMABUF_RENDERER=1`).
  - Bundled `yt-dlp`, `ffmpeg`, `QuickJS`, and optional CPU `llama-server` (ephemeral port, idle unload, clean shutdown on exit, and SHA-256 verified on-demand `Qwen3-0.6B` GGUF download).
  - Packaging targets: Linux (`AppImage`, `.deb` with declared runtime dependencies, plus reference Arch Linux [`packaging/linux/PKGBUILD`](packaging/linux/PKGBUILD)) and Windows (`NSIS` with optional Authenticode signing).
- **Android (`crates/tauri-plugin-udeck-android`):**
  - Kotlin plugin bridging `SafStorage` (Scoped Storage / SAF with streaming `FileChannel` writes, durable crash-recovery journal, and trash restore/purge), `YtdlpDownloader` (`youtubedl-android` with native HLS download, cover embedding, foreground `DownloadService`, and `POST_NOTIFICATIONS` check), `YouTubeLoginActivity` (in-app WebView YouTube login with `CookieManager` sync/clear), and `Media3Player` (`PlaybackService` / `MediaSessionService` + `ExoPlayer` with persisted queue/position and lock-screen/Bluetooth controls).
  - Debug-only diagnostics (`UdeckDebugLog` / `UdeckDebug` logcat tag gated on `FLAG_DEBUGGABLE` and `cfg!(debug_assertions)`).
  - Local LLM disabled on Android (`NoopLlmEngine`; Quick/Hybrid controls hidden). Targets `minSdk = 26`, `targetSdk = 36`, `arm64-v8a` APK.

## Key Features

- **Library, Organization & Metadata:**
  - Real-time library scan progress card with incremental transactional `mtime` scans, 15s per-track watchdog, 5s heartbeat, skip-track, cancel, and per-file error resilience (without following symlinks).
  - **List, Albums, Artists, and Grid** views (virtualized on mobile with collapsible artist discographies, multi-artist compilation grouping, and canonical artist / VEVO normalization) plus facet filters (format including FLAC/OGG, status, genre, label, and year).
  - **MusicBrainz Integration:** Ranked track lookup (avoiding compilations, tunable search parameters, before/after diff preview) and album lookup/analysis (`Analisar álbum` read-only audit + `Baixar faltantes` handoff, edition switching, fuzzy Lucene fallback).
  - **Cover Pipeline:** 2-tier local cover cache (`256px` / `1000px`) served over versioned `udeck://cover/...` protocol, 60fps dwell-time `DeferredCover` loading, automatic letterbox square-crop detection, and dedicated multi-source cover search (`Alterar capa`) across iTunes, Deezer, and MusicBrainz/Cover Art Archive.
  - **Editing & Cleanup:** Isolated mobile editing screens (tags, classification with genre/label suggestions, cover replacement), single-track and batch title normalizer (`Organize` view), deduplication review (including OGG support), and reversible `.trash` with snapshot-backed undo.
- **Chat-First Downloads & Album Planning:**
  - Segmented chat composer (`Música` / `Álbum` / `Últimas`) with persisted SQLite chat sessions and Quick/Hybrid routing where local LLM is available.
  - Transactional **Album Source Plans:** inspect matched tracks, switch album editions, pick alternative YouTube sources per track, confirm batch downloads with album cover embedding, and retry failed tracks.
  - YouTube cookies support (desktop browser extraction and Android in-app `YouTubeLoginActivity`, self-healing retry on auth challenges) and in-app `yt-dlp` binary updates.
- **Mobile Player (`< 768px` / Android):**
  - Full-bleed rotating Picture-Disc with translucent grooves, center spindle, stationary specular sheen, and animated tonearm (auto-enlarged for single-track playback).
  - Track metadata header, favorite toggle, technical codec/bitrate/size strip, and expandable file details drawer.
  - Isolated tactile waveform scrubber (`Pointer Events` seek without re-rendering the disc or queue).
  - Virtualized 3D horizontal vinyl queue shelf with scroll-snap, touch drag-to-reorder, swipe-to-delete trash indicator, and `Atual` / `Consumir` / `Limpar` controls.
  - Fluid Focus Mode (`5s` idle timer or manual toggle) with dynamic geometry centering and `WakeShield` tap-to-wake.

## Development & Verification

```bash
# Rust workspace tests
cargo test -p udeck-core
cargo test -p tauri-plugin-udeck-android
cargo test -p udeck-desktop

# Frontend & contract checks
pnpm test:tokens
pnpm test:contracts
pnpm --filter @udeck/desktop test --minWorkers=1 --maxWorkers=2
pnpm --filter @udeck/desktop build
node scripts/fetch-desktop-bins.mjs --dry-run

# Root convenience script (core + tokens + contracts + desktop tests)
pnpm test:all
```

### Android Local Debug Build & Kotlin Tests

```bash
cd apps/desktop
ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}" \
NDK_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}/ndk/27.2.12479018" \
ANDROID_NDK_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}/ndk/27.2.12479018" \
npx --yes @tauri-apps/cli@2.13.1 android build --debug --apk --target aarch64

# Kotlin compile & Android plugin unit tests
cd src-tauri/gen/android
./gradlew :tauri-plugin-udeck-android:compileDebugKotlin :tauri-plugin-udeck-android:testDebugUnitTest --no-daemon

# Install & capture debug-only diagnostics
adb install -r app/build/outputs/apk/universal/debug/app-universal-debug.apk
adb logcat -v threadtime | grep -E "UdeckDebug|RustStdoutStderr|AndroidRuntime|ANR|chromium"
```

## Bundled Desktop Binaries & QuickJS

Desktop installers bundle platform-specific native binaries pinned with SHA-256 checksums and archive extraction guards in [`scripts/desktop-bins-manifest.json`](scripts/desktop-bins-manifest.json) under `apps/desktop/src-tauri/resources/bin/<platform>/` (`win-x64` or `linux-x64`):
- **QuickJS (`qjs` / `qjs.exe`):** `quickjs-ng/quickjs` `v0.19.0` (MIT).
- **yt-dlp (`yt-dlp` / `yt-dlp.exe`):** `yt-dlp/yt-dlp` `2026.12.12` (Unlicense).
- **FFmpeg (`ffmpeg` / `ffmpeg.exe`):** `BtbN/FFmpeg-Builds` `autobuild-2026-11-30-12-45` (`ffmpeg-n9.1`, GPL-3.0).
- **llama-server:** `ggml-org/llama.cpp` `b13526` CPU release (MIT), with optional SHA-256 verified `Qwen3-0.6B` (`Apache-2.0`) GGUF derivative.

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

## License

Udeck is free software under the **GNU General Public License v3.0 or later** ([`LICENSE`](LICENSE)). See [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md) for bundled binary, model, and runtime library licenses.
