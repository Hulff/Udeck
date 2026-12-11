# Udeck: detailed flow and local-model report

**Review date:** 10 December 2026
**Scope:** current repository code and checked-in documentation/assets. This report separates shipped behavior from design/roadmap statements and from local-only model artifacts.

## 1. Executive view

Udeck is a local-first music library and download utility. The desktop interface is React, served inside a Tauri shell, and talks to a Python FastAPI service bound to loopback. SQLite stores library, job, activity, settings, and chat state; the user's music files stay in the selected local music directory. Search/download discovery uses `yt-dlp` and YouTube; album and artist discovery use MusicBrainz. Playback is delegated to MPD. A local `llama-server` and GGUF model are optional helpers for interpreting or formatting language; deterministic Python rules and measured media metadata remain authoritative.

```text
Desktop UI (React)
  └─ HttpEngine ── loopback + short-lived credential ── FastAPI sidecar
       ├─ intent / search ── rules first; optional llama-server; yt-dlp
       ├─ album / artist ── MusicBrainz ── plan ── confirmed batch jobs
       ├─ library / tags / covers / duplicates / trash ── SQLite + local files
       └─ player ── MPD (external or managed)
```

**Core safety boundary:** proposing an action and carrying it out are separate steps. Downloads and file-changing operations create a plan for the UI to show; execution requires the user to confirm it. Destructive track operations move files to `.trash` and are reversible during the retention window. The model does not get to choose paths or execute tools.

## 2. What exists in the checkout

| Area | Present implementation | Evidence / qualification |
|---|---|---|
| Desktop | React/Vite UI, `HttpEngine`, Tauri 2 host and Python sidecar | `apps/desktop/`, `apps/desktop/src-tauri/` |
| Python core | FastAPI API, SQLite, media processing, job manager, library and playback services | `core/python-api/udeck_api/` |
| Shared contracts | TypeScript/Zod schemas, engine interface and fixtures | `packages/contracts/` |
| Local model assets | Four task prompts, JSON Schemas, GBNF grammars, eval harness/data | `packages/llm-assets/` |
| Android | The README says the Android application is deferred to v2.1; this checkout has no source files under `apps/android/`. A validation spike exists under `spikes/android-youtubedl/`. | Roadmap/design describe a target architecture; do not treat that as a current Android app. |

The README is the best short status summary, but the roadmap and architecture documents contain older or aspirational statements. Where they differ, this report describes the checked-out code and calls out the mismatch.

## 3. Desktop navigation and user journeys

The main desktop views are **Chat**, **Biblioteca**, **Player**, **Duplicados**, **Histórico**, and **Configurações**. The download queue is a side rail/drawer and can also be opened while another view is selected. Chat is the central search-and-action surface; navigation state is also represented in the URL.

### 3.1 Start-up and local connection

1. In native use, the Rust/Tauri host starts the Python sidecar on a free loopback port and supplies a per-run bearer credential over its internal bridge.
2. The API reports its ready address through the sidecar handshake. The UI obtains the connection via the Tauri bridge and builds an `HttpEngine`.
3. The API checks the request Host, allowed Origin, and bearer credential. The service is intended for local use; it is not a cloud API.
4. In browser development, `dev:local` starts API and Vite on loopback. Vite proxies `/local-api/*`, removes that prefix, and adds the bearer credential server-side. The credential must not be put in browser code/storage or a URL.
5. If the API is unavailable, the UI has an explicit demo/mock mode. That mode simulates app behavior and does not prove the real API or media pipeline works.

Key files: `apps/desktop/src-tauri/src/sidecar.rs`, `apps/desktop/src/lib/tauriBridge.ts`, `apps/desktop/src/engine/httpEngine.ts`, `apps/desktop/LOCAL_DEV.md`, `core/python-api/udeck_api/security.py`.

### 3.2 Chat search, pinned context, and refinement

1. The user enters a query in Chat and can choose the **Música**, **Álbum**, or **Últimas** mode chip. A pinned artist is folded into the effective search query so it influences the next search without being duplicated.
2. Python parses the request using the selected mode/deterministic intent rules and the configured quick/hybrid/LLM mode. A plain track lookup remains rule-based in hybrid mode; more complex language may be sent to the optional `album_intent` model.
3. Track searches call YouTube discovery and return a small candidate set. The UI filters/ranks likely matches and shows candidate cards, including a similarity/library warning where available.
4. “Nenhum destes” or a free-form refinement appends another user/assistant turn while retaining the earlier search card. A user-entered suffix can replace the prior suffix on subsequent refinements; the effective query is visible.
5. Choosing a result does not itself download it: the UI opens a Plan Card and waits for confirmation.

