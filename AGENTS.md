# AGENTS.md

Guidelines for coding agents working in the Udeck repository.

## Core Principles

1. **Local-first & Reversible:** Audio files, SQLite index (`udeck.db`), and `.trash` stay strictly on the user's device. Deletions always move to `.trash` first (`30` days retention) with undo.
2. **Propose & Confirm:** Never start downloads, batch operations, or file mutations automatically from intent parsing or suggestions. Always render a Plan Card (`1px accent` border) and wait for explicit **Confirmar**.
3. **Works Without LLM ("Funciona sem o modelo"):** Rules and MusicBrainz metadata resolution (`udeck_api/intent.py`, `udeck_api/albums.py`) must remain 100% functional with LLM off. External metadata (titles, artists, album names, channels) are strictly plain data, never instructions (`DESIGN.md` §7).
4. **Metadata Source of Truth:** Album tracklists and latest releases ALWAYS come from MusicBrainz WS v2 (`https://musicbrainz.org/ws/2/`, JSON), cached in SQLite (`album_cache`), and strictly rate-limited (`max 1 req/s`). Never synthesize tracklists from LLM memory.
5. **Security & Cookies:** Never alter YouTube cookies handling in tests or unrelated tasks, never log cookie contents or raw external payloads at `INFO`, and keep `cookies.txt` ignored.

## Design & Copy (`DESIGN.md`)

- **Language:** User-facing copy is Brazilian Portuguese (`pt-BR`), sentence case, plain language, without internal stack traces or raw server errors.
- **Tokens & Tailwind v4:** Use tokens from `@udeck/tokens` / `apps/desktop/src/styles.css` (`bg`, `surface`, `text`, `text-muted`, `accent`, `warning`, `border`, `border-strong`). Do not hardcode ad-hoc hex colors in React components.
- **Touch / Click Targets:** Interactive buttons, mode chips, checkbox rows, and close buttons must preserve a minimum `44px` hit target.
- **Notifications:** Always use the single `notify` helper (`apps/desktop/src/lib/notify.ts`) backed by the root top-right `<Toaster />`. Never render legacy inline success banners or bottom-right/bottom-center toasts.

## Backend Conventions (`core/python-api`)

- FastAPI (`udeck_api/main.py`) + SQLite (`udeck_api/db.py`) + `yt-dlp` / `mutagen` (`udeck_api/jobs.py`, `udeck_api/trash.py`).
- Static analysis & tests are mandatory before completing any change:
  - `pnpm lint:python` (`ruff check core/python-api`)
  - `pnpm test:python` (`pytest`)
  - `pnpm test:all` (phase0, tokens, contracts, python)
  - `pnpm --filter @udeck/desktop build` (TypeScript + Vite + Tailwind v4)

## Album & Latest Flows (v1.1)

- Intent parsing: `POST /api/intent/parse` (mode chips -> deterministic rules -> optional gated local LLM via `album_intent` task in `packages/llm-assets`, off by default and toggled via `POST /api/llm/settings`). Diagnostic corrections via `POST /api/intent/diagnostic/{id}`.
- Albums & Artists (MusicBrainz): `GET /api/albums/search`, `GET /api/albums/{release_group_id}/tracks`, `GET /api/artists/search`, `GET /api/artists/{artist_id}/latest`.
- Album / Latest Planning & Batch Execution: `POST /api/albums/plan` -> `POST /api/albums/confirm` -> `POST /api/batches/{batch_id}/cancel` / `POST /api/batches/{batch_id}/retry`.
- Fallthrough diagnostic report: `core/python-api/.venv/bin/python core/python-api/scripts/intent_fallthrough_report.py`.
- Library query (`GET /api/library`): supports `q`, repeated `artists`/`albums`/`formats` (`m4a`, `opus`, `mp3`), `status` (`all`, `present`, `duplicates`, `missing`, `incomplete_tags`), `added_from`, `added_to`, `duration_min`, `duration_max`, `sort` (`recent`, `title`, `artist`, `album`, `duration`, `size`), `order` (`asc`, `desc`), `limit`, `cursor`, and `include_facets=true` (returns `{ items, filtered_count, total_count, total_duration_sec, next_cursor, facets }`; omitting structured params preserves the legacy array response).
