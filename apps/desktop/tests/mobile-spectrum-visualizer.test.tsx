import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { PlayerView } from "../src/components/PlayerView";
import { MobileFullPlayer } from "../src/components/mobile/player/MobileFullPlayer";
import { PlayerWaveform } from "../src/components/mobile/player/PlayerWaveform";
import { UdeckLogo } from "../src/components/UdeckLogo";
import { WakeVolumeSlider } from "../src/components/WakeVolumeSlider";
import {
  clearTrackAudioProfileCache,
  setTrackAudioProfileCacheForTests,
} from "../src/hooks/useTrackAudioProfile";
import {
  applySnapshot,
  commitSeekDrag,
  resetPlaybackClockStore,
  type PlaybackStateInput,
  type QueueItemInput,
} from "../src/lib/playbackClock";

const SAMPLE_FRAMES_5BAND: number[][] = Array.from({ length: 90 }, (_, idx) => {
  if (idx < 30) return [240, 120, 60, 30, 15];
  if (idx < 60) return [30, 60, 220, 90, 40];
  return [10, 40, 80, 140, 255];
});

const SAMPLE_PEAKS: number[] = Array.from({ length: 128 }, (_, idx) =>
  idx < 64 ? 0.2 : 0.95,
);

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

describe("Static Track Waveform & Reactive CAVA UdeckLogo", () => {
  beforeEach(() => {
    resetPlaybackClockStore();
    clearTrackAudioProfileCache();
  });

  afterEach(() => {
    resetPlaybackClockStore();
    clearTrackAudioProfileCache();
    vi.restoreAllMocks();
  });

  it("renders static real waveform peaks in WakeVolumeSlider (desktop) and PlayerWaveform (mobile)", () => {
    const { container: desktopContainer, unmount } = render(
      <WakeVolumeSlider
        value={1}
        min={0}
        max={3}
        kind="seek"
        ariaLabel="Progresso da faixa"
        peaks={SAMPLE_PEAKS}
        onRangeChange={vi.fn()}
      />,
    );
    const desktopBars = desktopContainer.querySelectorAll<HTMLElement>(".wake-volume__bar");
    expect(desktopBars.length).toBeGreaterThanOrEqual(8);
    const firstBarHeight = Number.parseFloat(desktopBars[0]!.style.height);
    const lastBarHeight = Number.parseFloat(desktopBars[desktopBars.length - 1]!.style.height);
    expect(lastBarHeight).toBeGreaterThan(firstBarHeight);
    unmount();

    const { container: mobileContainer } = render(
      <PlayerWaveform
        trackId="t-spec-1"
        title="Spectrum Song"
        peaks={SAMPLE_PEAKS}
        fallbackDurationSec={3}
        disabled={false}
        onSeek={vi.fn()}
      />,
    );
    const mobileBars = mobileContainer.querySelectorAll<HTMLElement>(".mp-waveform [aria-hidden='true']");
    expect(mobileBars).toHaveLength(54);
    expect(Number.parseInt(mobileBars[50]!.style.height, 10)).toBeGreaterThan(
      Number.parseInt(mobileBars[5]!.style.height, 10),
    );
  });

  it("drives UdeckLogo 5 bars (CAVA style) at 30fps from audio frames and falls back to CSS when unloaded", () => {
    const baseTime = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(baseTime);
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

    // Without cached frames -> CSS fallback
    const { unmount } = render(<UdeckLogo playing={true} />);
    const fallbackLogo = screen.getByTestId("udeck-logo");
    expect(fallbackLogo).toHaveAttribute("data-cava-active", "false");
    expect(fallbackLogo.className).toContain("udeck-wave-playing");
    unmount();

    // With cached 5-band frames -> live CAVA bars
    setTrackAudioProfileCacheForTests("t-spec-1", {
      trackId: "t-spec-1",
      fps: 30,
      frames: SAMPLE_FRAMES_5BAND,
      waveformPeaks: SAMPLE_PEAKS,
    });

    render(<UdeckLogo playing={true} />);
    const liveLogo = screen.getByTestId("udeck-logo");
    expect(liveLogo).toHaveAttribute("data-cava-active", "true");

    const barsAt0 = screen.getAllByTestId("udeck-logo-bar");
    expect(barsAt0).toHaveLength(5);
    // At t=0 (frame 0): band 0 (240) > band 4 (15)
    expect(Number(barsAt0[0]!.getAttribute("height"))).toBeGreaterThan(
      Number(barsAt0[4]!.getAttribute("height")),
    );

    // Seek to 2.1s -> frame 63: band 4 (255) > band 0 (10)
    nowSpy.mockReturnValue(baseTime + 2100);
    act(() => {
      commitSeekDrag(2.1, baseTime + 2100);
    });
    const barsAt2s = screen.getAllByTestId("udeck-logo-bar");
    expect(Number(barsAt2s[4]!.getAttribute("height"))).toBeGreaterThan(
      Number(barsAt2s[0]!.getAttribute("height")),
    );
  });

  it("does not render a separate spectrum-visualizer bar above the seek bar in PlayerView or MobileFullPlayer", () => {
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
    expect(screen.queryByTestId("spectrum-visualizer")).not.toBeInTheDocument();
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
    expect(screen.queryByTestId("spectrum-visualizer")).not.toBeInTheDocument();
  });
});