Relevant code: `apps/desktop/src/App.tsx` (search/context/refinement), `core/python-api/udeck_api/main.py` (`/api/intent/parse`, `/api/search`), `core/python-api/udeck_api/intent.py`, `core/python-api/udeck_api/media.py`.

### 3.3 Single-track download and review

1. A selected candidate is previewable where a preview URL is available. Preview is a separate media path from final download.
2. The UI presents the query/result and expected action in a Plan Card. Confirmation is required before `POST /api/downloads` creates/starts the download.
3. `JobManager` runs `yt-dlp`, then conversion/probing/tagging/indexing as needed. Jobs are persisted and progress/status events are broadcast through `/api/downloads/events` (Server-Sent Events, a one-way live update stream).
4. The queue and chat review card display statuses, progress, errors, and available actions. A live match can be marked `needs_review` for ambiguity, a duration mismatch, no sufficiently confident result, or an already-owned track.
5. Review candidates are represented to the UI by opaque IDs. Their source URL/thumbnail lookup is held in a process-local TTL store (default 30 minutes); it is not intended as durable source URL history. The user can choose a candidate, refine/retry, skip, keep the existing copy, or explicitly download anyway, as supported by the review state.
6. Active jobs can be cancelled; failed jobs can be retried. The frontend's retry action requires its own confirmation Plan Card. Logs redact URLs before display.

Job states include `queued`, `downloading`, `converting`, `tagging`, `indexing`, `needs_review`, `done`, `error`, and `canceled` (batch aggregation has its own `running`, `needs_review`, `completed_with_errors`, and terminal states). API surface: `/api/downloads`, `/api/jobs`, `/api/jobs/{id}/resolve`, `/api/downloads/events`, cancel/retry/log routes.

### 3.4 Album search and multi-track request

1. The user asks for an album, or asks for several named tracks. Deterministic parsing handles explicit modes and common language; the local `album_intent` model can classify complex natural language when enabled.
2. Album discovery and tracklists come from MusicBrainz. If the request names a track to identify an album, the API resolves that recording to album/artist metadata; it still obtains the actual tracklist from MusicBrainz, not from the LLM.
3. The UI displays an album/track selection plan. The user can include/exclude track numbers or choose a range and review what will be queued.
4. `/api/albums/plan` or `/api/tracks/batch/plan` creates a preview plan. The confirm endpoint consumes the plan and creates jobs. A batch can be monitored, cancelled, or retried; individual ambiguous jobs may still pause for review.

MusicBrainz requests are rate-limited and cached in SQLite. A missing/ambiguous catalog result can require another selection or clarification; the LLM does not fabricate the catalog tracklist.

### 3.5 “Latest” artist releases

1. The user enters an artist or uses a pinned artist with the **Últimas** chip.
2. Artist search resolves a MusicBrainz artist identity; the latest-releases endpoint retrieves catalog releases/tracks.
3. The user chooses a release or a set/count of tracks, sees the plan and confirms it.
4. Confirmed work becomes a batch. Matching and review then use the same download job pipeline as album downloads.

### 3.6 Library scan, browse, and metadata

1. The scanner walks the configured music directory, probes supported audio files with `ffprobe`/`mutagen`, and reconciles rows in SQLite. A scan can be requested from the UI; refresh updates the current indexed view.
2. The Library supports list, album, and grid presentations, plus search/facets such as artist, album, format, presence, duplicate/incomplete-tag state, date, duration, and sorting/pagination.
3. Track metadata can be edited in the tag drawer. Single-track and bulk paths validate the fields; writes use `mutagen`, update the database, record before-state activity, and notify the player/indexing layer as applicable. Bulk writes have a plan/confirmation step.
4. Cover settings control crop behavior. A cover backfill operation is previewed and then executed through its plan/execute endpoints. Existing embedded covers are served through authenticated API routes.
5. Removing a row from Library (`DELETE /api/library/{track_id}`) is an index operation; moving the actual file uses the explicit trash plan flow below.

### 3.7 Duplicate review

1. The scanner groups likely duplicates using normalized tags/title, durations, file/codec/bitrate signals and, when available, Chromaprint fingerprints.
2. Deterministic rules produce the authoritative suggested winner and discard candidates. A studio/live conflict is treated conservatively; a model verdict can be requested on demand but is advisory.
3. The user selects a group and requests a plan. Group checkboxes are independent, and the action applies to the chosen group only.
4. The API validates the plan and the UI asks for confirmation before moving any candidate to `.trash`. The resulting activity entry can be undone.

