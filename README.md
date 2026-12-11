# Udeck

Local-first music utility for **Desktop (Linux / Windows)** and **Android** (no cloud backend, offline SQLite library & optional local LLM, safe `.trash` with 30-day undo).

> **Golden rule:** deterministic code measures and executes; the optional local LLM only classifies, formats, and explains; the user always confirms a Plan Card before downloads or file mutations run.

Specifications:
- Architecture & flows: [`Udeck v1.1.md`](./Udeck%20v1.1.md)
- UI & design tokens: [`DESIGN.md`](./DESIGN.md)
- Phased roadmap & Phase 0 sign-off: [`PLAN.md`](./PLAN.md)
- Phase 0 benchmark report: [`benchmarks/REPORT.md`](./benchmarks/REPORT.md)

## Status

- **Phase 0 (Validation & Spike):** `PASS` — Qwen3 `0.6B`/`1.7B` `Q4_K_M` passed `>= +10 pp` intent accuracy (`78.3%`/`85.0%` vs `68.3%` rules) and `< 2 s` route latency (`p95` `821 ms`/`1792 ms`), locking `target_ctx = 768` and `2.0x` RAM guard; Android `youtubedl-android` (`0.18.1`) + `ffmpeg` + SAF `DocumentsContract.moveDocument` verified on physical device.
- **Phase 1 (Intent contract & eval parity):** `COMPLETE` — GBNF count/kind now agrees with schema and Python; production and eval share request construction; longest album prompt measures `350` tokens, with runtime context `1024` and `384` output tokens reserved. Album intent now uses empty-think in production and eval by default; no-flag local 90-case eval scored `90.0%` exact, `98.9%` intent accuracy, and zero invalid outputs. Four pre-existing full-suite failures are itemized in `.planning/quick/20261210-llm-contract-alignment/SUMMARY.md`.
- **v1.0 (Desktop Local App):** Complete — loopback FastAPI/SQLite core + React/Vite/Tailwind v4 UI with deterministic intent parsing, MusicBrainz album/latest discovery, batch downloads, faceted library queries, duplicate detection, and reversible `.trash`.
- **v1.1 (Local LLM Runtime & CI/CD):** Complete — `pyproject.toml` packaging, backend-managed loopback `llama-server` (lazy start + idle-unload), resumable SHA-256 GGUF downloader, and optional LLM controls in Desktop Settings.
- **v2.0 (Native Desktop Tauri 2 Linux + Windows & Dual-Mode MPD):** Complete — Tauri 2 native host shell (`apps/desktop/src-tauri`) with Python sidecar supervisor and tray, Windows compatibility, PyInstaller sidecar bundler (`scripts/build-sidecar.py`), dual-mode MPD (`external` vs `managed`), and Multi-OS Linux/Windows CI & Release workflows.
- **Deferred to v2.1:** Android app (`apps/android/`, not yet created; validated via `spikes/android-youtubedl/`) and MPD playlists/ReplayGain/hotkeys.

## Implemented Features & How They Work

### Conversational Chat & Intent Routing
- **Three-stage intent pipeline (`POST /api/intent/parse`):** Evaluates pinned/unpinned mode chips (`track`, `album`, `latest`), then deterministic pt-BR/EN rules (`udeck_api/intent.py`) for track searches, album downloads, artist latest releases, and in-plan selection edits (`include`/`exclude`/`range`), and only falls back to the gated local LLM (`album_intent` task, off by default via `UDECK_LLM_INTENT_ENABLED` / `POST /api/llm/settings`) when input is not a plain track search (`is_plausible_plain_track_search`).
- **Propose & Confirm:** Downloads, cleanup, duplicate resolutions, cover backfill, and trash moves always create a single-use confirmed plan (`create_plan` / `consume_confirmed_plan` in `udeck_api/security.py`) and render a Plan Card before any file mutation executes.
- **Thread persistence & diagnostics:** Active/archived chat threads persist in SQLite (`GET/PUT/DELETE /api/chat/thread`, `POST /api/chat/thread/archive`), and optional intent fallthrough corrections are logged via `POST /api/intent/diagnostic/{diag_id}`.

