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


### Download batches, retry and chat decisions (Phase 1.1 / 1.3 / 2.3)

- **Invariant:** a retry never creates a new top-level job. It re-queues the *same* job
  (same `jobId`, same `batchId`), increments `attempt`, and clears the error.
- **Batch state is derived, never stored:** `completed/total`, progress % and batch status
  are computed from the children. A batch is `completed` when all children are `completed`,
  `completed_with_errors` when the rest are `failed`/`skipped`, `running` otherwise.
- **1.1 contracts:** `DownloadJob` gets `batchId`, `chatId`, `attempt`, `errorCode`,
  `errorMessage`. Add `DownloadBatch` (derived view). Add parity fixtures for batch status
  derivation and retry-keeps-batch.
- **1.3 python-api / mock engine:** `retry_job(jobId)` and `retry_failed(batchId)` reuse
  existing jobs. Add `skip_job(jobId)` (marks `skipped`, closes the batch).
- **Downloads panel = read-only status:** progress, cancel while running, "Ver detalhes" (log).
  No "Apagar" and no "Repetir falhas" there.
- **Decisions live in the chat:** when a batch finishes, the chat receives a result message
  ("11 de 12 baixadas. 1 falhou: <faixa> (<motivo>)") with actions: "Tentar novamente",
  "Ignorar", "Buscar outra versão". Deleting downloaded files is a destructive action:
  it goes through a Plan Card confirmation, moves to `.trash`, and is logged for undo.
- **Dependency:** requires the Chat Sessions work (`chatId` on messages).

### Chat event log (Phase 1.1 / 1.3 / 2.3)

- **Principle:** the chat keeps an append-only `ChatEvent` log. Messages and cards are rendered
  from events; nothing is overwritten. Events store ids and relative paths only, never absolute
  paths (same leak rule as the LLM sanitizer).
- **1.1 contracts:** add `ChatEvent` { id, chatId, ts, type, actor (`user`|`system`|`engine`),
  payload (discriminated union by type), refMessageId?, refJobId? } and `ChatContext`
  { artist?, album?, year?, preferLive? }. Types:
  `search_performed`, `candidates_shown`, `candidate_selected`, `none_of_these`,
  `search_refined`, `context_changed`, `similarity_warning` (+ `acknowledged`),
  `already_in_library`, `plan_proposed`, `plan_confirmed`, `plan_cancelled`,
  `download_queued|started|completed|failed|retried|skipped|cancelled`, `batch_summary`,
  `tags_edited`, `file_trashed`, `undo_applied`, `mode_changed`, `llm_fallback`.
- **Snapshots:** `candidates_shown` stores the 3 candidates (id, title, artist, duration,
  similarity) so the card can be re-rendered later; `candidate_selected` stores the chosen id
  and position; `none_of_these` stores the rejected ids, excluded from the next search.
- **Errors:** failure events keep `errorCode`, `errorMessage` and `attempt`.
- **Chat context:** `ChatContext` is stored on the chat and applied to search queries in that
  chat only. Every change emits `context_changed` with before/after.
- **1.3 / mock engine:** `chat_events` table (indexed by chatId, ts); `listChatEvents(chatId,
  cursor)`; engine actions emit events as a side effect. Optional retention: keep events for
  the life of the chat.
- **2.3 UI:** selected candidate stays visible and marked; each result message has a collapsed
  "Ver atividade" timeline with the events; failures show the reason in the chat;


  ### Library metadata editing (Phase 1.1 / 1.3 / 2.3)

- **Two kinds of metadata:** (a) file tags (title, artist, albumArtist, album, year, trackNumber,
  genre, cover) written into the file; (b) library labels (free-form, user-defined), stored only
  in the DB and never written to the file.
- **1.1 contracts:** `Track` gets `genre`, `year`, `trackNumber`, `albumArtist`, `labels: string[]`,
  `tagsComplete: boolean` (derived). Add `TrackTagsPatch` (partial file tags) and
  `BulkEditPlan` { trackIds, patch, addLabels?, removeLabels? }. Engine interface:
  `updateTrackTags(id, patch)`, `bulkUpdateTags(plan)`, `listLabels()`, `suggestMetadata(field, query)`
  (values already in the library, for autocomplete). Fixtures: tag normalization (trim, case,
  "feat." handling) and `tagsComplete` derivation.
- **1.3 python-api (planned, not now):** `PATCH /tracks/{id}/tags`, `POST /tracks/bulk-tags`.
  Writes via `mutagen`, then re-reads the file to confirm. Before-state snapshot goes into
  `activity_log` so Undo restores the previous tags. A failed write leaves file and DB unchanged.
  Android: tag writing through ffmpeg in `LocalNativeEngine` (to be validated in a spike).
