import fs from "node:fs";
import path from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlayerPod } from "../src/components/mobile/PlayerPod";

const mobileUiCss = fs.readFileSync(path.resolve(process.cwd(), "src/mobile-ui.css"), "utf8");

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove("has-floating-player");
});

describe("Floating PlayerPod scroll clearance", () => {
  it("toggles has-floating-player class on documentElement while mounted", () => {
    const noop = vi.fn();
    const { unmount } = render(
      <PlayerPod
        title="Dreams"
        artist="Fleetwood Mac"
        isPlaying={false}
        queueCount={3}
        onTogglePlayPause={noop}
        onPrev={noop}
        onNext={noop}
        onExpand={noop}
        onOpenQueue={noop}
      />,
    );

    expect(document.documentElement.classList.contains("has-floating-player")).toBe(true);
    unmount();
    expect(document.documentElement.classList.contains("has-floating-player")).toBe(false);
  });

  it("reserves extra bottom clearance in mobile-ui.css when floating player is active", () => {
    expect(mobileUiCss).toMatch(/\.has-floating-player\s*\{[^}]*--floating-player-clearance\s*:/);
    expect(mobileUiCss).toMatch(/--mobile-bottom-offset\s*:[^;]*var\(--floating-player-clearance/);
    expect(mobileUiCss).toMatch(/\.conversation\s*\{[^}]*padding-bottom\s*:/);
  });
});
