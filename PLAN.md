# Udeck Development Plan

Base specification: [`Udeck v1.1.md`](./Udeck%20v1.1.md)

## Locked Decisions

- **Execution order:** Phase 0 (validation & spike) -> Phase 1 (contracts & Python core) -> Phase 2 (Desktop MVP) -> Phase 3 (Android port).
- **Existing prototype:** Preserved in `legacy/termux-cli/` as reference.
- **Design tokens (`packages/tokens`):** Framework-agnostic TS/JSON tokens exporting a Tailwind v4 `@theme` CSS layer for Desktop and a Tailwind v3 / NativeWind v4 preset for Android.
- **Android distribution:** Sideload APK (personal / GitHub Releases).
- **Phase 0 LLM exit gate:** Minimum **+10 pp** semantic accuracy gain over deterministic rules, `< 2 s` route latency, real token budget verified (`512` -> bumped to `768`), and exact GGUF size / `2.0x` RAM threshold measured.

## Phase 0 Empirical Sign-Off (Measured)

- **Benchmark 0.3 (`PASS`):**
  - Rules baseline: `titles_20` **35.0%** (`7/20`), `duplicates_30` **100.0%** (`30/30`), `chat_60` **68.3%** (`41/60`).
  - `qwen3-0.6b-q4_k_m` (`378.3 MB` disk, `858.7 MB` peak RSS): `titles_20` **60.0%** (`+25.0 pp`), `chat_60` **78.3%** (`+10.0 pp`), `duplicates_30` `66.7%`, route p50/p95 **701.1 / 821.0 ms**.
  - `qwen3-1.7b-q4_k_m` (`1056.1 MB` disk, `2029.4 MB` peak RSS): `titles_20` **75.0%** (`+40.0 pp`), `chat_60` **85.0%** (`+16.7 pp`), `duplicates_30` `66.7%`, route p50/p95 **1608.1 / 1791.9 ms**.
- **Locked empirical parameters:** `target_ctx = 768` (`0` overflows vs. `30` over `512`), RAM guard **`>= 2.0x` GGUF size** (~`1.0 GB` for `0.6B`, ~`2.2 GB` for `1.7B`), deterministic `rule_winner_id` kept authoritative in Duplicate Review (`100.0%` vs. `66.7%` LLM), and strict output path-leak sanitizer enforced.
- **Android spike 0.4 (`PASS` on device `com.udeck.spike`):** `youtubedl-android` auto-update `496 ms` (`ALREADY_UP_TO_DATE`), passthrough M4A + metadata + cover embed (`exitCode: 0`, `26.7 s`), and SAF same-tree `.trash` move via `DocumentsContract.moveDocument` (`mode: "same_tree_move"`). Phase 3 build must also set `expo.useLegacyPackaging=true` and split ABIs (`arm64-v8a`).

## Repository Layout

```text
Udeck/
├── legacy/
│   └── termux-cli/          # Existing Termux prototype preserved for reference
├── packages/
│   ├── contracts/           # Zod + JSON schemas, UdeckEngine TS interface, shared parity fixtures
│   ├── tokens/              # Canonical design tokens + Tailwind v4 & NativeWind v4 adapters
│   └── llm-assets/          # Prompts (/no_think, 2 PT/EN few-shot), JSON Schemas, .gbnf grammars
├── benchmarks/              # Phase 0 datasets (20 titles, 30 dupe groups, 60 chat utterances) & runner
├── spikes/
│   └── android-youtubedl/   # Phase 0.4 Expo Dev Build spike (youtubedl-android + ffmpeg + SAF)
├── core/
│   └── python-api/          # FastAPI + sse-starlette, yt-dlp, ffmpeg/ffprobe, mutagen, Chromaprint, SQLite
└── apps/
    ├── desktop/             # Tauri 2 + React + Vite + shadcn/ui + Tailwind v4 + Zustand + TanStack Query
    └── android/             # Expo Dev Build + Expo Router + RN Reusables + NativeWind v4 + FlashList
```

