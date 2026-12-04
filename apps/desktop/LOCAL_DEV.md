# Browser local development

Run `pnpm --filter @udeck/desktop dev:local` from the repository root. The launcher starts the Python API on an OS-selected loopback port and Vite on a reserved loopback port. `UDECK_PYTHON` may point to the Python interpreter that has `core/python-api` dependencies installed.

The browser uses same-origin `/local-api/*` URLs. The Vite process strips that prefix, forwards the request to the API, and adds the ephemeral bearer credential on the server side. Do not put the credential in client code, `VITE_*` variables, URLs, or browser storage. The launcher allows only its exact `127.0.0.1:<port>` Host and exact UI Origin for proxied calls; the API receives that origin through the opt-in `UDECK_ALLOWED_ORIGINS` setting. API Host checks remain enabled.

For `HttpEngine`, the browser-side base URL should be `/local-api`; its browser fetch must omit Authorization so the launcher can add the credential. The current token-requiring engine constructor needs a proxy-aware mode before it can be used this way. This workflow is for local development only; it does not replace the Tauri sidecar credential handoff.