- **Rules:** edits never rename or move files; bulk edits above 1 track go through a Plan Card
  showing a before/after diff; a bulk edit is one undo entry; the cover can be replaced
  but not removed silently.
- **2.3 UI:** "Editar" per track (drawer) and multi-select with a bulk edit bar. Filter panel gains
  Gênero, Ano and Etiquetas. The "Sem tags completas" filter links directly to the editor.
- **Events:** emits `tags_edited` (already in the chat event types) with before/after.


### Player page (Phase 2.3)

- **Navigation:** sidebar item "Player" (route `/player`) between "Biblioteca" and "Duplicados".
- **Content:** large cover, title/artist/album, seek, transport, volume, repeat/random/consume;
  inline queue (current highlighted, "Tocando a seguir", jump, remove, reorder, clear).
- **States:** playing/paused, empty queue, `offline`, `LIBRARY_OUTSIDE_MPD` (with fix text).
- **Mini player:** the bottom bar remains on other pages, links to `/player`, hidden on `/player`.
  The queue drawer is kept only where the page is not available (narrow screens may use it).
- **Browser integration:** `navigator.mediaSession` metadata and actions (play, pause, next,
  previous, seek) so OS media keys control MPD through the engine.
- **Not in scope:** saved playlists, lyrics, equalizer, MPD outputs management.

### MPD playback integration (Phase 0 spike / 1.1 / 1.3 / 2.3)

- **Principle:** MPD is an external daemon; Udeck is a client. The browser never talks to MPD.
  The Python API holds the connection and exposes it through `PlaybackEngine` + SSE.
- **Connection:** default = existing MPD (Unix socket, then `localhost:6600`, optional password
  from settings). Managed private MPD sidecar is a later option. MPD is never exposed beyond
  loopback.
- **Path mapping:** library root must be inside MPD `music_directory`. Pure function
  `libraryRelPath -> mpdUri` with parity fixtures. If the root is outside, the player shows
  `"Biblioteca fora do music_directory do MPD"` with the fix. No absolute paths in contracts,
  events or UI.
- **Phase 0 spike (0.5) [DONE — verified 2026-12-05]:** verify connect (socket/TCP), `status`, `idle`,
  path mapping against the real library, `update <uri>` after a tag edit and after a new download,
  `readpicture`. Implemented in `spikes/mpd-playback/mpd_spike.py` + `test_mpd_spike.py` (stdlib
  `asyncio`, zero new deps). All 5 checks passed end-to-end against real `/usr/bin/mpd` (`OK MPD 0.24.0`,
  `--temp-mpd`); against the host's `/usr/bin/mpd --systemd` (`127.0.0.1:6600`, `/etc/mpd.conf` with no
  `music_directory` -> `/var/lib/mpd/music` missing), `connect`/`status` passed and path mapping failed
  as expected with `"Biblioteca fora do music_directory do MPD"` for `~/Music/Udeck`. Minimum
  `~/.config/mpd/mpd.conf` and findings documented in `spikes/mpd-playback/README.md`.
- **1.1 contracts:** `PlayerState` { `status` (`play`|`pause`|`stop`|`offline`), `trackId?`, `elapsedSec`,
  `durationSec`, `volume`, `repeat`, `random`, `consume`, `queueVersion` }, `QueueItem` { `position`, `trackId`,
  `title`, `artist`, `durationSec` }, `PlaybackEngine` { `getPlayerState`, `play(trackIds, startIndex?)`,
  `enqueue(trackIds, mode: end|next)`, `pause`, `resume`, `next`, `prev`, `seek`, `setVolume`,
  `setOptions`, `getQueue`, `moveQueueItem`, `removeQueueItem`, `clearQueue` }. Chat events:
  `playback_started`, `playback_enqueued`.
- **1.3 python-api:** `mpd` module (small `asyncio` client or `python-mpd2` async), reconnect with
  backoff, idle loop -> SSE `/player/events`, endpoints under `/player/*`. Hooks: after
  `tags_edited`, `file_trashed`, `undo_applied`, `download_completed` -> `update <uri>`.
- **2.3 UI:** Now Playing bar, queue drawer, row/bulk `"Tocar"` and `"Adicionar à fila"`, chat
  actions after download, Settings: MPD host/socket/password + connection test.
- **Not in scope:** managed MPD sidecar, Windows verification, Android playback, playlists,
  gapless/ReplayGain settings, MPD outputs management.