## Phased Roadmap

### Phase 0 — Validation, Benchmarks & Android Spike
- **0.1 Monorepo bootstrap & legacy move:** Move prototype to `legacy/termux-cli/`, create workspace root, `PLAN.md`, and `.gitignore`.
- **0.2 Deterministic baseline & `packages/llm-assets`:**
  - `.gbnf` grammars anchored at `{` for `parse_query`, `chat_router`, and `duplicate_verdict` (no file paths emitted, max 3 actions).
  - Prompts with `/no_think`, `temperature: 0.1`, `max_tokens: 200`, 2 PT/EN few-shot examples, and prompt-injection framing.
  - Pure-Python deterministic baseline for query cleanup, all 10 chat intents, `is_live` detection, and duplicate winner/tier rules.
- **0.3 Benchmark harness (`benchmarks/`):**
  - Curate 20 messy titles, 30 duplicate groups (studio vs. live, transcoded 320 kbps MP3 traps, no-Chromaprint Android cases), and 60 chat utterances (10 intents + injection + `< 0.6` ambiguity).
  - Compare Rules-only vs. Qwen3 0.6B Q4_K_M vs. Qwen3 1.7B Q4_K_M via `llama-server`.
  - Exit criteria: >= +10 pp accuracy over rules, `< 2 s` route latency, verified context token count & `1.5x` RAM guard.
- **0.4 `youtubedl-android` + SAF spike (`spikes/android-youtubedl/`):**
  - Minimal Expo Dev Build validating `youtubedl-android` auto-update, m4a download + ffmpeg cover/tag embedding, and SAF (`DocumentFile`) same-tree `.trash` move + cross-volume copy/delete logging.

### Phase 1 — Shared Contracts & Python Core
- **1.1 `packages/contracts`:** Freeze Zod + JSON Schemas (`Track`, `DownloadJob`, `DuplicateGroup`, `ActivityLogEntry`, Ask intents, confirmed action plans), `UdeckEngine` TS interface, and shared parity fixtures (`normalization`, `live_detection`, `duplicate_rules`).
- **1.2 `packages/tokens`:** Canonical TS/JSON tokens + Tailwind v4 `@theme` CSS + NativeWind v4 preset.
- **1.3 `core/python-api`:**
  - Ephemeral random port + per-launch bearer token, `Origin`/`Host` validation, closed CORS, confirmed plan IDs for destructive actions.
  - `yt-dlp` in writable user-data dir for auto-update, m4a/opus passthrough default, optional MP3, `mutagen` tagging, `ffprobe` + Chromaprint (`fpcalc`) + `rapidfuzz` scanner.
  - FastAPI + `sse-starlette` (`/downloads/events`, `cancel`, `retry_job`), `.trash`, `activity_log` before-state snapshots, undo, 30-day purge job.
  - Resumable Hugging Face GGUF download + SHA-256 verification, `>= 1.5x` RAM pre-check, lazy load, 60-90 s idle unload, index-only validation with silent fallback to rules.
- **1.4 Parity CI:** TS (Vitest) and Python (Pytest) suites passing against identical `packages/contracts` fixtures.

**Phase 1 sign-off items from the latest independent review (recheck before closing):** GGUF download/progress is not wired into the API; the LLM runtime does not start/stop `llama-server`; trash expiry has no startup job; duplicate `embed_cover` is accepted but not applied; downloads lack Plan Card confirmation and activity logging; cleanup ignores `created_days`; RAM detection is Linux-only; SSE has no tests; no parity CI workflow exists. Review also flagged the query-token auth path and a few contract/token documentation gaps.