### MusicBrainz Discovery & Batch Downloads
- **MusicBrainz WS v2 resolver (`udeck_api/albums.py`):** Resolves albums (`GET /api/albums/search`, `GET /api/albums/{release_group_id}/tracks`) and artist latest releases (`GET /api/artists/search`, `GET /api/artists/{artist_id}/latest`) with strict `1 req/s` rate limiting, retry backoff, artist and recording alias search, fuzzy matching thresholds, and SQLite `album_cache` (7-day default TTL). User spelling stays in search queries; comparisons fold case and accents only.
- **Batch execution & Download Review (`needs_review`):** `POST /api/albums/plan` -> `POST /api/albums/confirm` queues concurrent `yt-dlp` + `ffmpeg` jobs (`JobManager` in `udeck_api/jobs.py`, SSE updates on `/api/downloads/events`) with batch `cancel` (`POST /api/batches/{batch_id}/cancel`) and `retry` (`POST /api/batches/{batch_id}/retry`). Ambiguous, duration-mismatched, or already-owned YouTube matches pause in `needs_review` using opaque TTL candidate tokens (`CandidateSourceStore`) and resolve in-chat via `ReviewJobCard` -> `POST /api/jobs/{job_id}/resolve` (`pick`, `refine`, `retry`, `skip`, `keep_existing`, `download_anyway`).

### Local Library, Tag Editing & Covers
- **Indexed library & faceted queries (`GET /api/library`):** Indexes local `m4a`, `opus`, `mp3` (plus `ogg`, `flac`, `wav`, `alac`, `aac`) audio via `ffprobe` + `mutagen` (`udeck_api/scanner.py`, `udeck_api/media.py`), reconciling disk additions/removals without dropping missing rows (`POST /api/library/scan`, `POST /api/library/refresh`). `udeck_api/library_query.py` provides faceted filtering, sorting, and cursor pagination.
- **Tag editing:** `TrackTagEditorDrawer` supports single-track and bulk metadata editing (validated with `@udeck/contracts` and gated by a Plan Card for bulk updates); backend `write_track_tags` (`udeck_api/trash.py`) writes tags via `mutagen`, updates SQLite, bumps file `mtime` by `+2s` for MPD change detection, and records a reversible `write_tags` activity entry.
- **Embedded covers (`udeck_api/covers.py`):** Extracts transient YouTube thumbnails from valid YouTube URLs only in memory (`video_id` cleared in `finally` — zero YouTube source URL/ID persistence in SQLite or audio tags), optionally square-crops JPEGs with `ffmpeg`/`Pillow`, and embeds covers during download or batch backfill (`POST /api/tracks/covers/plan` -> `POST /api/tracks/covers/execute`, `GET/POST /api/settings/covers`). Embedded art is served at `GET /api/tracks/{track_id}/cover` (and `GET /api/player/cover/{track_id}`).

### Duplicate Detection & Reversible `.trash`
- **Deterministic scoring (`udeck_api/scanner.py`, `udeck_api/rules.py`):** Groups duplicate candidates using Chromaprint (`fpcalc`) audio fingerprints when available plus normalized title/duration rules (`clean_title_noise`, `detect_is_live`, codec family/bitrate tiers) and ranks winner vs discard candidates (`GET /api/duplicates`, `POST /api/duplicates/{group_id}/verdict`).
- **Plan-confirmed `.trash` & Activity Undo (`udeck_api/trash.py`):** Deletions (`POST /api/duplicates/plan` -> `/api/duplicates/apply`, `POST /api/cleanup/plan` -> `/api/cleanup/execute`, `POST /api/tracks/trash/plan` -> `/api/tracks/trash/execute`) move files to `music_dir/.trash` with 30-day retention, startup auto-purge (`purge_expired_trash` + `POST /api/activity/purge`), and one-click undo (`GET /api/activity`, `POST /api/activity/undo`) across `move_to_trash`, `cleanup`, `rename`, `write_tags`, and `embed_covers`.

### Dual-Mode MPD Playback
- **External vs Managed MPD (`udeck_api/playback.py`, `udeck_api/mpd_client.py`, `udeck_api/mpd_managed.py`):** Connects to the user's external MPD (`external`) or spawns a private loopback `mpd --no-daemon` instance (`managed`) with generated `mpd.conf` under `data_dir/mpd` (Unix socket + PipeWire on Linux; `127.0.0.1` ephemeral TCP port + WASAPI on Windows; `auto_update "yes"`). Settings are validated loopback-only and configurable via `GET/POST/PATCH /api/player/settings` and `POST /api/player/test`.
- **Controls & live SSE sync:** Supports `/api/player/*` (and `/player/*`) routes for `play`, `enqueue` (`end`/`next`), `pause`, `resume`, `next`, `prev`, `seek`, `volume`, `options` (`repeat`/`random`/`consume`), queue reorder/remove/clear, `cover/{track_id}`, and live state streaming via SSE (`/api/player/events`).