### Player page (Desktop UI — `/player`)

- **Navigation & routing:** Sidebar item `"Player"` (icon from existing `lucide-react` set) between
  `"Biblioteca"` and `"Duplicados"`, route `/player` (reloadable via `history.pushState` / path
  hydration), with a small CSS-only animated `"tocando"` indicator while `status === "play"`.
- **Layout:** Two columns on desktop (`>= 1024px`) — Left (~40%): *"Tocando agora"* (280px square
  cover or note placeholder with 12px radius, title 2 lines max, artist, `album · year`, seek bar
  with `tabular-nums`, `>= 44px` transport controls, volume slider, `repeat`/`random`/`consume`
  toggles with `aria-pressed`); Right (~60%): *"Fila"* (`"Fila · N faixas · duração total"`,
  `"Limpar fila"` with confirmation, ~56px rows with position/equalizer icon, 40px cover, click/Enter
  to play, move up/down + HTML5 drag-and-drop reorder, hover/focus/touch remove, `"Tocando a seguir"`
  label after active row). Single column below `1024px` keeping controls reachable without scrolling.
- **States:** Empty queue (`"Nada tocando"` + `"Ir para a Biblioteca"`), `offline` (`"Player offline"`
  card + setup hint + `"Configurar MPD"`), `LIBRARY_OUTSIDE_MPD` (existing message + fix card), and
  loading skeletons without layout shift.
- **Mini player & drawer:** `NowPlayingBar` remains visible on all other routes (clicking cover or
  title navigates to `/player`) and is hidden while on `/player`. Queue state stays single-sourced
  from `PlaybackEngine`; `QueueDrawer` is not duplicated on `/player`.
- **Browser/OS integration:** `navigator.mediaSession` metadata (`title`, `artist`, `album`, no
  absolute paths or tokens) and action handlers (`play`, `pause`, `nexttrack`, `previoustrack`,
  `seekto`), guarded when unsupported; `Space` toggles play/pause on `/player` when focus is outside
  editable inputs.

### Library views and layout (Phase 2.3)

- **Three views** switched by a segmented control next to "Atualizar": Lista, Álbuns, Grade.
  The chosen view is remembered between sessions (UI preference only, not in contracts).
- **Fixed-height shell:** the Library page never grows. Header, search/filter/sort row and the
  summary row stay fixed; only the content area scrolls (Lista keeps a sticky column header).
- **Lista:** aligned columns (título/artista, álbum, ano, duração, tags), ~56px rows.
- **Álbuns:** one block per album (cover, name, artist · year · tracks · duration, "Tocar álbum",
  "Adicionar à fila", "Editar álbum"), first 4 tracks visible + "Mostrar mais N faixas", and a
  final "Sem álbum" group with a "Corrigir tags das N" action.
- **Grade:** one card per track, fixed columns per window width (5 wide, 4, 3, 2). Rows are always
  complete: when the total does not divide by the column count, a dashed "Baixar música" card
  spans the remaining cells of the last row.
- **Incomplete tags:** amber "N faltando" indicator (tooltip lists fields, click opens the editor)
  in every view, plus a summary-row shortcut that toggles the "Sem tags completas" filter.
- **Selection:** only checked rows/cards are highlighted; the bulk bar replaces the summary row
  (same height, no layout shift).
- **Not in scope:** changing contracts, the filter panel, sort logic or the edit drawer.

### Playback time tracking

- **Model:** MPD emits `idle player` only on state changes; the client computes elapsed time from
  the snapshot timestamp (`min(elapsed + (performance.now() - receivedAt) / 1000, duration)` while
  `play`; frozen on `pause`/`stop`), never accumulating ticks.
- **API:** Snapshots carry `songId`, `state`, `elapsedSec`, and `durationSec` (`null` if absent,
  never using deprecated `time`); while `play` with active SSE subscribers, emit a fresh `status`
  snapshot every ~15 s; `seekcur <seconds>` rejects negative or `> duration` values.
- **Desktop:** One shared store (`{songId, state, elapsedSec, durationSec, receivedAt}`) with one
  500 ms ticker drives `NowPlayingBar`, `PlayerView`, and the Library `"Tocando"` indicator;
  snapshots snap immediately, a new `songId` resets the clock, end-of-track clamps at `duration`
  without auto-advancing, seek drag freezes incoming updates until release, right-hand time toggles
  total vs `-restante`, and `navigator.mediaSession` is off by default for MPD.

### Cover embedding

- **Decision:** Never persist YouTube sources (`videoId`/`sourceUrl`) in contracts, DB, events,
  logs, or UI. When needed for backfill, read the embedded comment tag transiently and discard it.
