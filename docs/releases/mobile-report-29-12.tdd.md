# TDD Evidence Report — Udeck Mobile Bug Report (29/12)

## 1. Source Plan & Scope

- **Source input:** User bug report *"Udeck mobile — bug report (29/12)"* (20 items total).
- **Executed scope (15 bugfix items):** Items **#1–7** and **#13–20**, executed in 5 parallel waves on isolated branches from `main` following strict `/tdd-workflow` (`RED test -> commit -> GREEN fix -> commit -> merge --no-ff`).
- **Deferred per user decision:** Feature proposals **#8** (ajustar capa no disco), **#9** (versão Tema), **#10** (visualizador de espectro), **#11** (gravar edições no arquivo — parcialmente coberto no #17 para limpeza de tags via `lofty`), e **#12** (exportar/compartilhar `.udeck`).

---

## 2. User Journeys

1. **#1 Chat spacing (360 px):** As a mobile user in Chat, I want result cards and option lists to fit within 360 px with equal horizontal margins and ellipsis truncation so nothing overflows the right edge.
2. **#2 Download retry & offline error:** As a mobile user without network, I want failed downloads to show `"Sem conexão"` with raw logs under `"Detalhes"`, a `"Tentar novamente"` button in Chat and Downloads, and automatic retry when online again.
3. **#3 Queue drag reorder:** As a mobile user reordering the queue, I want the dragged track to land at the exact dropped index (up, down, first, last) without an off-by-one shift.
4. **#4 Edit from full player:** As a mobile user opening tag/cover edit from `MobileFullPlayer`, I want closing, canceling, or saving to return directly to the full player on the same track.
5. **#5 Change cover flow:** As a mobile user changing a cover, I want candidate/local previews to load cleanly, `"Voltar"` to return to the edit menu (not initial Chat), full before/after confirmation (cover + metadata), and `"Salvar capa"` disabled if the image fails to load.
6. **#6 Multiselect "Tocar agora":** As a mobile user with tracks selected in Library, I want `"Tocar agora"` alongside `"Adicionar à fila"` so I can replace the queue and start playing from the first selected track.
7. **#7 Shuffle reorders queue + 600 ms disc animation:** As a mobile user shuffling a 20+ track queue, I want shuffle to Fisher-Yates reorder only upcoming tracks by item ID, preserve original order for `"Restaurar ordem"`, advance to the true end without skipping/stopping early, sync UI and native queues, and play a ~600 ms `transform`/`opacity` disc animation (fade-only under reduced motion).
8. **#13 Tag editor keyboard layout:** As a mobile user editing tags with the on-screen keyboard open, I want the sheet to resize to `visualViewport.height`, compact its header/footer, and scroll the focused field into view.
9. **#14 Preserve scroll & filters on save:** As a mobile user saving tag or cover edits, I want only the edited track(s) patched in place so scroll position, search query, active filters, and view mode remain intact.
10. **#15 Cover white bars:** As a mobile user viewing or cropping covers, I want `CoverImage` to use `object-fit: cover` centered, new downloads to strip letterbox bars before square cropping, and `"Recortar bordas"` with preview for existing covers.
11. **#16 Compact mobile toast:** As a mobile user receiving feedback, I want a single compact bottom toast above the navigation bar (and above the keyboard when open) that auto-dismisses (5s with Undo, 3s otherwise, persistent for errors), supports swipe-to-dismiss, and lifts `PlayerPod` clear of it.
12. **#17 Batch 3-state clear/keep/change fields:** As a mobile user editing multiple tracks, I want explicit `Manter` / `Alterar` / `Limpar` (`"Será removido"`) states with `×` and `↩` controls and `"Salvar em N faixas"` so cleared fields are removed without touching kept fields.
13. **#18 Title normalizer artist variations:** As a user normalizing titles, I want case/accent/space/punctuation-insensitive artist prefix/suffix removal with Damerau-Levenshtein ≤ 1 for artist names ≥ 5 chars, parenthetical preservation, and an `"antes → depois"` preview before saving.
14. **#19 Artist search chips & true total counter:** As a mobile user searching Library, I want artist suggestions and comma-confirmed chips combined with OR (shared with Filtros) alongside remaining text search, and a counter showing `"X de Y faixas"` where `Y` is the total library count.
15. **#20 MusicBrainz panel, 1 req/s queue & 503 retry:** As a user fetching MusicBrainz metadata, I want a global 1 req/s queue, up to 3 cancellable 503 retries (respecting `Retry-After`), a compliant `User-Agent`, a single `"Buscar dados"` + `"Ajustar busca"` panel, `"Tentativa X de 4"` + `"Cancelar"`, compact error + `"Tentar novamente"`, `"antes → depois"` preview, and 220 ms transitions.