The duplicate model task receives measured metadata and returns a keep index, confidence, short reason, and up to three typed action proposals. It never receives file paths. The backend still validates indices/actions and the user confirms any file-changing plan.

### 3.8 Cleanup, trash, activity, and undo

1. Cleanup/trash requests first build a plan containing the affected tracks/files, or an explicit typed filter.
2. The UI shows the scope and requires confirmation.
3. The backend moves selected files under `Music/Udeck/.trash` and records activity/before-state. It does not immediately permanently delete those files.
4. The History view lists local activity; the user can undo supported operations such as moving to trash, tag/rename changes, or cover embedding where restoration data exists.
5. Expired trash is purged after the configured retention period (30 days by default). The activity API also exposes explicit purge/clear operations; those are distinct from undo.

### 3.9 Player and queue

1. Player settings select an existing external MPD or a managed MPD process owned by Udeck. Managed mode writes its configuration under the app data directory and uses loopback/socket transport.
2. UI actions play, enqueue next/end, pause/resume, seek, volume, skip tracks, change repeat/random/consume options, and reorder/remove/clear the queue.
3. The API translates these requests to MPD and emits player state/queue updates through its event stream. The UI synchronizes the now-playing bar, Player view, and queue drawer.
4. If MPD is absent/unreachable, player operations are unavailable while search and library features can still work.

### 3.10 Chat persistence and settings

Chat thread state persists in SQLite and can be loaded, replaced, archived, or cleared with `/api/chat/thread` routes. Optional intent diagnostics record fallthrough/correction signals when enabled. Settings include the intent mode, local model availability/download, unload/delete/cancel controls, player connection/mode, cover settings, and `yt-dlp` update actions.

## 4. Local language model: assets, behavior, and limits

### 4.1 What the model is allowed to do

The model is optional, local, and task-specific. It may classify an utterance, clean a search query, or explain a duplicate recommendation. It is not the source of measured audio facts, catalog tracklists, file paths, or execution authority. The API sanitizes strings, validates task output, falls back to deterministic rules on unavailable/timeout/invalid output, and requires user confirmation for file changes.

### 4.2 Four prompt/schema/grammar tasks

| Task | Purpose and output | Prompt defaults in asset | Important gates |
|---|---|---|---|
| `album_intent` | Classifies `search_track`, `search_tracks`, `download_album`, `download_latest`, `edit_selection`, or `other`; fills nullable artist/album/track/count/kind/include/exclude/range/tracks slots; may ask a short clarification. | temp 0; 384 tokens; 8 s; prompt metadata says context 1024; no forced no-think | In hybrid mode plain song searches stay deterministic; album/latest/multi-track or otherwise complex requests may use this task. `edit_selection` is meaningful only when there is an active plan. |
| `parse_query` | Returns `{artist,title}` cleaned from PT/EN title/query strings. | temp .1; 200 tokens; no-think; context metadata 1024 | Used as a formatting/cleanup aid; empty/unknown artist stays empty rather than invented. |
| `chat_router` | Legacy/general task router: search, download a result, retry query, duplicate/library/cleanup, undo/cancel/retry job, or unknown, with confidence and typed filter. | temp .1; 200 tokens; no-think; context metadata 1024 | Requires context flags such as result set, active job, failed job. The current main composer routes through `/api/intent/parse`; `/api/llm/route` exists, but this review did not confirm it as the primary desktop composer path. |
| `duplicate_verdict` | Returns a keep index, confidence, short reason, and at most 3 typed actions (`rename`, `write_tags`, `embed_cover`, `move_to_trash`). | temp .1; 200 tokens; no-think; context metadata 1024 | On-demand advisory. Rules' winner remains authoritative; any change to files is plan-confirmed. |

Every JSON Schema disallows unexpected object keys. Schemas define required fields and limits: e.g. album track count 1–25, 2–9 requested tracks, include/exclude up to 20 numbers, track positions 1–99; chat result index is 0–2 or -1; duplicate actions max 3.

### 4.3 What GBNF contributes

Each task has a GBNF grammar passed to `llama-server` on inference. This constrains generated text to the expected JSON layout and allowed enum values, reducing malformed JSON and invalid structural outputs. It does **not** prove that a track title is correct, that a duplicate recommendation is wise, or that an action should execute. Python parsing/validation, database-resolved targets, and user confirmation provide those controls.

