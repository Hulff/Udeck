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

## License

Udeck is free software under the **GNU General Public License v3.0** (`LICENSE`). See `THIRD_PARTY_LICENSES.md` for bundled binary licenses.