### Optional Local LLM Runtime
- **Managed `llama-server` (`udeck_api/llm_runtime.py`):** Starts a loopback `llama-server` subprocess lazily on demand with `target_ctx = 1024`, idle-unload timer (`UDECK_LLM_IDLE_UNLOAD_SEC`, default `300s`), `2.0x` free-RAM guard (`platform_utils.get_free_ram_mb`), and GBNF/JSON-Schema constrained outputs (`packages/llm-assets`) for `parse_query`, `chat_router`, `album_intent`, and `duplicate_verdict`.
- **Model management & settings:** Exposes `GET /api/llm/status`, `POST /api/llm/settings`, `POST /api/llm/unload`, `POST /api/llm/download` (resumable HTTP range + SHA-256 check), `POST /api/llm/download/cancel`, and `DELETE /api/llm/model`, wired to `LlmSettingsSection` in Desktop Settings. Udeck stays 100% functional with LLM disabled.

### Native Desktop App (Tauri 2 Linux + Windows)
- **Rust host & sidecar supervisor (`apps/desktop/src-tauri`):** `lib.rs` and `sidecar.rs` spawn the `udeck-api` PyInstaller sidecar with an ephemeral bearer token and `UDECK_READY_LINE=1`, validate the loopback `UDECK_READY` stdout handshake, expose `get_api_connection` to the WebView, manage the system tray (`Abrir Udeck` / `Sair`), and terminate the child cleanly on exit.
- **Frontend bridge & local security:** `apps/desktop/src/lib/tauriBridge.ts` fetches the loopback URL + bearer token in Tauri mode (`httpEngine.ts`), while `LocalSecurityMiddleware` (`udeck_api/security.py`) enforces bearer auth, loopback `Host` checks (anti-DNS-rebinding), and strict origin allowlists.
- **Cross-platform bundling & CI/Release:** `scripts/build-sidecar.py` detects the Rust target triple, bundles `udeck_api` + `packages/llm-assets` via PyInstaller (`--smoke-test` verifies `UDECK_READY` + `/health`), and `.github/workflows/ci.yml` + `release.yml` gate and build Linux (`AppImage`/`deb`) and Windows (`nsis`) releases.

## Modules & Architecture

```text
Udeck/
├── packages/
│   ├── contracts/                 # Zod + TS schemas, UdeckEngine interface, parity fixtures
│   ├── tokens/                    # Canonical design tokens + Tailwind v4 & NativeWind v4 presets
│   └── llm-assets/                # GBNF grammars, JSON Schemas, /no_think prompts (target_ctx=1024)
├── core/
│   └── python-api/
│       ├── pyproject.toml         # udeck-api package metadata & dev extras (ruff, pytest)
│       ├── scripts/               # intent_fallthrough_report.py diagnostic CLI
│       ├── tests/                 # 139 pytest tests
│       └── udeck_api/             # FastAPI sidecar package:
│           ├── __main__.py        # CLI / PyInstaller entry point + UDECK_READY handshake
│           ├── main.py            # App factory, middleware, HTTP & SSE routes
│           ├── config.py          # AppConfig & UDECK_* env var resolution
│           ├── db.py              # SQLite WAL persistence (tracks, jobs, activity, cache, chat)
│           ├── intent.py          # Mode + deterministic rule intent classifier + LLM fallback gate
│           ├── rules.py           # Normalization, noise/live detection, duplicate tier scoring
│           ├── albums.py          # MusicBrainz WS v2 client, 1 req/s limiter, SQLite cache
│           ├── jobs.py            # Async DownloadJob / batch manager, needs_review, SSE events
│           ├── media.py           # yt-dlp search/download, ffprobe, fpcalc Chromaprint
│           ├── covers.py          # Transient YouTube cover fetch, square-crop JPEG, mutagen embed
│           ├── library_query.py   # Faceted search, filters, sorting, cursor pagination
│           ├── scanner.py         # Library disk reconciliation & duplicate group builder
│           ├── trash.py           # .trash moves, tag/rename edits, 30-day purge, activity undo
│           ├── playback.py        # PlaybackService state machine, queue, SSE, MPD sync
│           ├── mpd_client.py      # Async MPD protocol client (Unix socket & loopback TCP)
│           ├── mpd_managed.py     # Private loopback mpd.conf generator & subprocess manager
│           ├── llm_runtime.py     # Lazy llama-server lifecycle, RAM guard, resumable GGUF download
│           ├── platform_utils.py  # Linux/Windows subprocess flags, socket checks, RAM probing
│           └── security.py        # LocalSecurityMiddleware + single-use plan confirmation store
├── apps/
│   └── desktop/
│       ├── scripts/dev-local.mjs  # Local browser dev launcher (API sidecar + Vite)
│       ├── src/                   # React 19 + Vite + Tailwind v4 UI, httpEngine, tauriBridge
│       ├── src-tauri/             # Tauri 2 Rust host (lib.rs, main.rs, sidecar.rs, tauri.conf.json)
│       └── tests/                 # 93 Vitest + Testing Library tests
├── scripts/
│   └── build-sidecar.py           # Cross-platform PyInstaller sidecar bundler (--dry-run, --smoke-test)
├── benchmarks/                    # Phase 0 datasets (20/30/60), baseline rules, llama-server runner
├── spikes/
│   ├── android-youtubedl/         # Validated Expo Dev Build spike (youtubedl-android + SAF .trash)
│   └── mpd-playback/              # MPD protocol & playback spike
├── legacy/
│   └── termux-cli/                # Original Termux Python prototype
└── .github/workflows/
    ├── ci.yml                     # Linux & Windows lint, tests, frontend build, sidecar dry-run, cargo test
    └── release.yml                # Tag-triggered Linux (AppImage/deb) & Windows (nsis) Tauri releases
```

