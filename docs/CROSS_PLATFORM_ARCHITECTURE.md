# Udeck v3.0 — Standalone Cross-Platform Architecture

Udeck v3.0 ships **standalone** apps on **Linux**, **Windows**, and **Android** sharing the same React chat-first UI (`apps/desktop`) and pure Rust domain core (`crates/udeck-core`). There is no Python sidecar, no FastAPI HTTP server, no managed MPD, and no Companion/LAN sync mode.

## Layering

```
apps/desktop (React + TypeScript, reads RuntimeCapabilities)
        │  Tauri 2 IPC (invoke / emit / udeck:// protocol)
apps/desktop/src-tauri (thin host + Android adapters)
        │
crates/udeck-core (pure Rust, zero Tauri deps)
  db · scanner · tags · covers · rules · duplicates · trash · plans · intent · albums · jobs
        │
  Ports: Storage · Downloader · Player · LlmEngine
```

## Target Implementations

| Port / Feature | Linux | Windows | Android |
|---|---|---|---|
| **Storage** | `FsStorage` | `FsStorage` | `AndroidSafStorage` (`SafStorage.kt` / SAF) |
| **Downloader** | `DesktopYtdlpDownloader` (`yt-dlp` + `ffmpeg` + `QuickJS`) | `DesktopYtdlpDownloader` (`CREATE_NO_WINDOW`) | `AndroidYtdlpDownloader` (`youtubedl-android` + `DownloadService.kt`) |
| **Player** | `DesktopAudioPlayer` (`symphonia` + `libopus` + `rodio` + `souvlaki` MPRIS) + optional `LinuxMpdPlayer` | `DesktopAudioPlayer` (`symphonia` + `libopus` + `rodio` + `souvlaki` SMTC) | `AndroidMedia3Player` (`MediaSessionService` + `ExoPlayer`) |
| **LLM** | Optional CPU `llama-server` (`DesktopLlamaEngine`) | Optional CPU `llama-server` (`DesktopLlamaEngine`) | Disabled (`NoopLlmEngine`) |
| **Capabilities** | `llm: true`, `externalMpd: true`, `mprisOverride: true`, `folderPicker: "native"` | `llm: true`, `externalMpd: false`, `mprisOverride: false`, `folderPicker: "native"` | `llm: false`, `externalMpd: false`, `mprisOverride: false`, `folderPicker: "saf"` |
