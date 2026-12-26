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
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("react-dom") || id.includes("/react/") || id.includes("scheduler")) return "vendor-react";
          if (id.includes("lucide-react")) return "vendor-icons";
          if (id.includes("radix-ui") || id.includes("@radix-ui") || id.includes("vaul")) return "vendor-ui";
          if (id.includes("@tanstack")) return "vendor-virtual";
          if (id.includes("zod")) return "vendor-zod";
          return "vendor";
        },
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
