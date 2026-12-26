# Browser local development (legacy note)

The legacy `core/python-api` sidecar has been removed and replaced by the native Rust backend (`crates/udeck-core` + Tauri `udeck://` protocol and IPC commands).

For active desktop development, run `pnpm --filter @udeck/desktop tauri dev` (or `pnpm --filter @udeck/desktop dev` for frontend-only Vite iteration) from the repository root.

`apps/desktop/scripts/dev-local.mjs` is kept only as a historical browser-proxy launcher; if you need to run it against an external compatible Python API checkout, set `UDECK_PYTHON_API_DIR` (and optionally `UDECK_PYTHON`).
