import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { SpectrumVisualizer, type TrackSpectrumData } from "../src/components/SpectrumVisualizer";
import { PlayerView } from "../src/components/PlayerView";
import { MobileFullPlayer } from "../src/components/mobile/player/MobileFullPlayer";
import {
  applySnapshot,
  commitSeekDrag,
  resetPlaybackClockStore,
  type PlaybackStateInput,
  type QueueItemInput,
} from "../src/lib/playbackClock";

function makeFrame(fill: number, highlightBand: number, highlightVal: number): number[] {
  const arr = new Array<number>(24).fill(fill);
  arr[highlightBand] = highlightVal;
  return arr;
}

const SAMPLE_SPECTRUM: TrackSpectrumData = {
  trackId: "t-spec-1",
  fps: 30,
  bands: 24,
  frames: Array.from({ length: 90 }, (_, idx) => {
    if (idx < 30) return makeFrame(20, 2, 180);
    if (idx < 60) return makeFrame(40, 10, 220);
    return makeFrame(60, 20, 250);
  }),
};

const SAMPLE_TRACK: Track = {
  id: "t-spec-1",
  title: "Spectrum Song",
  artist: "Synth Artist",
  album: "Waveforms",
  year: 2025,
  duration_sec: 3,
  codec: "wav",
  path: "/music/spectrum.wav",
  status: "present",
  coverRef: null,
};

const SAMPLE_QUEUE: QueueItemInput[] = [
  { trackId: "t-spec-1", title: "Spectrum Song", artist: "Synth Artist", durationSec: 3 },
];

describe("Cross-platform SpectrumVisualizer", () => {
  beforeEach(() => {
    resetPlaybackClockStore();
  });

  afterEach(() => {
    resetPlaybackClockStore();
    vi.restoreAllMocks();
  });

  it("renders 24 bars and synchronizes bar heights to Math.floor(elapsedSec * fps) on play, pause, and seek", () => {
    const baseTime = 1_700_000_000_000;
    const playingState: PlaybackStateInput = {
      status: "play",
      state: "play",
      trackId: "t-spec-1",
      elapsedSec: 0,
      durationSec: 3,
      volume: 80,
      repeat: false,
      single: false,
      random: false,
      consume: false,
    };

    act(() => {
      applySnapshot(playingState, baseTime);
    });

    render(<SpectrumVisualizer trackId="t-spec-1" spectrum={SAMPLE_SPECTRUM} isPlaying={true} />);

    const bars = screen.getAllByTestId("spectrum-bar");
    expect(bars).toHaveLength(24);
    // At elapsedSec = 0 -> frame 0 -> band 2 has 180, band 10 has 20
    expect(bars[2]).toHaveAttribute("data-value", "180");
    expect(bars[10]).toHaveAttribute("data-value", "20");

    // Simulate seek to 1.2s -> frame Math.floor(1.2 * 30) = 36 -> band 10 has 220
    act(() => {
      commitSeekDrag(1.2, baseTime + 1200);
    });
    const barsAfterSeek = screen.getAllByTestId("spectrum-bar");
    expect(barsAfterSeek[10]).toHaveAttribute("data-value", "220");
    expect(barsAfterSeek[10].style.height).not.toBe(barsAfterSeek[0].style.height);

    // Pause at 2.1s -> frame Math.floor(2.1 * 30) = 63 -> band 20 has 250
    act(() => {
      applySnapshot({ ...playingState, status: "pause", state: "pause", elapsedSec: 2.1 }, baseTime + 2100);
    });
    const barsPaused = screen.getAllByTestId("spectrum-bar");
    expect(barsPaused[20]).toHaveAttribute("data-value", "250");
  });

  it("advances frames at ~30fps via requestAnimationFrame while playing", () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const baseTime = 1_700_000_000_000;
    vi.spyOn(Date, "now").mockReturnValue(baseTime);

    act(() => {
      applySnapshot(
        {
          status: "play",
          state: "play",
          trackId: "t-spec-1",
          elapsedSec: 0,
          durationSec: 3,
          volume: 80,
          repeat: false,
          single: false,
          random: false,
          consume: false,
        },
        baseTime,
      );
    });

    render(<SpectrumVisualizer trackId="t-spec-1" spectrum={SAMPLE_SPECTRUM} isPlaying={true} />);
    expect(screen.getAllByTestId("spectrum-bar")[2]).toHaveAttribute("data-value", "180");

    // Advance wall clock by 1.2s without a new snapshot and trigger RAF tick (>= 33ms)
    vi.spyOn(Date, "now").mockReturnValue(baseTime + 1200);
    act(() => {
      const cb = rafCallbacks.shift();
      cb?.(40);
    });

    // At 1.2s -> frame 36 -> band 10 has 220
    expect(screen.getAllByTestId("spectrum-bar")[10]).toHaveAttribute("data-value", "220");
  });

  it("renders SpectrumVisualizer in both PlayerView (desktop) and MobileFullPlayer (mobile)", () => {
    const tracksById = new Map<string, Track>([["t-spec-1", SAMPLE_TRACK]]);
    const state: PlaybackStateInput = {
      status: "play",
      state: "play",
      trackId: "t-spec-1",
      elapsedSec: 0.5,
      durationSec: 3,
      volume: 80,
      repeat: false,
      single: false,
      random: false,
      consume: false,
    };

    const { unmount } = render(
      <PlayerView
        state={state}
        queue={SAMPLE_QUEUE}
        tracksById={tracksById}
        onPlayIndex={vi.fn()}
        onTogglePlayPause={vi.fn()}
        onNext={vi.fn()}
        onPrev={vi.fn()}
        onSeek={vi.fn()}
        onVolumeChange={vi.fn()}
        onToggleRepeat={vi.fn()}
        onToggleRandom={vi.fn()}
        onToggleConsume={vi.fn()}
        onMoveItem={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearQueue={vi.fn()}
        onNavigateLibrary={vi.fn()}
        onNavigateSettings={vi.fn()}
      />,
    );
    expect(screen.getByTestId("spectrum-visualizer")).toBeInTheDocument();
    expect(screen.getAllByTestId("spectrum-bar")).toHaveLength(24);
    unmount();

    render(
      <MobileFullPlayer
        open={true}
        onClose={vi.fn()}
        track={SAMPLE_TRACK}
        title="Spectrum Song"
        artist="Synth Artist"
        album="Waveforms"
        durationSec={3}
        isPlaying={true}
        status="play"
        random={false}
        repeatMode="off"
        consume={false}
        queue={SAMPLE_QUEUE}
        activeTrackId="t-spec-1"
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
    expect(screen.getByTestId("spectrum-visualizer")).toBeInTheDocument();
    expect(screen.getAllByTestId("spectrum-bar")).toHaveLength(24);
  });
});