---

## 3. Per-Item Task Report (RED / GREEN Evidence)

| Item | Branch | RED Commit | GREEN Commit | Validation Command | RED -> GREEN Excerpt | Guarantee |
| --- | --- | --- | --- | --- | --- | --- |
| #1 | `fix/mobile-01-chat-spacing` | `99f9a2c` | `90cff50` | `vitest run tests/mobile-chat-spacing.test.tsx` | 4 failed -> 4 passed; `tsc --noEmit` 0 | Result cards & option lists fit 360 px with equal margins and ellipsis truncation. |
| #2 | `fix/mobile-02-download-retry` | `dc644ea` | `cbc31b9` | `vitest run tests/mobile-download-retry.test.tsx tests/download-queue-ux.test.tsx` | Failed import -> 16/16 passed; `tsc --noEmit` 0 | Network errors show `"Sem conexão"` + `"Detalhes"`, `"Tentar novamente"`, and online auto-retry. |
| #3 | `fix/mobile-03-queue-drag-index` | `59549df` | `e31c2dd` | `vitest run tests/mobile-queue-drag.test.tsx tests/vinyl-queue-gestures.test.tsx` | 4 failed (off-by-one) -> 14/14 passed | Dragging in `VinylQueueShelf` resolves exact drop index for up/down/first/last. |
| #4 | `fix/mobile-04-edit-from-player` | `31267c2` | `e689a0d` | `vitest run tests/mobile-edit-from-player.test.tsx` | 3 failed (`aria-hidden="true"`) -> 3/3 passed | Closing/canceling/saving edits opened from `MobileFullPlayer` returns to same track in player. |
| #5 | `fix/mobile-05-change-cover-flow` | `512b558` | `a089f56` | `vitest run tests/mobile-change-cover.test.tsx tests/track-edit-screens.test.tsx` | 5 failed -> 8/8 passed | Safe cover URLs/CSP, full before/after confirmation, disabled Save on error, Back returns to edit menu. |
| #6 | `fix/mobile-06-multiselect-play-now` | `8a211e1` | `caf8b9e` | `vitest run tests/mobile-multiselect-play-now.test.tsx` | 2 failed -> 2/2 passed | Multiselect exposes `"Tocar agora"` calling `onPlayTracks(ids, 0)` alongside `"Adicionar à fila"`. |
| #7 | `fix/mobile-07-shuffle-reorders-queue` | `c5b7a15` | `b268e20` | `cargo test -p udeck-core desktop_player` & `vitest run tests/mobile-shuffle-reorders-queue.test.tsx` | Compile fail / 4 failed -> 8/8 Rust + 25/25 Vitest | In-place Fisher-Yates shuffle by track ID, `"Restaurar ordem"`, 20-track completion, 600 ms disc animation. |
| #13 | `fix/mobile-13-tag-editor-keyboard` | `e57609b` | `4296b99` | `vitest run tests/mobile-tag-editor-keyboard.test.tsx tests/mobile-ui.test.tsx` | 4 failed -> 37/37 passed | `useKeyboardViewport` adapts height/insets to `visualViewport`, compacts chrome, scrolls focused input into view. |
| #14 | `fix/mobile-14-preserve-scroll-on-save` | `2157006` | `76f80b5` | `vitest run tests/mobile-preserve-scroll-on-save.test.tsx tests/library-views.test.tsx` | 3 failed -> 19/19 passed | `patchTracks` updates edited tracks in place without full reload, preserving scroll, search, filters, and view. |
| #15 | `fix/mobile-15-cover-white-bars` | `f0e8658` | `094e638` | `cargo test -p udeck-core covers::tests` & `vitest run tests/mobile-cover-white-bars.test.tsx` | 2 Rust + 2 TS failed -> 9/9 Rust + 11/11 Vitest | Solid white/black letterbox bars trimmed before crop; `CoverImage` centered cover; `"Recortar bordas"` preview. |
| #16 | `fix/mobile-16-mobile-toast` | `a7105d6` | `5c25bac` | `vitest run tests/mobile-toast.test.tsx tests/floating-player-clearance.test.tsx` | 6 failed -> 12/12 passed | Single compact bottom toast above nav & keyboard, 5s/3s/persistent, swipe-to-dismiss, lifts `PlayerPod`. |
| #17 | `fix/mobile-17-batch-clear-fields` | `22536fa` | `8d8ee71` | `vitest run tests/mobile-batch-clear-fields.test.tsx` & `cargo test -p udeck-core tags` | 4 TS + 1 Rust failed -> 16/16 Vitest + 7/7 Rust | 3-state `keep`/`change`/`clear` batch fields with `"Será removido"`, `×`/`↩`, `"Salvar em N faixas"`, and physical tag clearing. |
| #18 | `fix/mobile-18-title-normalizer` | `a3cf177` | `98bbf25` | `cargo test -p udeck-core strip_duplicated_artist_prefix` & `vitest run tests/mobile-title-normalizer.test.tsx` | 1 Rust + 1 TS failed -> 2/2 Rust + 4/4 Vitest | Fuzzy artist prefix/suffix removal (Damerau-Levenshtein ≤ 1 for ≥ 5 chars) + `"antes → depois"` preview. |
| #19 | `fix/mobile-19-search-artist-chips` | `c3b77db` | `1a1cfdf` | `cargo test -p udeck-core library_query` & `vitest run tests/mobile-search-artist-chips.test.tsx` | Compile fail / 4 TS failed -> 4/4 Rust + 24/24 Vitest | Artist suggestions & comma chips (OR, shared with Filtros) + `"X de Y faixas"` using total library count. |
| #20 | `fix/mobile-20-musicbrainz-panel-retry` | `61bc131` | `e3d7a8d` | `cargo test -p udeck-core musicbrainz` & `vitest run tests/mobile-musicbrainz-panel.test.tsx` | Compile fail / 5 TS failed -> 7/7 Rust + 5/5 Vitest | 1 req/s global queue, 503 retry (3 retries, `Retry-After`), compliant `User-Agent`, redesigned panel & 220 ms transitions. |

