# Browser local development

Run `pnpm --filter @udeck/desktop dev:local` from the repository root. The launcher starts the Python API on an OS-selected loopback port and Vite on a reserved loopback port. `UDECK_PYTHON` may point to the Python interpreter that has `core/python-api` dependencies installed.

The browser uses same-origin `/local-api/*` URLs. The Vite process strips that prefix, forwards the request to the API, and adds the ephemeral bearer credential on the server side. Do not put the credential in client code, `VITE_*` variables, URLs, or browser storage. The launcher allows only its exact `127.0.0.1:<port>` Host and exact UI Origin for proxied calls; the API receives that origin through the opt-in `UDECK_ALLOWED_ORIGINS` setting. API Host checks remain enabled.

Configure the browser engine as `new HttpEngine({ baseUrl: "/local-api" })`; this proxy mode omits the Authorization header so the launcher can add the credential. The launcher allows requests without an Origin header only for GET/HEAD (some same-origin browser GETs omit it), requires its exact Origin for other methods, rejects any supplied foreign Origin, and checks the exact Host on every request. This workflow is for local development only; it does not replace the Tauri sidecar credential handoff.
