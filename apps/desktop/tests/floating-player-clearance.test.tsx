import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlayerPod } from "../src/components/mobile/PlayerPod";

const mobileUiCss = fs.readFileSync(path.resolve(process.cwd(), "src/mobile-ui.css"), "utf8");

afterEach(() => {
  cleanup();
  window.localStorage.clear();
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
    expect(mobileUiCss).toMatch(/\.has-floating-player\s*\{[^}]*--floating-player-clearance\s*:\s*88px/);
    expect(mobileUiCss).toMatch(/--mobile-bottom-offset\s*:[^;]*var\(--floating-player-clearance/);
    expect(mobileUiCss).toMatch(/\.conversation\s*\{[^}]*padding-bottom\s*:/);
  });

  it("remembers dragged position in localStorage and restores it on remount", () => {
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

    const bubble = screen.getByTestId("pod-bubble");
    fireEvent.pointerDown(bubble, { pointerId: 1, button: 0, clientX: 960, clientY: 600 });
    fireEvent.pointerMove(bubble, { pointerId: 1, clientX: 20, clientY: 140 });
    fireEvent.pointerUp(bubble, { pointerId: 1, clientX: 20, clientY: 140 });

    const savedRaw = window.localStorage.getItem("udeck.mobile.playerPodPos.v1");
    expect(savedRaw).toBeTruthy();
    const saved = JSON.parse(savedRaw!) as { side: string; yRatio: number };
    expect(saved.side).toBe("left");
    expect(saved.yRatio).toBeLessThan(0.5);

    const transformBeforeUnmount = bubble.style.transform;
    unmount();

    render(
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
    expect(screen.getByTestId("pod-bubble").style.transform).toBe(transformBeforeUnmount);
  });
});
