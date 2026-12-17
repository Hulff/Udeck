import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { App } from "../src/App";
import { MobileBottomNav } from "../src/components/mobile/MobileBottomNav";
import { MobileTrackRow } from "../src/components/mobile/MobileTrackRow";
import { playbackClockStore, resetPlaybackClockStore, usePlaybackMeta } from "../src/lib/playbackClock";
import { mockEngine } from "../src/mockEngine";

function makeTrack(id = "track-1"): Track {
  return {
    id,
    path: `Music/Artist/${id}.m4a`,
    title: "Test Track",
    artist: "Test Artist",
    album: "Test Album",
    album_artist: "Test Artist",
    albumArtist: "Test Artist",
    track_number: 1,
    trackNumber: 1,
    year: 2024,
    genre: "Rock",
    labels: [],
    tagsComplete: true,
    duration_sec: 210,
    bitrate_kbps: 256,
    codec: "AAC",
    file_size_bytes: 6_000_000,
    has_cover: false,
    fingerprint: "fp-1",
    is_live: false,
    created_at: "2026-12-04T12:00:00Z",
  };
}

describe("Phase 19 Mobile UI & Quick mode", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetPlaybackClockStore();
  });

  it("playbackClockStore.syncSnapshot ignores already-applied stale snapshots so mounting views do not rewind elapsed time", () => {
    const firstSnapshot = {
      status: "play" as const,
      trackId: "track-dreams",
      songId: "song-1",
      elapsedSec: 10,
      durationSec: 200,
      volume: 78,
      repeat: false,
      single: false,
      random: false,
      consume: false,
      queueVersion: 1,
      errorCode: null,
      errorMessage: null,
    };

    act(() => {
      playbackClockStore.applySnapshot(firstSnapshot, 1000);
      playbackClockStore.commitSeekDrag(45, 5000);
    });
    expect(playbackClockStore.getSnapshot().elapsedSec).toBe(45);

    act(() => {
      playbackClockStore.syncSnapshot(firstSnapshot, 6000);
    });
    expect(playbackClockStore.getSnapshot().elapsedSec).toBe(45);
  });

  it("usePlaybackMeta does not re-render when only elapsedSec or nowMs ticks", () => {
    let renders = 0;
    function MetaProbe() {
      renders += 1;
      const meta = usePlaybackMeta();
      return <span data-testid="meta-state">{meta.state}</span>;
    }

    render(<MetaProbe />);
    expect(renders).toBe(1);

    act(() => {
      playbackClockStore.applySnapshot(
        {
          status: "play",
          trackId: "track-dreams",
          songId: "song-1",
          elapsedSec: 10,
          durationSec: 200,
          volume: 78,
          repeat: false,
          single: false,
          random: false,
          consume: false,
          queueVersion: 1,
          errorCode: null,
          errorMessage: null,
        },
        1000,
      );
    });
    expect(renders).toBe(2);

    act(() => {
      playbackClockStore.applySnapshot(
        {
          status: "play",
          trackId: "track-dreams",
          songId: "song-1",
          elapsedSec: 11,
          durationSec: 200,
          volume: 78,
          repeat: false,
          single: false,
          random: false,
          consume: false,
          queueVersion: 1,
          errorCode: null,
          errorMessage: null,
        },
        2000,
      );
    });
    expect(renders).toBe(2);
  });

  it("MobileTrackRow triggers long-press selection after 420ms and cancels on pointerMove > 10px", () => {
    vi.useFakeTimers();
    const onLongPressSelect = vi.fn();
    const onPlay = vi.fn();
    const track = makeTrack();

    const { rerender } = render(
      <MobileTrackRow
        track={track}
        offsetY={0}
        isSelected={false}
        isCurrentTrack={false}
        selectionMode={false}
        durationLabel="3:30"
        onPlay={onPlay}
        onToggleSelect={vi.fn()}
        onLongPressSelect={onLongPressSelect}
        onOpenActions={vi.fn()}
      />,
    );

    const row = screen.getByTestId("mobile-track-row");
    fireEvent.pointerDown(row, { clientX: 20, clientY: 20, button: 0, pointerType: "touch" });
    fireEvent.pointerMove(row, { clientX: 20, clientY: 45 });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(onLongPressSelect).not.toHaveBeenCalled();

    rerender(
      <MobileTrackRow
        track={track}
        offsetY={0}
        isSelected={false}
        isCurrentTrack={false}
        selectionMode={false}
        durationLabel="3:30"
        onPlay={onPlay}
        onToggleSelect={vi.fn()}
        onLongPressSelect={onLongPressSelect}
        onOpenActions={vi.fn()}
      />,
    );

    fireEvent.pointerDown(row, { clientX: 20, clientY: 20, button: 0, pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(430);
    });
    expect(onLongPressSelect).toHaveBeenCalledWith("track-1");
  });

  it("MobileBottomNav renders all 5 tabs", () => {
    render(<MobileBottomNav activeTab="library" onSelect={vi.fn()} />);
    for (const label of ["Chat", "Biblioteca", "Downloads", "Organizar", "Histórico"]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }
  });

  it("Quick mode searches top 5 YouTube tracks directly without calling parseIntent", async () => {
    const searchSpy = vi.fn(mockEngine.search);
    const parseIntentSpy = vi.fn(mockEngine.parseIntent);
    const engine = {
      ...mockEngine,
      search: searchSpy,
      parseIntent: parseIntentSpy,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} enableMediaSession={false} />);

    const input = await screen.findByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Under Pressure Queen" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalled();
    });
    expect(searchSpy).toHaveBeenCalledWith("Under Pressure Queen", 5, expect.anything(), undefined, expect.anything());
    expect(parseIntentSpy).not.toHaveBeenCalled();
  });
});