> **Note:** `apps/android/` is deferred to v2.1 and does not exist yet; Android download/SAF `.trash` viability was validated in `spikes/android-youtubedl/`.

## Setup, Tests & Build

### Prerequisites
- Node.js `>= 22`, `pnpm` (`12.x`)
- Python `>= 3.12`
- `ffmpeg` / `ffprobe` (optional: `fpcalc` for Chromaprint fingerprinting, `mpd` for playback, `llama-server` for local LLM)

### Install & Verify All Suites

Linux / macOS:
```bash
pnpm install
python3 -m venv core/python-api/.venv
core/python-api/.venv/bin/pip install -e "core/python-api[dev]"

pnpm test:all
```

Windows (Git Bash):
```bash
pnpm install
python -m venv core/python-api/.venv
core/python-api/.venv/Scripts/python.exe -m pip install -e "core/python-api[dev]"
```

| Command | Scope | Verified Count |
| --- | --- | --- |
| `pnpm test:phase0` | Phase 0 datasets, GBNF/prompt checks, baseline rules | `10` tests (`unittest`) |
| `pnpm test:tokens` | `@udeck/tokens` parity across JSON, Tailwind v4 CSS, NativeWind | `3` tests (`node --test`) |
| `pnpm test:contracts` | `@udeck/contracts` `tsc --noEmit` + parity fixtures | `17` tests (`vitest`) |
| `pnpm test:desktop` | `@udeck/desktop` UI, state, playback, review, bridge | `93` tests (`vitest`) |
| `pnpm test:python` | `core/python-api` library, albums, intent, covers, trash, MPD, LLM, Windows compat | `139` tests (`pytest`) |
| `pnpm lint:python` | `ruff check core/python-api` | lint gate |
| `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` | Rust sidecar supervisor unit tests (requires `webkit2gtk-4.1` on Linux) | Rust unit tests |
| `pnpm --filter @udeck/desktop build` | TypeScript check + Vite/Tailwind v4 production bundle | build gate |

### Run Locally (Browser Dev Mode)

```bash
pnpm dev:local
```

Or run the Python API sidecar directly:
```bash
core/python-api/.venv/bin/python -m udeck_api --port 0
```

### MPD Mode (External vs Managed)

Switchable in Desktop Settings (`MPD externo (do usuário)` vs `MPD interno (gerenciado pelo Udeck)`):
- **External (`external`):** Connects to the user's running MPD service (Linux default when user MPD socket exists, e.g. `~/.config/mpd/socket`).
- **Managed (`managed`):** Spawns a private `mpd --no-daemon` process with generated loopback-only `mpd.conf` under `data_dir/mpd` (PipeWire on Linux, WASAPI on Windows, `auto_update "yes"`). Override the binary path with `UDECK_MPD_BIN` if `mpd` is not on `PATH`.

### Native Desktop Build (Tauri 2)

Prerequisites:
- Rust toolchain (`cargo`, `rustc`)
- On Linux: `webkit2gtk-4.1` system libraries (e.g. `webkit2gtk-4.1` on Arch, or `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf` on Debian/Ubuntu)
- `pyinstaller` installed in `core/python-api/.venv`