### Phase 2 — Desktop MVP (`apps/desktop`)
- **Current status (2026-12-04):** Search, download, library, duplicate, history/undo, and settings screens have contract-shaped mock methods and fixtures. The current desktop path is a local browser UI with a loopback-only Python API proxy; native Tauri hosting and model integration are deferred. Phase 1 also needs the gaps recorded above closed or explicitly deferred before sign-off.
- **2.1 Tauri 2 host & sidecars:** Random free port + CSPRNG token IPC, Python API sidecar, `llama-server` lifecycle, `ffmpeg`/`ffprobe`/`fpcalc` resolution.
- **2.2 `HttpEngine`:** `UdeckEngine` over FastAPI + SSE with TanStack Query & Zustand.
- **2.3 UI flows:** Quick Search & Download (zero LLM default, 3 cards, similarity warning, live SSE, "Nenhum destes" retry), Library & 30-day Undo History, Duplicate Review (`high`/`possible`, `is_live` guardrails, on-demand LLM verdict, checkbox Apply), Ask Mode (10 intents, Confirm Plan Card, "Ask mode off" fallback) & Model/yt-dlp Manager.
- **2.4 Verification:** Full offline + online pass on Linux and Windows.

### Phase 3 — Android Port (`apps/android`)
- **3.1 Shared UI port:** Expo Dev Build + Expo Router + RN Reusables + NativeWind v4 + FlashList.
- **3.2 `LocalNativeEngine`:** `expo-sqlite`, `youtubedl-android` (m4a + ffmpeg tags/covers + auto-update), MediaStore/SAF (`DocumentFile`) same-tree `.trash` + two-step cross-volume logging, `llama.rn` (0.6B on 4-6 GB RAM, 1.7B on 8 GB+, RAM guard + pre-download unload), TS duplicate rules enforcing no `high` tier without Chromaprint.
- **3.3 Standalone APK:** Verified on device with parity tests green.


### Chat Sessions (new, Phase 1.1 / 1.3 / 2.3)

- **1.1 contracts:** add `ChatSession` (`id`, `title`, `createdAt`, `updatedAt`, `messageCount`)
  and `ChatMessage` (`id`, `chatId`, `role`, `content`, `createdAt`, optional `planCard`) to
  `packages/contracts` (Zod + JSON Schema). Extend `UdeckEngine` with `listChats`, `createChat`,
  `getChat`, `renameChat`, `deleteChat`. Add parity fixtures for title generation.
- **1.3 python-api:** SQLite tables `chats` and `chat_messages`; endpoints `GET/POST /chats`,
  `GET/PATCH/DELETE /chats/{id}`. A chat is persisted only when the first message is sent
  (no empty chats). Android reuses the same schema via `expo-sqlite` in `LocalNativeEngine`.
- **Title rule (zero LLM default):** deterministic title from the first user message (cleaned,
  max ~40 chars, same normalization as query cleanup). If Ask mode is on, an optional background
  LLM title may replace it; on any failure keep the deterministic one.
- **2.3 UI:** sidebar "Nova conversa" becomes a primary action (creates a draft chat and shows the
  welcome screen) followed by a "Recentes" list (last ~8 by `updatedAt`, active item highlighted,
  rename/delete on hover menu, "Ver todas" opens a searchable full list). Routes: `/chat` (new draft)
  and `/chat/:id` (existing). Sidebar item "Histórico" (undo log) is renamed "Atividade".
- **Not in scope:** chat export, pinning, cross-device sync.


## Local Prerequisites

- **Already installed:** Python 3.14.10, Node v24.22.3, pnpm 12.23.0, Cargo/Rust 1.100.0, ffmpeg/ffprobe n9.1, Java 17.
- **Needed for Phase 0.3 & 0.4:** `llama-server` (`llama.cpp`) + Qwen3 0.6B/1.7B Q4_K_M GGUFs (for 0.3), Android SDK + `adb` or EAS Build (for 0.4).
- **Needed for Phase 1+:** `uv` (to pin `core/python-api` to Python 3.12 for reliable native wheel/sidecar builds) and `fpcalc` (Chromaprint).
