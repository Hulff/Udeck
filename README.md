# Udeck

Local-first music utility for **Desktop (Windows/Linux)** and **Android** (no backend, offline library/LLM, safe `.trash` with 30-day undo).

> **Golden rule:** deterministic code measures and executes; the optional local LLM only classifies, formats, and explains; the user always confirms before files change.

Specifications:
- Architecture & flows: [`Udeck v1.1.md`](./Udeck%20v1.1.md)
- UI & design tokens: [`DESIGN.md`](./DESIGN.md)
- Phased roadmap & Phase 0 sign-off: [`PLAN.md`](./PLAN.md)
- Phase 0 benchmark report: [`benchmarks/REPORT.md`](./benchmarks/REPORT.md)

## Monorepo Layout

```text
Udeck/
├── packages/
│   ├── contracts/           # Zod + TS schemas, UdeckEngine interface, shared parity fixtures
│   ├── tokens/              # Canonical design tokens + Tailwind v4 & NativeWind v4 adapters
│   └── llm-assets/          # GBNF grammars, JSON Schemas, /no_think prompts (target_ctx=768)
├── core/
│   └── python-api/          # FastAPI + sse-starlette, yt-dlp, ffprobe, mutagen, Chromaprint, SQLite
├── apps/
│   ├── desktop/             # Tauri 2 + React + Vite + shadcn/ui + Tailwind v4 (Phase 2)
│   └── android/             # Expo Dev Build + RN Reusables + NativeWind v4 (Phase 3)
├── benchmarks/              # Phase 0 datasets (20/30/60), baseline rules, llama-server runner
├── spikes/
│   └── android-youtubedl/   # Validated Phase 0.4 Expo Dev Build (youtubedl-android + SAF .trash)
└── legacy/
    └── termux-cli/          # Original Termux Python prototype
```

## Status

- **Phase 0 (Validation & Spike):** `PASS`
  - Qwen3 `0.6B` / `1.7B` `Q4_K_M` passed `>= +10 pp` intent accuracy (`78.3%` / `85.0%` vs. `68.3%` rules) and `< 2 s` route latency (`p95` `821 ms` / `1792 ms`), locking `target_ctx = 768` and `2.0x` RAM guard.
  - Android `youtubedl-android` (`0.18.1`) + `ffmpeg` + SAF `DocumentsContract.moveDocument` verified on physical device.
- **v1.0 (Desktop Linux Local App):** Complete. `apps/desktop` runs as a local loopback browser UI backed by the FastAPI/SQLite/MPD Python core (`core/python-api`), with deterministic intent parsing, MusicBrainz album/latest discovery, batch downloads, library faceted search, duplicate detection, and reversible `.trash` deletion.
- **v1.1 (Local LLM Runtime & CI/CD):** Complete. Adds reproducible `core/python-api` packaging (`pyproject.toml`), GitHub Actions CI/Release workflows, backend-managed loopback `llama-server` lifecycle (lazy start + idle-unload), resumable SHA-256 GGUF downloader, and optional local LLM controls in Desktop Settings.
- **v2.0 (Native Desktop Tauri 2 Linux + Windows & Dual-Mode MPD):** Complete. Adds the Tauri 2 native host shell (`apps/desktop/src-tauri`) with Python API sidecar supervision and system tray, Windows backend compatibility, PyInstaller sidecar bundler (`scripts/build-sidecar.py`), dual-mode MPD (external user MPD vs Udeck-managed internal MPD), and Multi-OS Linux/Windows CI & Release workflows.
- **Deferred to v2.1:** Android port (`apps/android`) and MPD playlists/ReplayGain/hotkeys.

## Setup & Tests

### Prerequisites
- Node.js `>= 22`, `pnpm` (`12.x`)
- Python `>= 3.12`
- `ffmpeg` / `ffprobe` (optional `fpcalc` for desktop Chromaprint audio fingerprinting, `llama-server` for local LLM)

### Install & Verify All Suites

```bash
pnpm install
python3 -m venv core/python-api/.venv
core/python-api/.venv/bin/pip install -r core/python-api/requirements.txt

pnpm test:all
```

Individual suites:
- `pnpm test:phase0` — Phase 0 datasets, GBNF/prompt checks, and baseline rules (`10` tests)
- `pnpm test:tokens` — `@udeck/tokens` parity across JSON, Tailwind v4 CSS, and NativeWind preset (`3` tests)
- `pnpm test:contracts` — `@udeck/contracts` `tsc --noEmit` + Vitest parity fixtures (`4` tests)
- `pnpm test:python` — `core/python-api` tests (library, duplicates, `.trash`/undo/purge, SSE, albums, intent & batch downloads)
- `pnpm lint:python` — `ruff check core/python-api` (pyflakes/unused names/imports)
- `pnpm --filter @udeck/desktop build` — TypeScript check + Vite/Tailwind v4 desktop bundle