The Phase 1 contract alignment now resolves the previously found album-intent drift:

- The grammar enum is now limited to `tracks`, `release`, or null, matching schema and Python mapping.
- The grammar count is now limited to 1–25, matching schema and Python mapping.
- `AppConfig.target_ctx` and every task prompt metadata now agree on 1024. Eval preflights `/props` and refuses to run when server context is missing or differs. A shared request builder keeps eval and runtime message/grammar/temperature/token settings aligned. Album intent uses empty-think in production and eval by default; `--empty-think` remains an explicit CLI override.

These are format/contract consistency issues; Python's stricter validation reduces the impact of the first two, but the mismatch can waste constrained decoding capacity or make intended values impossible to return.

### 4.4 Runtime/model lifecycle

1. `llm_intent_enabled` defaults off. Quick/deterministic behavior therefore works without downloading or launching a model.
2. On a permitted task call, runtime checks whether the model and `llama-server` can be used. The executable lookup order is configured environment path, managed app-data binary, configured path, then `PATH`.
3. It starts the server on loopback lazily, with configured context size. `AppConfig` sets target context 1024, free-RAM guard multiplier 2.0, and idle unload 300 seconds by default.
4. The runtime reads the task JSON prompt and `.gbnf`, builds messages, passes temperature/token limit plus grammar, calls the local OpenAI-compatible chat-completions endpoint, parses the JSON object, sanitizes reasoning/paths/URLs/secrets, and returns validated task data.
5. Calls that cannot run due to missing assets/binary/model/RAM or server failure return unavailable; timeout and invalid output are distinguished so the API can choose a rules fallback or visible notice.
6. Model download supports HTTP Range resume and verifies SHA-256 before promoting the `.part` file. Managed `llama-server` archive extraction validates member paths before extracting only executable/runtime libraries. Settings can cancel download, unload, or remove the downloaded model; bundled-model paths are not deleted.

### 4.5 Local artifact and default download identity

The checkout contains a **locally present, Git-ignored** `packages/llm-assets/model/udeck-intent-0.6b-Q4_K_M.gguf` of 396,704,608 bytes. Its measured SHA-256 is `26bba77020f23bd2e4bd59efd3e97ebdb78a08d4c9fae2178127f02a542d8f80`. `config.py` defaults to the same filename but to the upstream `unsloth/Qwen3-0.6B-GGUF` URL and expected SHA-256 `da7f52a863a6a835e06ab580b286fdeae915965229aac12f2056b58660ed0cc0`.

The file identifies itself as GGUF v3, Qwen3 architecture, 28 blocks, 1,024 embedding width, 40,960 context length, 310 tensors, and 32 metadata entries. Its configured server context is much smaller than the model's advertised maximum. The local ignored file does **not** match the configured download digest (as measured here). Do not treat that local artifact as a reproducible release asset or successful verified download. The repository's `.gitignore` excludes the model directory, so a clean clone will not contain these local weights.

### 4.6 Evaluation evidence and interpretation

The Phase 1 summary in `.planning/quick/20261210-llm-contract-alignment/SUMMARY.md` records the paired local `album_intent` comparison made before the production default changed: thinking measured 93.3% intent-key accuracy and 54.4% exact; empty-think measured 98.9% and 90.0%, with zero malformed outputs in both. After empty-think became the production default, the no-flag 90-case run scored 98.9% intent-key accuracy, 90.0% exact, zero invalid outputs, p50 908 ms and p95 1,479 ms. All runs used the locally present model artifact; results do not measure release-wide correctness. Fresh runs for the other three tasks varied from the ignored `results.md` report, whose model and generation settings are not recorded, so the older numbers are not sufficient for a controlled comparison.

The tracked `packages/llm-assets/model/results.md` is a separate 234-case report across four tasks: aggregate **95.3% exact**, zero invalid outputs, p50 2,053 ms, p95 3,836 ms. By-task exact scores are 97.8% album intent, 96.0% query parsing, 96.3% router, and 87.5% duplicate verdict. It also shows few-shot results performed worse on that set (69.2% aggregate exact), so the deployed fine-tuned-model path, which does not add prompt few-shots, is material. These figures are reports in files, not a rerun performed for this document.

The older Phase 0 benchmark in `PLAN.md`/`benchmarks/REPORT.md` used different datasets and model/task conditions. It records the experiment that selected a 768 context and 2.0x RAM guard, and found the larger model's duplicate verdict less reliable than deterministic rules. Do not compare that benchmark directly to the later task-specific eval as if they were the same test.