---

## 4. Test Specification (Post-Merge on `main`)

| # | What is guaranteed | Test file / command | Test type | Result |
| --- | --- | --- | --- | --- |
| 1 | Rust core (`udeck-core`): 126 unit tests + integration suites (`cover_search_tests`, `wave1_core_tests`, `wave2_scan_saf_tests`, `wave3_db_scan_tests`) | `cargo test -p udeck-core` | unit + integration | PASS (126/126 unit + all integration suites) |
| 2 | Design tokens & shared contracts | `pnpm test:tokens && pnpm test:contracts` | unit + typecheck | PASS |
| 3 | Desktop/Mobile UI suite (92/93 in parallel run + 12/12 `playback-ui.test.tsx` direct re-run after parallel CPU timeout) | `pnpm test:desktop` + `vitest run tests/playback-ui.test.tsx` | unit + component + integration | PASS (460/462 in parallel + 12/12 direct re-run) |
| 4 | Full TypeScript & Tauri Rust desktop compilation | `pnpm --filter @udeck/desktop typecheck && cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` | static typecheck | PASS |

---

## 5. Coverage & Known Gaps

- **No-mocks / device-only gaps:** Android native Kotlin/SAF/Media3 runtime behavior (`crates/tauri-plugin-udeck-android`) cannot be executed on a Linux host without an Android emulator/device; all Rust core logic, Tauri command signatures, and React/TypeScript UI/engine contracts are covered and verified on `main`.
- **Cross-branch integration fix (`08b23ed`):** Resolved `onPopState` overlay/route interaction in `App.tsx`, added `#duplicates` initial hydration `useEffect`, and aligned 5 legacy test expectations (`artist-albums-view`, `mobile-cover-white-bars`, `track-tag-editor-cover`, `mock-playback`, `musicbrainz-release-options`).

---

## 6. Merge Evidence (Reachable from `HEAD` on `main`)

All 15 feature/bugfix branches were merged into `main` via `--no-ff`:
- Wave 1: `b43d3ab` (`fix/mobile-01-chat-spacing`), `aa87c14` (`fix/mobile-03-queue-drag-index`), `dc43b80` (`fix/mobile-16-mobile-toast`), `69b925a` (`fix/mobile-18-title-normalizer`)
- Wave 2: `e0b4937` (`fix/mobile-02-download-retry`), `0b7330c` (`fix/mobile-06-multiselect-play-now`), `2051924` (`fix/mobile-15-cover-white-bars`), `969d33d` (`fix/mobile-20-musicbrainz-panel-retry`)
- Wave 3: `e11ddc0` (`fix/mobile-04-edit-from-player`), `fb33f0c` (`fix/mobile-13-tag-editor-keyboard`), `3e99942` (`fix/mobile-05-change-cover-flow`)
- Wave 4: `168d6b8` (`fix/mobile-17-batch-clear-fields`), `1b0a4ac` (`fix/mobile-14-preserve-scroll-on-save`)
- Wave 5: `5f7ae6c` (`fix/mobile-19-search-artist-chips`), `f24e63d` (`fix/mobile-07-shuffle-reorders-queue`)
