# Udeck: common errors

Known bugs and failure modes, with symptom, likely cause and fix. Update this file whenever a new one is found. Status: `fixed`, `open`, `suspected`.

## 1. YouTube and yt-dlp

### 1.1 "Sign in to confirm you're not a bot" (fixed)
- **Symptom:** download fails at 0% with the anti-bot message.
- **Causes:** no cookies, rotated cookies, or no JS runtime.
- **Fix:**
  - Set `UDECK_YTDLP_COOKIES_FROM_BROWSER=firefox` (or `browser:profile`) or `UDECK_YTDLP_COOKIES_FILE=/path/cookies.txt`.
  - Install a JS runtime (`deno`; or `nodejs` with `js_runtimes`).
  - Keep yt-dlp updated in the venv: `pip install -U "yt-dlp[default]"`.
- **Verify directly:** `.venv/bin/python -m yt_dlp --cookies <file> -F "<URL>"`.

### 1.2 "Account cookies are no longer valid" (fixed)
- **Cause:** the browser rotated the session, so the cookies read by yt-dlp are dead.
- **Fix:** log in inside a private window, open `youtube.com/robots.txt`, export `cookies.txt`, close the window without browsing more. Prefer a secondary account.

### 1.3 "No supported JavaScript runtime could be found" (fixed)
- **Cause:** deno/node missing, or not in the PATH of the process that starts the API.
- **Fix:** install deno and make sure `dev:local` passes the PATH to the Python process.

### 1.4 Other yt-dlp failures (suspected)
- Private, age-restricted, geo-blocked or removed videos.
- Live streams and premieres that never finish.
- ffmpeg missing, so audio extraction fails after the download.
- VPN/proxy/datacenter IP increases anti-bot blocks.
- Too many concurrent downloads trigger rate limits.

## 2. Library and tracks

### 2.1 "Track not found: <id>" on re-download or repeat (fixed)
- **Symptom:** error like `Track not found: f6a03325994b` when the same track is downloaded again.
- **Root cause:** `jobs.py` generated a random `uuid4` `track_id` on every download while `db.upsert_track` kept the existing `id` on `ON CONFLICT(path)`, causing `write_track_tags(db, track_id, ...)` to look up a nonexistent ID.
- **Fix:** `jobs.py` uses a deterministic `sha256` ID (`video_id:format` or `path`), `db.upsert_track` returns the actual persisted `id`, and `/api/duplicates/apply` returns HTTP 404 (`"Faixa não encontrada. Atualize a biblioteca."`) on `KeyError`.

### 2.2 Same track downloaded twice (fixed)
- `JobManager.start_job` reuses an already-active job for the same `(source_url, format)` to prevent concurrent `.part` writes.
- `download_audio` sets `"overwrites": True` in `yt-dlp` options so re-downloads overwrite cleanly instead of stalling.
- `move_tracks_to_trash` appends a unique suffix to `.trash` filenames to avoid collisions.

### 2.2b Stale library, no refresh (fixed)
- **Fix:** `main.tsx` automatically refetches the active view on SSE download completion (`status === "done"`), on window `focus`, and after mutations; added a 44 px **Atualizar** button (`RefreshCw`) on Biblioteca, Duplicados, and Histórico; `Track not found` errors trigger an automatic refresh and toast (`"Biblioteca atualizada"`).

### 2.3 Files and names (suspected)
- Invalid characters or emoji in titles break the filename.
- Titles too long for the filesystem.
- Different tracks with the same title (remaster vs original) overwrite each other.
- Missing or wrong tags (channel name used as artist).
- Wrong output folder or permissions.

## 3. Queue and jobs

- A job stays at "Na fila" or 0% after an error, with no timeout.
- Progress goes backwards, or reaches 100% before post-processing ends.
- Cancel does not kill the yt-dlp subprocess.
- Closing the app mid-download leaves orphan processes and `.part` files.
- Several quick clicks on "Baixar" enqueue duplicates (no debounce, button not disabled).
- No concurrency limit.
- Live events stream (SSE/WebSocket) reconnects and creates duplicate cards.

## 4. UI

### 4.1 Download card layout (fixed)
- "M4A · 0%" wrapped into three lines, and the long error text crowded the buttons.
- **Fix:** nowrap label, error on its own line, 2-line clamp with Expandir and Copiar.

### 4.2 Downloads list clipped (fixed)
- The list container has a fixed height with hidden overflow, so cards are cut mid-card.
- The first card goes under the "API local conectada" banner.
- No visible scrollbar or fade.
- **Fix:** `max-height: min(40vh, 360px)` with `.download-list` scroll container (`overflow-y: auto`), sticky header, themed scrollbar/fade, and banner in normal flow.

### 4.3 Confirmation message (fixed)
- "Download confirmado e adicionado à fila" is an inline, full-green, two-line box with a small X.
- **Fix:** non-flow fixed `<Toaster />` using `DESIGN.md` tokens, `CircleCheck` in `accent`, `44 px` dismiss button with `aria-label`, 4s auto-dismiss with hover/focus pause, `Esc` support, and `aria-live="polite"`.

### 4.4 Other UI issues (open or suspected)
- The user bubble is clipped under the Downloads panel.
- "Usar demonstração" is cut off at narrow widths.
- Counters ("1 item", "Duplicados") do not update after deleting.
- A deleted item comes back after reload (not persisted).
- A toast or confirmation appears even when the enqueue failed.

## 5. Search and chat

- Typos ("devils fles") return the wrong result, with no "did you mean".
- "Nenhum destes · tentar ao vivo" gives no loading feedback.
- External titles and channels must always be rendered as plain text, never HTML or instructions (DESIGN.md §7).

## 6. Album & Latest Releases (v1.1)

- **MusicBrainz rate limit / offline:** Lookups share a `1 req/s` limiter and retry backoff with SQLite cache (`album_cache`). When offline without a fresh cache hit, `/api/albums/*` and `/api/artists/*` return a friendly pt-BR `503` error instead of crashing; "últimos lançamentos" also exposes a `youtube_fallback_query` action when MusicBrainz lacks recent catalog dates.
- **Ambiguous track match in album batches:** When `ytsearch` scores below the similarity threshold against the expected artist/title/duration, the job pauses in `needs_review` with candidate results so the user chooses before downloading the wrong track.
- **Intent parser fallthrough:** Run `core/python-api/.venv/bin/python core/python-api/scripts/intent_fallthrough_report.py` with `UDECK_DIAGNOSTIC_INTENT_LOG=1` to inspect unmatched inputs and manual `"Entendi:"` slot corrections before enabling optional Phase 4 LLM.

## 7. Debug checklist

1. Run yt-dlp directly in the venv with `-v` and the same cookies.
2. Check the yt-dlp version and that `deno --version` works from the same shell.
3. Check that env vars reach the Python process (`UDECK_*`).
4. Look for leftover `.part` and `.ytdl` files in the output folder.
5. Compare the ID shown in the UI with the IDs in the library index.
6. Reproduce with a clean library, then with a duplicate.
7. Never log cookie contents, and keep `cookies.txt` in `.gitignore`.
