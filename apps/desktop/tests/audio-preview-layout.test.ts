import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const readNormalized = (relPath: string) =>
  fs.readFileSync(path.resolve(__dirname, relPath), "utf8").replace(/\r\n/g, "\n");

describe("audio preview layout", () => {
  it("keeps search intro, query, and result cards visibly separated and preview panel compact", () => {
    const css = readNormalized("../src/styles.css");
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
    const css = readNormalized("../src/styles.css");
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
    const css = readNormalized("../src/styles.css");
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

  it("keeps dock controls accessible with compact expandable wings on large/medium and bottom-row queue on mobile", () => {
    const css = readNormalized("../src/styles.css");
    const component = readNormalized("../src/components/NowPlayingBar.tsx");
    expect(css).toContain("container-type: inline-size;");
    expect(css).toContain("@container now-playing-dock (min-width: 1120px)");
    expect(css).toContain("@container now-playing-dock (min-width: 700px) and (max-width: 1119px)");
    expect(css).toContain("flex-direction: row;");
    expect(css).toContain("@container now-playing-dock (max-width: 699px)");
    expect(css).toContain("flex-direction: column;");
    expect(css).toContain(".now-playing-dock-side--right { order: 2; }");
    expect(css).toContain(".now-playing-dock-side--left { order: 3; }");
    expect(css).toContain(".now-playing-actions { width: 100%; justify-content: space-between;");
    expect(css).toContain(".now-playing-dock.is-open .now-playing-dock-side");
    expect(css).toContain(".now-playing-dock:has(:focus-visible) .now-playing-dock-side");
    expect(css).toContain(".now-playing-core-progress");
    expect(css).toMatch(/\.now-playing-dock-container--floating\s*\{[^}]*position:\s*fixed;/);
    expect(css).not.toContain("padding-bottom: var(--dock-h, 96px);");
    expect(css).toContain("transition: width 280ms cubic-bezier(.2,.7,.2,1)");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain(".now-playing-volume-slider::-webkit-slider-runnable-track");
    expect(css).toContain("width: 80px;");
    expect(css).toContain("height: 4px;");
    expect(css).toContain("min-width: 44px;");
    expect(css).toContain("min-height: 44px;");

    for (const control of ["track", "previous", "play", "next", "duration", "random", "repeat", "mute", "volume", "queue"]) {
      expect(component).toContain(`data-dock-control="${control}"`);
    }
    expect(component).not.toContain('data-dock-control="pin"');
    expect(component).toContain('dataDockControl="seek"');
    expect(component).not.toContain("hidden={!isExpanded}");
    expect(component).not.toContain("Expandir controles do player");
    const slider = readNormalized("../src/components/WakeVolumeSlider.tsx");
    expect(slider).toContain("Math.max(8, Math.floor(width / 4))");
    expect(slider).toContain("Math.floor(index * totalPeaks / barCount)");
    expect(slider).toContain("Math.max(1.5, barStep - 1.5)");

    const dockRules = css.slice(css.lastIndexOf(".now-playing-dock-container {"));
    expect(dockRules).not.toContain(".now-playing-dock .now-playing-actions[hidden]");
    expect(dockRules).not.toContain("[hidden]");
    expect(dockRules).toContain("@media (max-width: 760px)");
  });
});
