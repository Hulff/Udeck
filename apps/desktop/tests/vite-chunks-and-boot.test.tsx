import fs from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BootLoadingScreen } from "../src/components/BootLoadingScreen";
import { dismissBootSplash } from "../src/lib/bootSplash";
import { getNodeModulePackageName, resolveManualChunk } from "../vite-chunks";

const DESKTOP_ROOT = path.resolve(__dirname, "..");

describe("vite-chunks", () => {
  it("extracts package name from pnpm peer-encoded paths without leaking peer deps", () => {
    expect(
      getNodeModulePackageName(
        "/repo/node_modules/.pnpm/vaul@1.1.2_react-dom@19.0.0_react@19.0.0/node_modules/vaul/dist/index.mjs",
      ),
    ).toBe("vaul");

    expect(
      getNodeModulePackageName(
        "/repo/node_modules/.pnpm/@radix-ui+react-dialog@1.1.6_react-dom@19.0.0_react@19.0.0/node_modules/@radix-ui/react-dialog/dist/index.mjs",
      ),
    ).toBe("@radix-ui/react-dialog");

    expect(
      getNodeModulePackageName(
        "C:\\repo\\node_modules\\.pnpm\\lucide-react@0.468.0_react@19.0.0\\node_modules\\lucide-react\\dist\\esm\\lucide-react.js",
      ),
    ).toBe("lucide-react");

    expect(getNodeModulePackageName("/repo/apps/desktop/src/App.tsx")).toBeNull();
  });

  it("assigns vendor chunks cleanly without putting UI/vaul/radix into vendor-react", () => {
    expect(
      resolveManualChunk(
        "/repo/node_modules/.pnpm/vaul@1.1.2_react-dom@19.0.0_react@19.0.0/node_modules/vaul/dist/index.mjs",
      ),
    ).toBe("vendor-ui");

    expect(
      resolveManualChunk(
        "/repo/node_modules/.pnpm/@radix-ui+react-dialog@1.1.6_react-dom@19.0.0/node_modules/@radix-ui/react-dialog/dist/index.mjs",
      ),
    ).toBe("vendor-ui");

    expect(
      resolveManualChunk(
        "/repo/node_modules/.pnpm/react@19.0.0/node_modules/react/index.js",
      ),
    ).toBe("vendor-react");

    expect(
      resolveManualChunk(
        "/repo/node_modules/.pnpm/react-dom@19.0.0_react@19.0.0/node_modules/react-dom/client.js",
      ),
    ).toBe("vendor-react");

    expect(
      resolveManualChunk(
        "/repo/node_modules/.pnpm/scheduler@0.25.0/node_modules/scheduler/index.js",
      ),
    ).toBe("vendor-react");

    expect(
      resolveManualChunk(
        "/repo/node_modules/.pnpm/lucide-react@0.468.0_react@19.0.0/node_modules/lucide-react/dist/esm/icons/play.js",
      ),
    ).toBe("vendor-icons");

    expect(
      resolveManualChunk(
        "/repo/node_modules/.pnpm/zod@3.24.0/node_modules/zod/lib/index.js",
      ),
    ).toBe("vendor-zod");

    expect(
      resolveManualChunk(
        "/repo/node_modules/.pnpm/@tanstack+react-virtual@3.15.2_react-dom@19.0.0/node_modules/@tanstack/react-virtual/dist/esm/index.js",
      ),
    ).toBe("vendor-virtual");

    expect(
      resolveManualChunk(
        "/repo/node_modules/.pnpm/clsx@2.1.1/node_modules/clsx/dist/clsx.mjs",
      ),
    ).toBeUndefined();
  });

  it("produces an acyclic ES module chunk graph when dist/assets exists", () => {
    const assetsDir = path.join(DESKTOP_ROOT, "dist", "assets");
    if (!fs.existsSync(assetsDir)) return;

    const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
    expect(jsFiles.length).toBeGreaterThan(0);

    const graph = new Map<string, string[]>();
    for (const file of jsFiles) {
      const code = fs.readFileSync(path.join(assetsDir, file), "utf-8");
      const deps = [...code.matchAll(/from\s*["']\.\/([^"']+\.js)["']/g)].map((m) => m[1]);
      graph.set(file, deps);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const cycles: string[][] = [];

    function dfs(node: string, stack: string[]) {
      if (visited.has(node)) return;
      if (visiting.has(node)) {
        cycles.push([...stack, node]);
        return;
      }
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) {
        dfs(dep, [...stack, node]);
      }
      visiting.delete(node);
      visited.add(node);
    }

    for (const node of graph.keys()) {
      dfs(node, []);
    }

    expect(cycles).toEqual([]);
  });
});

describe("BootLoadingScreen & dismissBootSplash", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.getElementById("udeck-boot-splash")?.remove();
  });

  it("renders the animated moving Udeck logo, wordmark, and label", () => {
    render(<BootLoadingScreen label="Inicializando biblioteca…" />);
    const container = screen.getByTestId("boot-loading-screen");
    expect(container).toHaveAttribute("role", "status");
    expect(container.querySelector(".udeck-wave-playing")).not.toBeNull();
    expect(screen.getByText("Udeck")).toBeInTheDocument();
    expect(screen.getByText("Inicializando biblioteca…")).toBeInTheDocument();
  });

  it("fades out and removes #udeck-boot-splash when dismissed", () => {
    vi.useFakeTimers();
    const splash = document.createElement("div");
    splash.id = "udeck-boot-splash";
    document.body.appendChild(splash);

    dismissBootSplash();
    expect(splash.classList.contains("is-hidden")).toBe(true);
    expect(splash.dataset.dismissed).toBe("1");

    vi.advanceTimersByTime(350);
    expect(document.getElementById("udeck-boot-splash")).toBeNull();
  });
});