### Run Locally

```bash
pnpm dev:local
```

### MPD Mode (External vs Managed)

Udeck supports two MPD playback modes, switchable in Desktop Settings (`MPD externo (do usuário)` vs `MPD interno (gerenciado pelo Udeck)`):
- **External (`external`):** Connects to the user's running MPD service (default on Linux when the user MPD socket exists, e.g. `systemctl --user status mpd.service`).
- **Managed (`managed`):** Spawns a private `mpd --no-daemon` process with a generated loopback-only `mpd.conf` under `data_dir/mpd` (PipeWire output on Linux, WASAPI on Windows, `auto_update "yes"`). Override the binary path with `UDECK_MPD_BIN` if `mpd` is not on `PATH`.

### Native Desktop Build (Tauri 2)

Native bundles (`AppImage`/`deb` on Linux, `nsis` on Windows) live in `apps/desktop/src-tauri` and ship with the PyInstaller-bundled Python API sidecar.

Prerequisites:
- Rust toolchain (`cargo`, `rustc`)
- On Linux: `webkit2gtk-4.1` system libraries (e.g. `webkit2gtk-4.1` on Arch Linux, or `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf` on Debian/Ubuntu)
- `pyinstaller` installed in `core/python-api/.venv` when packaging the standalone sidecar

```bash
# 1. Bundle the Python API sidecar into apps/desktop/src-tauri/binaries/
core/python-api/.venv/bin/python scripts/build-sidecar.py
# (or inspect the resolved target triple and command without building)
python3 scripts/build-sidecar.py --dry-run

# 2. Build the native Tauri 2 bundle
pnpm --filter @udeck/desktop tauri:build
```

### Run Local Python API Sidecar

```bash
core/python-api/.venv/bin/python -m udeck_api --port 0
```

Environment variables (`UDECK_*`):
- `UDECK_MUSICBRAINZ_USER_AGENT` — identified User-Agent sent to MusicBrainz WS v2 (`Udeck/1.1 (...)`)
- `UDECK_MUSICBRAINZ_CACHE_TTL_SEC` — SQLite cache TTL for MusicBrainz lookups (default `604800` / 7 days)
- `UDECK_BATCH_CONCURRENCY` — concurrent workers for album/latest batches (default `2`)
- `UDECK_DIAGNOSTIC_INTENT_LOG` — enable (`1`) local logging of intent fallthrough / manual corrections for `scripts/intent_fallthrough_report.py`
- `UDECK_LLM_INTENT_ENABLED` — enable (`1`) optional local LLM intent interpretation fallback on desktop when rules do not match and input is not a plain track search (default off; also persisted via `POST /api/llm/settings` and the Desktop Settings toggle)
- `UDECK_ALBUM_FUZZY_THRESHOLD` — minimum normalized title similarity threshold for MusicBrainz artist release-group matching (default `70.0`)

Optional YouTube cookies & JS runtime for `yt-dlp` (if YouTube requests bot verification or JS challenge solving):
- `UDECK_YTDLP_COOKIES_FROM_BROWSER` — browser name and optional profile (e.g. `firefox` or `firefox:default`)
- `UDECK_YTDLP_COOKIES_FILE` — path to a Netscape-format `cookies.txt` file (takes priority over `UDECK_YTDLP_COOKIES_FROM_BROWSER`)
- `UDECK_YTDLP_JS_RUNTIME` — JS runtime for `yt-dlp[default]` (e.g. `deno`, `deno:/usr/bin/deno`, or `node`; uses `yt-dlp` default when unset)

### Library Endpoint (`GET /api/library`)
- Query parameters: `q`, repeated `artists`, `albums`, `formats` (`m4a` | `opus` | `mp3`), `status` (`all` | `present` | `duplicates` | `missing` | `incomplete_tags`), `added_from`, `added_to`, `duration_min`, `duration_max`, `sort` (`recent` | `title` | `artist` | `album` | `duration` | `size`), `order` (`asc` | `desc`), `limit` (`1..500`), `cursor`, and `include_facets=true`.
- When structured params or `include_facets=true` are passed, returns `{ items, filtered_count, total_count, total_duration_sec, next_cursor, facets }` with `status=missing` excluded from default results and counters unless `status=missing` is selected.
