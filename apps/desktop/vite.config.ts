import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const tauriConfPath = fileURLToPath(new URL("./src-tauri/tauri.conf.json", import.meta.url));
const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf-8")) as { version?: string };
const appVersion = typeof tauriConf.version === "string" && tauriConf.version.trim()
  ? tauriConf.version.trim()
  : "dev";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __UDECK_APP_VERSION__: JSON.stringify(appVersion),
  },
  build: {
    sourcemap: true,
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