- **New downloads:** Embed JPG covers (center-cropped square by default, behind `"Cortar capa em
  quadrado"`) for `m4a`, `mp3`, and `opus` (`FFmpegMetadata` + `METADATA_BLOCK_PICTURE`). Cover
  failures warn on the job/chat event without failing the download.
- **Backfill (`"Atualizar capas"`):** Explicit Library action gated by a Confirm Plan Card
  (files change, network needed). Reads M4A `©cmt`, MP3 `COMM`, or Opus comment transiently, parses
  the 11-char ID strictly, fetches `maxresdefault` -> `hqdefault`, embeds via `mutagen` preserving
  all other tags, logs one undoable batch entry, runs MPD `rescan <uri>` on touched files, and
  refreshes `tagsComplete` and authenticated Library covers.


### Download review (needs_review) (Phase 1.1 / 1.3 / 2.3)

- **Problem:** a job that cannot be resolved with confidence has no user flow; the Downloads
  panel shows "Escolha uma opção" with no options and leaks the raw `NEEDS_REVIEW: score=...` log.
- **New job status `needs_review`** with `reviewReason`: `no_confident_match` | `ambiguous` |
  `already_in_library` | `duration_mismatch`. It is not `failed`: failed stays for technical errors.
- **Batch derivation (never stored):** precedence `running` > `needs_review` >
  `completed_with_errors` > `completed`. A `needs_review` child counts as not completed and not
  failed; the UI shows "Revisar: N" instead of "Falhas: N".
- **Deterministic auto-resolve (zero LLM) before asking:** query variants (strip "(Official Music
  Video)", "(Visualizer)", "(Lyric Video)"; "artist title"; "title audio"), duration check against
  the expected value, auto-accept only if exactly one candidate is above threshold AND the margin
  over the second is >= configured gap. Ties at the top score => `ambiguous`, never auto-pick.
  If the best match is an existing library track => `already_in_library`.
- **Candidates:** top 3 as `candidates_shown` snapshot (`id` opaque, `title`, `artist`,
  `durationSec`, `similarity`). The id->source map lives in memory with TTL only. After an API
  restart a stale snapshot cannot be resolved: the card offers "Buscar de novo". No videoId,
  url or thumbnail url in contracts, DB, events or logs.
- **Engine:** `resolveReview(jobId, action)`, action = `pick{candidateId}` | `none_of_these` |
  `refine{query}` | `retry` | `skip` | `keep_existing` | `download_anyway` (the last two only for
  `already_in_library`). Every action reuses the same `jobId`/`batchId` and increments `attempt`
  when it re-queues. `skip` => `skipped` and closes the batch.
- **Events:** add `review_required{jobId, reason}`; reuse `candidates_shown`,
  `candidate_selected`, `none_of_these` (rejected ids excluded from the next search),
  `search_refined`, `download_retried`, `download_skipped`, `already_in_library`.
- **UI:** Downloads panel stays read-only: item shows amber "Precisa de revisão" + link "Ir para
  o chat" (scrolls to the message). The chat receives the batch result message ("11 de 12
  baixadas. 1 precisa de revisão: <faixa>") with the same 3 candidate cards and "Nenhum destes"
  as Quick Search, plus "Buscar com outro termo" (prefilled editable query) and "Ignorar". For
  `already_in_library`: "Manter a existente" / "Baixar mesmo assim" / "Buscar outra versão".
- **Messages:** human text per `reviewReason`; raw detail only inside "Ver detalhes", without
  paths or sources.
- **Persistence:** `needs_review` survives restarts; the chat message is re-rendered from events.
- **Fixtures/tests:** batch derivation with `needs_review`; retry/resolve keeps `batchId`;
  auto-accept margin and tie => ambiguous; already_in_library; no source leak in events/logs.
- **Not in scope:** audio preview, thumbnails of candidates, pasting a link.


## Local Prerequisites

- **Already installed:** Python 3.14.10, Node v24.22.3, pnpm 12.23.0, Cargo/Rust 1.100.0, ffmpeg/ffprobe n9.1, Java 17.
- **Needed for Phase 0.3 & 0.4:** `llama-server` (`llama.cpp`) + Qwen3 0.6B/1.7B Q4_K_M GGUFs (for 0.3), Android SDK + `adb` or EAS Build (for 0.4).
- **Needed for Phase 1+:** `uv` (to pin `core/python-api` to Python 3.12 for reliable native wheel/sidecar builds) and `fpcalc` (Chromaprint).
