import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { NowPlayingBar } from "../src/components/NowPlayingBar";
import { PlayerView } from "../src/components/PlayerView";
import { formatClock, formatRemainingClock } from "../src/lib/media";
import {
  computeDisplayedElapsed,
  playbackClockStore,
  resetPlaybackClockStore,
  type PlaybackClockSnapshot,
  type PlaybackStateInput,
  type QueueItemInput,
} from "../src/lib/playbackClock";

function makePlayerState(overrides: Partial<PlaybackStateInput> = {}): PlaybackStateInput {
  return {
    status: "stop",
    trackId: "track-1",
    songId: "song-1",
    elapsedSec: 0,
    durationSec: 200,
    volume: 80,
    repeat: false,
    random: false,
    consume: false,
    queueVersion: 1,
    errorCode: null,
    errorMessage: null,
    ...overrides,
  };
}

function makeQueue(): QueueItemInput[] {
  return [
    {
      position: 0,
      trackId: "track-1",
      songId: "song-1",
      title: "Faixa Um",
      artist: "Artista Um",
      durationSec: 200,
    },
    {
      position: 1,
      trackId: "track-1",
      songId: "song-2",
      title: "Faixa Dois",
      artist: "Artista Um",
      durationSec: 200,
    },
  ];
}

function makeTracksMap(): Map<string, Track> {
  return new Map([
    [
      "track-1",
      {
        id: "track-1",
        path: "Music/Artista Um/Faixa Um.m4a",
        title: "Faixa Um",
        artist: "Artista Um",
        album: "Disco Teste",
        year: 2024,
        duration_sec: 200,
        bitrate_kbps: 256,
        codec: "AAC",
        file_size_bytes: 5_000_000,
        has_cover: false,
        fingerprint: null,
        is_live: false,
        created_at: "2026-12-05T00:00:00Z",
      },
    ],
  ]);
}

