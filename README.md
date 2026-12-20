# Udeck

Local-first, chat-first music library manager and player powered by a pure Rust core (`crates/udeck-core`) and standalone **Tauri 2** apps for **Linux**, **Windows**, and **Android** — licensed under **GPL-3.0**.

## Architecture

- **Core (`crates/udeck-core`):** Pure Rust library with SQLite (`rusqlite`), audio tagging & covers (`lofty`), MusicBrainz metadata/album resolution (`reqwest`), deterministic intent parser, deduplication, reversible `.trash`, download job queue, and ports (`Storage`, `Downloader`, `Player`, `LlmEngine`).
- **Desktop (`apps/desktop` + `apps/desktop/src-tauri`):**
  - Native audio player via `symphonia` + `libopus` + `rodio` + `souvlaki` (MPRIS on Linux, SMTC on Windows).
  - Optional external MPD mode on Linux (`LinuxMpdPlayer`) with dynamic D-Bus `NameOwnerChanged` coordination for `mpDris2`, manual MPRIS override (`auto` / `force_on` / `force_off`), and `.trash/.mpdignore`.
  - Bundled `yt-dlp`, `ffmpeg`, `QuickJS`, and optional CPU `llama-server` (with on-demand GGUF download).
- **Android (`crates/tauri-plugin-udeck-android`):**
  - Kotlin plugin bridging `SafStorage` (Scoped Storage / SAF), `YtdlpDownloader` (`youtubedl-android` + foreground `DownloadService`), and `Media3Player` (`MediaSessionService` + `ExoPlayer` for lock-screen & Bluetooth controls).
  - LLM disabled in v1 (`NoopLlmEngine`).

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

## License

Udeck is free software under the **GNU General Public License v3.0** (`LICENSE`). See `THIRD_PARTY_LICENSES.md` for bundled binary licenses.
