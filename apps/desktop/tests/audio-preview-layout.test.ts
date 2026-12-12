import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("audio preview layout", () => {
  it("keeps search intro, query, and result cards visibly separated and preview panel compact", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../src/styles.css"), "utf8");
    const queryRule = css.match(/\.search-query-label\s*\{([^}]+)\}/)?.[1] ?? "";
    const resultRule = css.match(/\.result-list\s*\{([^}]+)\}/)?.[1] ?? "";
    const audioRule = css.match(/\.youtube-audio-preview-panel\s*\{[^}]+\}/g)?.at(-1) ?? "";
    const previewSizingRule = css.match(/\.youtube-embed-preview,\s*\.youtube-audio-preview-panel\s*\{([^}]+)\}/)?.[1] ?? "";
    const previewWidthRule = css.match(/\.youtube-embed-preview\s*\{([^}]+)\}/)?.[1] ?? "";
    const mobileCardRule = css.match(/@media \(max-width: 760px\)[\s\S]*?\.result-card\s*\{([^}]+)\}/)?.[1] ?? "";
    const mobileActionsRule = css.match(/@media \(max-width: 760px\)[\s\S]*?\.result-actions\s*\{([^}]+)\}/)?.[1] ?? "";

    expect(queryRule).toContain("margin: 0;");
    expect(resultRule).toContain("margin-top: 8px;");
    expect(audioRule).toContain("align-items: stretch;");
    expect(audioRule).toContain("gap: 8px;");
    expect(audioRule).toContain("padding: 8px;");
    expect(previewSizingRule).toContain("height: auto;");
    expect(previewWidthRule).toContain("width: 100%;");
    expect(previewWidthRule).toContain("justify-content: stretch;");
    expect(mobileCardRule).toContain("flex-wrap: wrap;");
    expect(mobileActionsRule).toContain("flex: 1 1 100%;");
  });

  it("keeps the grid checkbox and volume slider hit targets at least 44px and disables bar motion when requested", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../src/styles.css"), "utf8");
    const checkboxRule = css.match(/\.library-grid-check-slot\s*\{([^}]+)\}/)?.[1] ?? "";
    const sliderRule = css.match(/\.wake-volume__input\s*\{([^}]+)\}/)?.[1] ?? "";
    const reducedMotion = css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\s*\}/g)?.join("\n") ?? "";

    expect(checkboxRule).toContain("height: 44px;");
    expect(css).toContain(".library-grid-card:hover .library-grid-check-slot");
    expect(css).toContain("width: 44px;");
    expect(sliderRule).toContain("height: 44px;");
    expect(sliderRule).toContain("min-height: 44px;");
    expect(reducedMotion).toContain(".wake-volume__bar");
    expect(reducedMotion).toContain("transition: none;");
  });

  it("scales Wake bars to available width with responsive spacing for seek and volume", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../src/styles.css"), "utf8");
    expect(css).toContain('.wake-volume[data-kind="seek"]');
    expect(css).toContain('--wake-bar-count: 36;');
    expect(css).toContain('--wake-bar-count: 72;');
    expect(css).toContain('--wake-bar-count: 96;');
    expect(css).toContain('.wake-volume[data-kind="volume"][data-density="compact"]');
    expect(css).toContain('--wake-bar-count: 16;');
    expect(css).toContain('--wake-bar-count: 20;');
    expect(css).toContain('--wake-bar-count: 24;');
    expect(css).toContain('.wake-volume[data-kind="volume"][data-density="wide"]');
    expect(css).toContain('--wake-bar-count: 32;');
    expect(css).toContain('--wake-bar-count: 40;');
    expect(css).toContain('--wake-bar-count: 48;');
    expect(css).toContain('width: var(--wake-bar-width);');
    expect(css).not.toContain('.wake-volume__bar {\n    width: 2px;');
    expect(css).toContain('.call-chip[data-status="running"] .call-chip__fill');
    expect(css).toContain('.call-chip[data-status="completed"] .call-chip__fill');
    expect(css).toContain('.call-chip[data-status="failed"] .call-chip__fill');
    expect(css).toContain('--color-error: #F07575;');
    expect(css).toContain('.call-chip[data-status="failed"] {');
    expect(css).toContain("@keyframes call-chip-wipe");
    expect(css).toContain(".now-playing-bar-content");
    expect(css).toContain(".now-playing-actions");
    expect(css).toContain("@media (max-width: 760px)");
    expect(css).toContain(".now-playing-controls {\n    grid-row: 2;");
    expect(css).toContain("@media (min-width: 560px) and (max-width: 767px)");
    expect(css).toContain(".now-playing-controls {\n    grid-column: 1 / -1;\n    grid-row: 2;");
    expect(css).toContain("@media (min-width: 768px) and (max-width: 1099px)");
  });
});