describe("playbackClock and playback time formatting", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T00:00:00.000Z"));
    resetPlaybackClockStore();
  });

  afterEach(() => {
    cleanup();
    resetPlaybackClockStore();
    vi.useRealTimers();
  });

  it("interpolates elapsed time smoothly while playing and shares a single 500ms ticker", () => {
    const pureSnap: PlaybackClockSnapshot = {
      songId: "song-1",
      trackId: "track-1",
      state: "play",
      elapsedSec: 10,
      durationSec: 200,
      receivedAt: 1000,
    };
    expect(computeDisplayedElapsed(pureSnap, 1000)).toBe(10);
    expect(computeDisplayedElapsed(pureSnap, 1500)).toBe(10.5);
    expect(computeDisplayedElapsed(pureSnap, 3250)).toBe(12.25);

    const noop = () => {};
    const setVolumeSpy = vi.fn();
    const state = makePlayerState({ status: "play", elapsedSec: 10, durationSec: 200 });
    const queue = makeQueue();
    const tracksById = makeTracksMap();

    const { unmount } = render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(NowPlayingBar, {
          state,
          queue,
          onTogglePlayPause: noop,
          onPrev: noop,
          onNext: noop,
          onSeek: noop,
          onSetVolume: setVolumeSpy,
          onToggleRepeat: noop,
          onToggleRandom: noop,
          onOpenQueue: noop,
          onOpenSettings: noop,
        }),
        React.createElement(PlayerView, {
          state,
          queue,
          tracksById,
          onPlayIndex: noop,
          onTogglePlayPause: noop,
          onNext: noop,
          onPrev: noop,
          onSeek: noop,
          onVolumeChange: setVolumeSpy,
          onToggleRepeat: noop,
          onToggleRandom: noop,
          onToggleConsume: noop,
          onMoveItem: noop,
          onRemoveItem: noop,
          onClearQueue: noop,
          onNavigateLibrary: noop,
          onNavigateSettings: noop,
        }),
      ),
    );

    const volumeSliders = screen.getAllByRole("slider", { name: "Volume" });
    expect(volumeSliders).toHaveLength(2);
    fireEvent.change(volumeSliders[0], { target: { value: "40" } });
    fireEvent.change(volumeSliders[1], { target: { value: "65" } });
    expect(setVolumeSpy.mock.calls).toEqual([[40], [65]]);

    // Only one shared 500ms interval across both subscribed components
    expect(vi.getTimerCount()).toBe(1);
    expect(screen.getByTestId("now-playing-elapsed")).toHaveTextContent("0:10");
    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("0:10");

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId("now-playing-elapsed")).toHaveTextContent("0:12");
    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("0:12");

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("freezes elapsed time on pause and resumes from the new snapshot elapsed", () => {
    const noop = () => {};
    const queue = makeQueue();
    const tracksById = makeTracksMap();
    const playingState = makePlayerState({ status: "play", elapsedSec: 15, durationSec: 200 });

    const { rerender } = render(
      React.createElement(PlayerView, {
        state: playingState,
        queue,
        tracksById,
        onPlayIndex: noop,
        onTogglePlayPause: noop,
        onNext: noop,
        onPrev: noop,
        onSeek: noop,
        onVolumeChange: noop,
        onToggleRepeat: noop,
        onToggleRandom: noop,
        onToggleConsume: noop,
        onMoveItem: noop,
        onRemoveItem: noop,
        onClearQueue: noop,
        onNavigateLibrary: noop,
        onNavigateSettings: noop,
      }),
    );

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("0:18");

    const pausedState = makePlayerState({ status: "pause", elapsedSec: 18, durationSec: 200 });
    rerender(
      React.createElement(PlayerView, {
        state: pausedState,
        queue,
        tracksById,
        onPlayIndex: noop,
        onTogglePlayPause: noop,
        onNext: noop,
        onPrev: noop,
        onSeek: noop,
        onVolumeChange: noop,
        onToggleRepeat: noop,
        onToggleRandom: noop,
        onToggleConsume: noop,
        onMoveItem: noop,
        onRemoveItem: noop,
        onClearQueue: noop,
        onNavigateLibrary: noop,
        onNavigateSettings: noop,
      }),
    );

    expect(vi.getTimerCount()).toBe(0);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("0:18");

    const resumedState = makePlayerState({ status: "play", elapsedSec: 22, durationSec: 200 });
    rerender(
      React.createElement(PlayerView, {
        state: resumedState,
        queue,
        tracksById,
        onPlayIndex: noop,
        onTogglePlayPause: noop,
        onNext: noop,
        onPrev: noop,
        onSeek: noop,
        onVolumeChange: noop,
        onToggleRepeat: noop,
        onToggleRandom: noop,
        onToggleConsume: noop,
        onMoveItem: noop,
        onRemoveItem: noop,
        onClearQueue: noop,
        onNavigateLibrary: noop,
        onNavigateSettings: noop,
      }),
    );

    expect(vi.getTimerCount()).toBe(1);
    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("0:22");
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("0:24");
  });

  it("jumps immediately on direct seek and ignores incoming snapshots during drag until release", () => {
    const onSeek = vi.fn();
    const noop = () => {};
    const queue = makeQueue();
    const tracksById = makeTracksMap();
    const initial = makePlayerState({ status: "play", elapsedSec: 10, durationSec: 200 });

    render(
      React.createElement(PlayerView, {
        state: initial,
        queue,
        tracksById,
        onPlayIndex: noop,
        onTogglePlayPause: noop,
        onNext: noop,
        onPrev: noop,
        onSeek,
        onVolumeChange: noop,
        onToggleRepeat: noop,
        onToggleRandom: noop,
        onToggleConsume: noop,
        onMoveItem: noop,
        onRemoveItem: noop,
        onClearQueue: noop,
        onNavigateLibrary: noop,
        onNavigateSettings: noop,
      }),
    );

    const slider = screen.getByLabelText("Progresso da faixa") as HTMLInputElement;

    // Direct change (keyboard / non-drag) commits immediately
    fireEvent.change(slider, { target: { value: "45" } });
    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(onSeek).toHaveBeenLastCalledWith(45);
    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("0:45");

    // Drag start freezes incoming snapshots
    onSeek.mockClear();
    fireEvent.mouseDown(slider);
    fireEvent.change(slider, { target: { value: "90" } });
    expect(onSeek).not.toHaveBeenCalled();
    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("1:30");

    // Incoming stale snapshot during drag is ignored
    act(() => {
      playbackClockStore.applySnapshot(makePlayerState({ status: "play", elapsedSec: 47, durationSec: 200 }));
    });
    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("1:30");
    expect(slider.value).toBe("90");

    // Release commits optimistically and emits onSeek once
    fireEvent.mouseUp(slider);
    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(onSeek).toHaveBeenLastCalledWith(90);
    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("1:30");

    // Next MPD snapshot after release is accepted
    act(() => {
      playbackClockStore.applySnapshot(makePlayerState({ status: "play", elapsedSec: 92, durationSec: 200 }));
    });
    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("1:32");
  });

  it("clamps at duration at end of track without auto-advancing or resetting", () => {
    const snap: PlaybackClockSnapshot = {
      songId: "song-1",
      trackId: "track-1",
      state: "play",
      elapsedSec: 198,
      durationSec: 200,
      receivedAt: 1000,
    };
    expect(computeDisplayedElapsed(snap, 3000)).toBe(200);
    expect(computeDisplayedElapsed(snap, 15000)).toBe(200);

    const noop = () => {};
    render(
      React.createElement(NowPlayingBar, {
        state: makePlayerState({ status: "play", elapsedSec: 198, durationSec: 200 }),
        queue: makeQueue(),
        onTogglePlayPause: noop,
        onPrev: noop,
        onNext: noop,
        onSeek: noop,
        onSetVolume: noop,
        onToggleRepeat: noop,
        onToggleRandom: noop,
        onOpenQueue: noop,
        onOpenSettings: noop,
      }),
    );

    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(screen.getByTestId("now-playing-elapsed")).toHaveTextContent("3:20");
    expect(playbackClockStore.getSnapshot().songId).toBe("song-1");
  });

  it("resets the clock on a new songId and highlights duplicate queue entries by songId", () => {
    const noop = () => {};
    const queue = makeQueue();
    const tracksById = makeTracksMap();

    render(
      React.createElement(PlayerView, {
        state: makePlayerState({ status: "play", trackId: "track-1", songId: "song-1", elapsedSec: 85, durationSec: 200 }),
        queue,
        tracksById,
        onPlayIndex: noop,
        onTogglePlayPause: noop,
        onNext: noop,
        onPrev: noop,
        onSeek: noop,
        onVolumeChange: noop,
        onToggleRepeat: noop,
        onToggleRandom: noop,
        onToggleConsume: noop,
        onMoveItem: noop,
        onRemoveItem: noop,
        onClearQueue: noop,
        onNavigateLibrary: noop,
        onNavigateSettings: noop,
      }),
    );

    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("1:25");
    expect(screen.getByTestId("player-queue-row-0")).toHaveAttribute("aria-current", "true");
    expect(screen.getByTestId("player-queue-row-1")).not.toHaveAttribute("aria-current", "true");

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("1:27");

    // New songId with the same trackId resets elapsed to snapshot elapsedSec and moves active row
    act(() => {
      playbackClockStore.applySnapshot(
        makePlayerState({ status: "play", trackId: "track-1", songId: "song-2", elapsedSec: 3, durationSec: 200 }),
      );
    });

    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("0:03");
    expect(screen.getByTestId("player-queue-row-0")).not.toHaveAttribute("aria-current", "true");
    expect(screen.getByTestId("player-queue-row-1")).toHaveAttribute("aria-current", "true");
  });

  it("formats m:ss, h:mm:ss >= 3600s, -remaining toggle synced across views, and hides total when elapsed exceeds duration", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(5)).toBe("0:05");
    expect(formatClock(225)).toBe("3:45");
    expect(formatClock(3599)).toBe("59:59");
    expect(formatClock(3600)).toBe("1:00:00");
    expect(formatClock(3725)).toBe("1:02:05");

    expect(formatRemainingClock(10, 200)).toBe("-3:10");
    expect(formatRemainingClock(65, 3725)).toBe("-1:01:00");
    expect(formatRemainingClock(200, 200)).toBe("-0:00");
    expect(formatRemainingClock(250, 200)).toBe("-0:00");

    const noop = () => {};
    const queue = makeQueue();
    const tracksById = makeTracksMap();
    const longState = makePlayerState({ status: "pause", elapsedSec: 3725, durationSec: 7200 });

    const { rerender } = render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(NowPlayingBar, {
          state: longState,
          queue,
          onTogglePlayPause: noop,
          onPrev: noop,
          onNext: noop,
          onSeek: noop,
          onSetVolume: noop,
          onToggleRepeat: noop,
          onToggleRandom: noop,
          onOpenQueue: noop,
          onOpenSettings: noop,
        }),
        React.createElement(PlayerView, {
          state: longState,
          queue,
          tracksById,
          onPlayIndex: noop,
          onTogglePlayPause: noop,
          onNext: noop,
          onPrev: noop,
          onSeek: noop,
          onVolumeChange: noop,
          onToggleRepeat: noop,
          onToggleRandom: noop,
          onToggleConsume: noop,
          onMoveItem: noop,
          onRemoveItem: noop,
          onClearQueue: noop,
          onNavigateLibrary: noop,
          onNavigateSettings: noop,
        }),
      ),
    );

    const bar = screen.getByTestId("now-playing-bar");
    const player = screen.getByTestId("player-view");


    expect(within(bar).getByTestId("now-playing-elapsed")).toHaveTextContent("1:02:05");
    expect(within(player).getByTestId("player-elapsed")).toHaveTextContent("1:02:05");

    const barToggle = within(bar).getByRole("button", { name: "Alternar tempo total e restante" });
    const playerToggle = within(player).getByRole("button", { name: "Alternar tempo total e restante" });

    expect(barToggle).toHaveTextContent("2:00:00");
    expect(playerToggle).toHaveTextContent("2:00:00");

    // Clicking toggle in NowPlayingBar updates both NowPlayingBar and PlayerView
    fireEvent.click(barToggle);
    expect(barToggle).toHaveTextContent("-57:55");
    expect(playerToggle).toHaveTextContent("-57:55");

    // Clicking toggle in PlayerView switches both back to total
    fireEvent.click(playerToggle);
    expect(barToggle).toHaveTextContent("2:00:00");
    expect(playerToggle).toHaveTextContent("2:00:00");

    // When elapsed exceeds duration, hide the total button in both views
    const exceededState = makePlayerState({ status: "pause", elapsedSec: 215, durationSec: 200 });
    rerender(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(NowPlayingBar, {
          state: exceededState,
          queue,
          onTogglePlayPause: noop,
          onPrev: noop,
          onNext: noop,
          onSeek: noop,
          onSetVolume: noop,
          onToggleRepeat: noop,
          onToggleRandom: noop,
          onOpenQueue: noop,
          onOpenSettings: noop,
        }),
        React.createElement(PlayerView, {
          state: exceededState,
          queue,
          tracksById,
          onPlayIndex: noop,
          onTogglePlayPause: noop,
          onNext: noop,
          onPrev: noop,
          onSeek: noop,
          onVolumeChange: noop,
          onToggleRepeat: noop,
          onToggleRandom: noop,
          onToggleConsume: noop,
          onMoveItem: noop,
          onRemoveItem: noop,
          onClearQueue: noop,
          onNavigateLibrary: noop,
          onNavigateSettings: noop,
        }),
      ),
    );

    expect(within(bar).getByTestId("now-playing-elapsed")).toHaveTextContent("3:35");
    expect(within(player).getByTestId("player-elapsed")).toHaveTextContent("3:35");
    expect(within(bar).queryByRole("button", { name: "Alternar tempo total e restante" })).not.toBeInTheDocument();
    expect(within(player).queryByRole("button", { name: "Alternar tempo total e restante" })).not.toBeInTheDocument();

    // When duration is null, hide the total button as well
    const nullDurationState = makePlayerState({ status: "pause", elapsedSec: 12, durationSec: null });
    const nullDurationQueue: QueueItemInput[] = [
      { position: 0, trackId: "track-null", songId: "song-null", title: "Stream", artist: "Artista", durationSec: null },
    ];
    rerender(
      React.createElement(NowPlayingBar, {
        state: { ...nullDurationState, trackId: "track-null", songId: "song-null" },
        queue: nullDurationQueue,
        onTogglePlayPause: noop,
        onPrev: noop,
        onNext: noop,
        onSeek: noop,
        onSetVolume: noop,
        onToggleRepeat: noop,
        onToggleRandom: noop,
        onOpenQueue: noop,
        onOpenSettings: noop,
      }),
    );

    expect(screen.getByTestId("now-playing-elapsed")).toHaveTextContent("0:12");
    expect(screen.queryByRole("button", { name: "Alternar tempo total e restante" })).not.toBeInTheDocument();
  });
});
