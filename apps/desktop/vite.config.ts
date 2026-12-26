import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolveManualChunk } from "./vite-chunks";

const pkgJsonPath = fileURLToPath(new URL("./package.json", import.meta.url));
const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf-8")) as { version?: string };
const appVersion = typeof pkgJson.version === "string" && pkgJson.version.trim()
  ? pkgJson.version.trim()
  : "dev";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __UDECK_APP_VERSION__: JSON.stringify(appVersion),
  },
  build: {
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: resolveManualChunk,
      },
    },
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
  },
});