## 5. API flow index

This is a practical route map, grouped by user task. The full endpoint implementation is in `core/python-api/udeck_api/main.py`; `HttpEngine` is the desktop adapter.

| User flow | Main route family |
|---|---|
| Health and search | `GET /health`, `POST /api/search`, `POST /api/intent/parse`, `POST /api/intent/diagnostic/{id}` |
| Candidate preview | `GET /api/candidates/{id}/audio`, `/embed`, `/cover`; job cover route |
| Download and review | `POST/GET /api/downloads`, `/api/jobs`, `GET /api/jobs/{id}`, `POST /api/jobs/{id}/resolve`, downloads SSE, cancel/retry/log |
| Artist and album discovery | `/api/artists/search`, `/api/artists/{id}/latest`, `/api/albums/search`, `/api/albums/{release_group_id}/tracks` |
| Album/multi-track batches | `/api/albums/plan`, `/api/albums/confirm`, `/api/tracks/batch/plan`, `/api/tracks/batch/confirm`, `/api/batches/{id}` and cancel/retry |
| Library and metadata | `/api/library`, scan/refresh/labels/metadata suggestions, track tag endpoints, track cover endpoint |
| Duplicate and cleanup | `/api/duplicates`, per-group verdict, duplicate plan/apply, cleanup plan/execute, track trash plan/execute |
| History and undo | `/api/activity`, clear, undo, purge |
| Player | `/api/player/*` settings/test/state/control/queue/events/cover routes (some route declarations live in the playback router) |
| Model and query tasks | `/api/llm/parse-query`, `/route`, status/settings/unload/download/cancel/model delete |
| Chat persistence and updater | `/api/chat/thread` GET/PUT/archive/delete; `/api/system/ytdlp-update` |

## 6. Important implementation/documentation caveats

1. **Android is not a current app in this checkout.** The repo README explicitly defers it and `apps/android/` has no source files, despite older architecture/roadmap sections describing a complete future port.
2. **Model identity must be reconciled.** A Git-ignored local GGUF is present but its SHA does not equal the configured upstream-download SHA. Use the configured digest as the download contract; this report did not alter either value.
3. **Phase 1 aligned the album intent contract.** The current GBNF enum and count range agree with JSON Schema and Python mapping; all task metadata and runtime configuration use context 1024. Keep the regression tests in `test_llm_intent.py` when changing these assets.
4. **Model metrics vary by test set and task.** The recent 90-case intent eval, 234-case asset report, and Phase 0 benchmark are distinct experiments. Duplicate resolution is deliberately rule-authoritative because the model score is weaker.
5. **External services still matter.** The app stores and runs locally, but YouTube/yt-dlp is needed for source search/download and MusicBrainz is needed for catalog discovery. Local library/playback/edit flows do not require the LLM.
6. **Working-tree changes were already present before this report.** The report writer left them untouched: `YouTubeEmbedPreview.tsx`, `test_download_review.py`, `test_media_cookies.py`, `udeck_api/main.py`, `udeck_api/media.py`, and untracked `youtube-preview.test.tsx`. This active diff concerns YouTube preview/download behavior; this report did not inspect it as a completed fix. No code tests were run for this report.

## 7. Source index

- Product and feature overview: `README.md`
- Product rules and system intent: `AGENTS.md`, `DESIGN.md`
- Architecture, contract and intended platform flows: `Udeck v1.1.md`
- Roadmap and Phase 0 numbers: `PLAN.md`, `benchmarks/REPORT.md`
- Current intent implementation: `core/python-api/udeck_api/main.py`, `intent.py`, `rules.py`
- Download lifecycle: `core/python-api/udeck_api/jobs.py`, `media.py`, `db.py`
- Safety and confirmation: `core/python-api/udeck_api/security.py`, `trash.py`
- Local model runtime/config: `core/python-api/udeck_api/llm_runtime.py`, `config.py`
- Model contracts: `packages/llm-assets/prompts/`, `schemas/`, `grammars/`
- Model data/eval: `packages/llm-assets/model/eval.py`, `test.jsonl`, `results.md`, `.planning/quick/20261210-llm-intent-chat-fixes/SUMMARY.md`
- Desktop flow wiring: `apps/desktop/src/App.tsx`, `apps/desktop/src/engine/httpEngine.ts`, and `apps/desktop/src/components/`
