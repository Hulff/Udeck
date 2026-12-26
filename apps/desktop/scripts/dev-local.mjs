import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Legacy core/python-api was removed when the backend moved to Rust (crates/udeck-core + Tauri).
// Keep an explicit override via UDECK_PYTHON_API_DIR only for historical/local experiments.
const apiDir = process.env.UDECK_PYTHON_API_DIR?.trim()
  ? resolve(process.env.UDECK_PYTHON_API_DIR)
  : null;
const token = randomBytes(32).toString("base64url");
const host = "127.0.0.1";

function reservePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, host, () => {
      const { port } = probe.address();
      probe.close((error) => error ? reject(error) : resolvePort(port));
    });
  });
}

function resolvePythonBinary(apiDir) {
  if (process.env.UDECK_PYTHON?.trim()) {
    return process.env.UDECK_PYTHON;
  }
  const candidates = [
    resolve(apiDir, ".venv/bin/python"),
    resolve(apiDir, ".venv/Scripts/python.exe"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return "python3";
}

function awaitApiReady(child) {
  return new Promise((resolveReady, reject) => {
    let buffer = "";
    const venvHint =
      "The legacy core/python-api sidecar was removed (backend moved to crates/udeck-core + Tauri).\n" +
      "Use `pnpm --filter @udeck/desktop tauri dev` for desktop development, or set UDECK_PYTHON_API_DIR to a compatible API directory.";
    const timeout = setTimeout(() => reject(new Error("Local API did not announce its port in time")), 15_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      clearTimeout(timeout);
      try {
        const info = JSON.parse(buffer.slice(0, newline));
        if (info.host !== host || !Number.isInteger(info.port) || info.port < 1) throw new Error("API announced an invalid loopback address");
        resolveReady(info);
      } catch (error) { reject(error); }
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(new Error(`Failed to start local API (${error.message}). ${venvHint}`));
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Local API exited before startup (code ${code ?? "unknown"}). ${venvHint}`));
    });
  });
}

function hostOriginGuard(expectedHost, expectedOrigin) {
  return {
    name: "udeck-local-dev-host-origin-guard",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const requestHost = req.headers.host;
        if (requestHost !== expectedHost) {
          res.statusCode = 403;
          res.end("Forbidden host");
          return;
        }
        if ((req.url ?? "").startsWith("/local-api/")) {
          const requestOrigin = req.headers.origin;
          const readOnlyWithoutOrigin = !requestOrigin && ["GET", "HEAD"].includes(req.method ?? "");
          if ((requestOrigin && requestOrigin !== expectedOrigin) || (!requestOrigin && !readOnlyWithoutOrigin)) {
            res.statusCode = 403;
            res.end("Forbidden origin");
            return;
          }
        }
        next();
      });
    },
  };
}

if (!apiDir || !existsSync(apiDir)) {
  console.error(
    "The legacy core/python-api directory no longer exists (backend migrated to Rust in crates/udeck-core + Tauri).\n" +
      "Run `pnpm --filter @udeck/desktop tauri dev` instead, or set UDECK_PYTHON_API_DIR to a compatible Python API directory."
  );
  process.exit(1);
}

const vitePort = await reservePort();
const origin = `http://${host}:${vitePort}`;
const python = resolvePythonBinary(apiDir);
const api = spawn(python, ["-m", "udeck_api", "--port", "0"], {
  cwd: apiDir,
  env: {
    ...process.env,
    UDECK_API_TOKEN: token,
    UDECK_ALLOWED_ORIGINS: origin,
  },
  stdio: ["ignore", "pipe", "inherit"],
});

let vite;
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  if (vite) await vite.close().catch(() => undefined);
  if (api.exitCode === null) api.kill("SIGTERM");
}
process.once("SIGINT", () => void shutdown().finally(() => process.exit(130)));
process.once("SIGTERM", () => void shutdown().finally(() => process.exit(143)));

try {
  const apiInfo = await awaitApiReady(api);
  const expectedHost = `${host}:${vitePort}`;
  vite = await createViteServer({
    configFile: resolve(desktopDir, "vite.config.ts"),
    plugins: [hostOriginGuard(expectedHost, origin)],
    server: {
      host,
      port: vitePort,
      strictPort: true,
      proxy: {
        "/local-api": {
          target: `http://${apiInfo.host}:${apiInfo.port}`,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/local-api/, ""),
          configure(proxy) {
            proxy.on("proxyReq", (proxyReq) => {
              proxyReq.setHeader("Authorization", `Bearer ${token}`);
              proxyReq.setHeader("Origin", origin);
              proxyReq.removeHeader("Cookie");
            });
          },
        },
      },
    },
  });
  await vite.listen();
  console.log(`Udeck local UI: ${origin}`);
  console.log("API credential stays inside the local launcher and API process.");
  console.log("Stop with Ctrl+C.");
} catch (error) {
  await shutdown();
  console.error(error instanceof Error ? error.message : "Unable to start local Udeck dev mode");
  process.exitCode = 1;
}
