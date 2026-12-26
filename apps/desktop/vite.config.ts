import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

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
