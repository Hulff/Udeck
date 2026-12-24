import { readFileSync } from "node:fs";
import path from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MobileFullPlayer } from "../src/components/mobile/player/MobileFullPlayer";
import type { QueueItemInput } from "../src/lib/playbackClock";

const SAMPLE_QUEUE: QueueItemInput[] = [
  { trackId: "t-1", title: "First Song", artist: "Artist A", durationSec: 180 },
  { trackId: "t-2", title: "Second Song", artist: "Artist B", durationSec: 200 },
];

describe("MobileFullPlayer 100% height layout", () => {
  it("fits within 100% viewport height without scroll until info drawer is opened, and flexes the disc stage", () => {
    const { container } = render(
      <MobileFullPlayer
        open={true}
        onClose={vi.fn()}
        title="First Song"
        artist="Artist A"
        album="Album One"
        durationSec={180}
        isPlaying={false}
        status="paused"
        random={false}
        repeatMode="off"
        consume={false}
        queue={SAMPLE_QUEUE}
        activeTrackId="t-1"
        onTogglePlayPause={vi.fn()}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onSeek={vi.fn()}
        onToggleRandom={vi.fn()}
        onToggleRepeat={vi.fn()}
        onToggleConsume={vi.fn()}
        onPlayIndex={vi.fn()}
        onMoveQueueItem={vi.fn()}
        onRemoveQueueItem={vi.fn()}
        onClearQueue={vi.fn()}
      />,
    );

    const body = container.querySelector(".mobile-full-player-body");
    expect(body).not.toBeNull();
    expect(body?.className).toContain("min-h-0");
    expect(body?.className).toContain("flex-1");
    expect(body?.className).toContain("overflow-y-hidden");

    const discStage = container.querySelector(".mp-disc-stage");
    expect(discStage).not.toBeNull();
    expect(discStage?.className).toContain("flex-1");

    // Opening info drawer enables vertical scrolling so details are never clipped
    const infoBtn = screen.getByRole("button", { name: "Detalhes do arquivo" });
    fireEvent.click(infoBtn);
    expect(body?.className).toContain("overflow-y-auto");
  });

  it("accounts for phone on-screen navigation bar (safe-area-inset-bottom) in mobile-ui.css", () => {
    const cssPath = path.resolve(__dirname, "../src/mobile-ui.css");
    const css = readFileSync(cssPath, "utf8");
    const match = css.match(/\.mobile-full-player-body\s*\{[^}]*\}/);
    expect(match).not.toBeNull();
    expect(match?.[0]).toMatch(/padding-bottom:\s*calc\(env\(safe-area-inset-bottom\)\s*\+/);
  });

  it("hides queue shelf and enlarges disc for a single track, and restores normal layout when a second track enters the queue", () => {
    const baseProps = {
      open: true,
      onClose: vi.fn(),
      title: "Solo Track",
      artist: "Solo Artist",
      album: "Solo Album",
      durationSec: 210,
      isPlaying: true,
      status: "playing" as const,
      random: false,
      repeatMode: "off" as const,
      consume: false,
      activeTrackId: "t-1",
      onTogglePlayPause: vi.fn(),
      onPrev: vi.fn(),
      onNext: vi.fn(),
      onSeek: vi.fn(),
      onToggleRandom: vi.fn(),
      onToggleRepeat: vi.fn(),
      onToggleConsume: vi.fn(),
      onPlayIndex: vi.fn(),
      onMoveQueueItem: vi.fn(),
      onRemoveQueueItem: vi.fn(),
      onClearQueue: vi.fn(),
    };

    const { rerender } = render(
      <MobileFullPlayer
        {...baseProps}
        queue={[SAMPLE_QUEUE[0]]}
      />,
    );

    const player = screen.getByTestId("mobile-full-player");
    expect(player.className).toContain("is-single-track");
    expect(screen.queryByRole("region", { name: "Fila de reprodução" })).toBeNull();
    expect(screen.queryByTestId("selected-disc-action-bar")).toBeNull();

    // Title, artist, and controls remain visible
    expect(screen.getAllByText("Solo Track").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Solo Artist").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Pausar" })).toBeInTheDocument();

    // Adding a second track restores normal layout with queue shelf
    rerender(
      <MobileFullPlayer
        {...baseProps}
        queue={SAMPLE_QUEUE}
      />,
    );

    expect(player.className).not.toContain("is-single-track");
    expect(screen.getByRole("region", { name: "Fila de reprodução" })).toBeInTheDocument();
    expect(screen.getByTestId("selected-disc-action-bar")).toBeInTheDocument();
  });
});
