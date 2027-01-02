import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatErrorLog } from "../src/lib/notify";

describe("wave1b: derive appVersion from workspace Cargo.toml single source of truth", () => {
  const originalVersion = (globalThis as { __UDECK_APP_VERSION__?: string }).__UDECK_APP_VERSION__;

  afterEach(() => {
    if (originalVersion === undefined) {
      delete (globalThis as { __UDECK_APP_VERSION__?: string }).__UDECK_APP_VERSION__;
    } else {
      (globalThis as { __UDECK_APP_VERSION__?: string }).__UDECK_APP_VERSION__ = originalVersion;
    }
  });

  it("uses __UDECK_APP_VERSION__ when defined instead of hardcoded 3.0.0", () => {
    (globalThis as { __UDECK_APP_VERSION__?: string }).__UDECK_APP_VERSION__ = "4.11.0";
    const log = formatErrorLog("plan_album", new Error("Falhou"));
    expect(log).toContain("appVersion: 4.11.0");
    expect(log).not.toContain("appVersion: 3.0.0");
  });

  it("falls back safely to dev when __UDECK_APP_VERSION__ is undefined in tests", () => {
    delete (globalThis as { __UDECK_APP_VERSION__?: string }).__UDECK_APP_VERSION__;
    const log = formatErrorLog("plan_album", new Error("Falhou"));
    expect(log).not.toContain("appVersion: 3.0.0");
    expect(log).toContain("appVersion: dev");
  });

  it("keeps apps/desktop/package.json, tauri.conf.json pointer, vite.config.ts, and root Cargo.toml in sync", () => {
    const pkgJsonPath = path.resolve(import.meta.dirname, "../package.json");
    const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf-8")) as { version?: string };
    expect(pkgJson.version).toBe("4.11.0");

    const tauriConfPath = path.resolve(import.meta.dirname, "../src-tauri/tauri.conf.json");
    const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf-8")) as { version?: string };
    expect(tauriConf.version).toBe("../package.json");

    const rootCargoPath = path.resolve(import.meta.dirname, "../../../Cargo.toml");
    const rootCargo = fs.readFileSync(rootCargoPath, "utf-8");
    expect(rootCargo).toMatch(/\[workspace\.package\][\s\S]*version\s*=\s*"4\.11\.0"/);

    const viteConfigPath = path.resolve(import.meta.dirname, "../vite.config.ts");
    const source = fs.readFileSync(viteConfigPath, "utf-8");
    expect(source).toContain("./package.json");
    expect(source).toContain("__UDECK_APP_VERSION__");
  });
});
