import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { PlayerView } from "../src/components/PlayerView";
import { useDeckChoreography } from "../src/components/desktop/player/useDeckChoreography";
import {
  applySnapshot,
  resetPlaybackClockStore,
  type PlaybackStateInput,
  type QueueItemInput,
} from "../src/lib/playbackClock";

const TRACKS: Track[] = Array.from({ length: 8 }, (_, idx) => ({
  id: `t-${idx + 1}`,
  title: `Track ${idx + 1}`,
  artist: `Artist ${idx + 1}`,
  album: "In Rainbows",
  year: 2007,
  duration_sec: 200 + idx * 10,
  codec: "flac",
  path: `/music/track-${idx + 1}.flac`,
  status: "present",
  coverRef: null,
}));

const QUEUE: QueueItemInput[] = TRACKS.map((t, idx) => ({
  songId: `song-${idx + 1}`,
  trackId: t.id,
  title: t.title,
  artist: t.artist,
  durationSec: t.duration_sec,
}));

const TRACKS_BY_ID = new Map(TRACKS.map((t) => [t.id, t]));

describe("Desktop Player (3D Disc Carousel, Studio Bar, Crate Queue & Choreography)", () => {
  beforeEach(() => {
    resetPlaybackClockStore();
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    resetPlaybackClockStore();
    vi.restoreAllMocks();
  });

  it("executes 4-act choreography on normal track change and Fast-Flip on rapid skips", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ idx, playing }) => useDeckChoreography(idx, playing),
      { initialProps: { idx: 0, playing: true } },
    );

    expect(result.current.phase).toBe("playing");

    // Pause keeps paused phase
    rerender({ idx: 0, playing: false });
    expect(result.current.phase).toBe("paused");
    rerender({ idx: 0, playing: true });
    expect(result.current.phase).toBe("playing");

    // Advance clock past fast-flip window (500ms) -> normal 4-act transition
    act(() => {
      vi.advanceTimersByTime(500);
    });
    rerender({ idx: 1, playing: true });
    expect(result.current.phase).toBe("stowing");
    expect(result.current.isFastFlip).toBe(false);

    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(result.current.phase).toBe("sliding");

    act(() => {
      vi.advanceTimersByTime(215);
    });
    expect(result.current.phase).toBe("deploying");

    act(() => {
      vi.advanceTimersByTime(185);
    });
    expect(result.current.phase).toBe("playing");

    // Rapid skip within < 340ms -> Fast-Flip
    rerender({ idx: 2, playing: true });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    rerender({ idx: 3, playing: true });
    expect(result.current.phase).toBe("fast-flip");
    expect(result.current.isFastFlip).toBe(true);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(result.current.phase).toBe("deploying");
    expect(result.current.isFastFlip).toBe(false);

    act(() => {
      vi.advanceTimersByTime(185);
    });
    expect(result.current.phase).toBe("playing");
  });

  it("renders 3D carousel, 3-column studio bar, full-bleed crate queue, and Focus Mode toggle", () => {
    const state: PlaybackStateInput = {
      status: "play",
      state: "play",
      songId: "song-3",
      trackId: "t-3",
      elapsedSec: 12,
      durationSec: 220,
      volume: 86,
      repeat: false,
      single: false,
      random: false,
      consume: false,
    };
    act(() => {
      applySnapshot(state, Date.now());
    });

    const onPlayIndex = vi.fn();
    const onMoveItem = vi.fn();
    const onToggleFocusMode = vi.fn();

    render(
      <PlayerView
        state={state}
        queue={QUEUE}
        tracksById={TRACKS_BY_ID}
        focusMode={false}
        onToggleFocusMode={onToggleFocusMode}
        onPlayIndex={onPlayIndex}
        onTogglePlayPause={vi.fn()}
        onNext={vi.fn()}
        onPrev={vi.fn()}
        onSeek={vi.fn()}
        onVolumeChange={vi.fn()}
        onToggleRepeat={vi.fn()}
        onToggleRandom={vi.fn()}
        onToggleConsume={vi.fn()}
        onMoveItem={onMoveItem}
        onRemoveItem={vi.fn()}
        onClearQueue={vi.fn()}
        onNavigateLibrary={vi.fn()}
        onNavigateSettings={vi.fn()}
      />,
    );

    const carousel = screen.getByTestId("desktop-disc-carousel");
    expect(carousel).toBeInTheDocument();
    expect(within(carousel).getByTestId("desktop-center-deck")).toBeInTheDocument();
    expect(within(carousel).getByTestId("desktop-vinyl-disc")).toBeInTheDocument();
    expect(within(carousel).getByTestId("desktop-tonearm")).toBeInTheDocument();

    const studioBar = screen.getByTestId("desktop-studio-bar");
    expect(within(studioBar).getByTestId("desktop-track-spectrum")).toBeInTheDocument();
    expect(within(studioBar).getByRole("button", { name: "Favoritar" })).toBeInTheDocument();
    expect(within(studioBar).getByRole("slider", { name: "Volume" })).toBeInTheDocument();

    const crateRail = screen.getByTestId("desktop-crate-rail");
    expect(within(crateRail).getByTestId("player-queue-row-0")).toHaveClass("is-played");
    expect(within(crateRail).getByTestId("player-queue-row-2")).toHaveClass("is-current");

    // Clicking a crate card updates the contextual bar without playing; "Tocar agora" plays it
    fireEvent.click(within(crateRail).getByTestId("player-queue-row-5"));
    expect(onPlayIndex).not.toHaveBeenCalled();

    const ctxBar = screen.getByTestId("crate-context-bar");
    expect(within(ctxBar).getByText("Track 6")).toBeInTheDocument();
    fireEvent.click(within(ctxBar).getByRole("button", { name: "Tocar agora" }));
    expect(onPlayIndex).toHaveBeenCalledWith(5);

    // Focus mode toggle button
    fireEvent.click(screen.getByTestId("desktop-focus-toggle"));
    expect(onToggleFocusMode).toHaveBeenCalledTimes(1);
  });
});