```bash
# 1. Inspect resolved target triple and PyInstaller command without building
python3 scripts/build-sidecar.py --dry-run

# 2. Bundle the Python API sidecar into apps/desktop/src-tauri/binaries/ and smoke-test UDECK_READY + /health
core/python-api/.venv/bin/python scripts/build-sidecar.py --smoke-test

# 3. Build the native Tauri 2 bundle (AppImage/deb on Linux, nsis on Windows)
pnpm --filter @udeck/desktop tauri:build
```

### Environment Variables (`UDECK_*`)

- `UDECK_DATA_DIR`, `UDECK_MUSIC_DIR` — override SQLite/runtime directory (`~/.local/share/udeck`) and music library root (`~/Music/Udeck`)
- `UDECK_MPD_BIN`, `UDECK_MPD_MANAGED_DIR` — override managed `mpd` binary path and state directory (`data_dir/mpd`)
- `UDECK_LLAMA_SERVER_BIN`, `UDECK_LLM_URL`, `UDECK_LLM_PORT`, `UDECK_LLM_IDLE_UNLOAD_SEC` — configure local `llama-server` binary, URL/port (default `8080`), and idle-unload timeout (default `300s`)
- `UDECK_MODEL_DIR`, `UDECK_MODEL_NAME`, `UDECK_MODEL_FILE`, `UDECK_MODEL_URL`, `UDECK_MODEL_SHA256` — override GGUF storage directory (`~/.cache/udeck/models`), model ID, filename, download URL, and SHA-256
- `UDECK_LLM_INTENT_ENABLED` — enable (`1`) optional local LLM intent fallback when rules do not match and input is not a plain track search (default off; also persisted via `POST /api/llm/settings`)
- `UDECK_MUSICBRAINZ_USER_AGENT` — identified User-Agent sent to MusicBrainz WS v2 (`Udeck/1.1 (...)`)
- `UDECK_MUSICBRAINZ_CACHE_TTL_SEC` — SQLite cache TTL for MusicBrainz lookups (default `604800` / 7 days)
- `UDECK_ALBUM_FUZZY_THRESHOLD` — minimum normalized title similarity threshold for MusicBrainz artist release-group matching (default `70.0`)
- `UDECK_NAME_SUGGESTION_THRESHOLD` — MusicBrainz score needed to suggest a close artist or recording name (default `90.0`)
- `UDECK_BATCH_CONCURRENCY` — concurrent workers for album/latest batches (default `2`)
- `UDECK_SEARCH_RELEVANCE_THRESHOLD` — minimum relevance threshold for YouTube search matching (default `55.0`)
- `UDECK_DIAGNOSTIC_INTENT_LOG` — enable (`1`) local logging of intent fallthrough / manual corrections for `core/python-api/scripts/intent_fallthrough_report.py`
- `UDECK_CHAT_MAX_MESSAGES`, `UDECK_CHAT_RETENTION_DAYS` — persisted chat thread limits (default `200` messages, `30` days)
- `UDECK_ALLOWED_ORIGINS` — optional comma-separated extra loopback dev origins added to Tauri production origins
- `UDECK_YTDLP_COOKIES_FROM_BROWSER` — browser name and optional profile (e.g. `firefox` or `firefox:default`)
- `UDECK_YTDLP_COOKIES_FILE` — path to Netscape-format `cookies.txt` (takes priority over `UDECK_YTDLP_COOKIES_FROM_BROWSER`)
- `UDECK_YTDLP_JS_RUNTIME` — JS runtime for `yt-dlp[default]` (e.g. `deno`, `deno:/usr/bin/deno`, or `node`)

### Library Endpoint (`GET /api/library`)
- Query parameters: `q`, repeated `artists`, `albums`, `formats` (`m4a` | `opus` | `mp3`), `status` (`all` | `present` | `duplicates` | `missing` | `incomplete_tags`), `added_from`, `added_to`, `duration_min`, `duration_max`, `sort` (`recent` | `title` | `artist` | `album` | `duration` | `size`), `order` (`asc` | `desc`), `limit` (`1..500`), `cursor`, and `include_facets=true`.
- When structured params or `include_facets=true` are passed, returns `{ items, filtered_count, total_count, total_duration_sec, next_cursor, facets }` with `status=missing` excluded from default results and counters unless `status=missing` is selected; omitting structured params preserves the legacy array response.
