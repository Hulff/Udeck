import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const srcDir = path.resolve(process.cwd(), "src");
const udeckThemeCss = fs.readFileSync(path.join(srcDir, "udeck-theme.css"), "utf8");
const mobileUiCss = fs.readFileSync(path.join(srcDir, "mobile-ui.css"), "utf8");

describe("AlbumPlanCard mobile layout (F-25)", () => {
  it("removes double scroll max-height on .tracks-scroll", () => {
    const match = udeckThemeCss.match(/\.tracks-scroll\s*\{[^}]*\}/);
    expect(match).toBeTruthy();
    expect(match![0]).not.toMatch(/max-height\s*:\s*320px/);
  });

  it("removes ghost 44px fifth column from .plan-track grid", () => {
    const match = udeckThemeCss.match(/\.plan-track\s*\{[^}]*\}/);
    expect(match).toBeTruthy();
    expect(match![0]).not.toMatch(/grid-template-columns\s*:[^;]*44px/);
  });

  it("zeros .modal-backdrop padding and .plan-footer margin-top on mobile with safe-area padding-bottom", () => {
    expect(mobileUiCss).toMatch(/\.modal-backdrop\s*\{[^}]*padding\s*:\s*0/);
    expect(mobileUiCss).toMatch(/\.plan-footer\s*\{[^}]*margin-top\s*:\s*0/);
    expect(mobileUiCss).toMatch(
      /\.plan-footer\s*\{[^}]*padding-bottom\s*:\s*calc\(\s*12px\s*\+\s*env\(\s*safe-area-inset-bottom\s*,\s*0px\s*\)\s*\)/,
    );
  });
});
