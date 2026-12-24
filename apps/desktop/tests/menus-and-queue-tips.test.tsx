import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Track } from "@udeck/contracts";
import { TrackActionMenuSheet } from "../src/components/mobile/TrackActionMenuSheet";
import { MobileQueueSheet } from "../src/components/mobile/MobileQueueSheet";
import { VinylQueueShelf } from "../src/components/mobile/player/VinylQueueShelf";

const TRACK: Track = {
  id: "t-menu-1",
  path: "/music/song.m4a",
  title: "Minha Música",
  artist: "Meu Artista",
  album: "Meu Álbum",
  duration_sec: 180,
  bitrate_kbps: 256,
  codec: "m4a",
  file_size_bytes: 4_000_000,
  has_cover: true,
  is_live: false,
  status: "present",
  created_at: 1700000000,
};

describe("TrackActionMenuSheet & Queue controls", () => {
  it("renders grouped sections, descriptions, and inline (i) tips without triggering actions", () => {
    const onNormalize = vi.fn();
    const onReplaceTrack = vi.fn();
    const onChangeCover = vi.fn();

    render(
      <TrackActionMenuSheet
        track={TRACK}
        isFavorite={false}
        onClose={vi.fn()}
        onEnqueueTracks={vi.fn()}
        onToggleFavorite={vi.fn()}
        onEditTags={vi.fn()}
        onNormalize={onNormalize}
        onChangeCover={onChangeCover}
        onReplaceTrack={onReplaceTrack}
        onRequestTrashTracks={vi.fn()}
      />,
    );

    expect(screen.getByText("Reprodução")).toBeTruthy();
    expect(screen.getByText("Organização")).toBeTruthy();
    expect(screen.getByText("Arquivo")).toBeTruthy();

    expect(screen.getByText("Entra logo após a atual")).toBeTruthy();
    expect(screen.getByText("Escolhe e baixa uma nova versão, que substitui a atual")).toBeTruthy();

    // Clicking (i) opens note without triggering Normalize or Sync
    fireEvent.click(screen.getByTestId("track-menu-normalize-info"));
    expect(onNormalize).not.toHaveBeenCalled();
    expect(screen.getByRole("note").textContent).toContain("Limpa ruídos do título");

    fireEvent.click(screen.getByTestId("track-menu-sync-info"));
    expect(onReplaceTrack).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("track-menu-change-cover"));
    expect(onChangeCover).toHaveBeenCalledWith(TRACK);
  });

  it("shows Consumir (i) tip and requires confirmation before Limpar in VinylQueueShelf and MobileQueueSheet", () => {
    const onClearShelf = vi.fn();
    const onClearSheet = vi.fn();
    const queue = [
      { trackId: "q1", title: "Track 1", artist: "Artist 1", durationSec: 180 },
      { trackId: "q2", title: "Track 2", artist: "Artist 2", durationSec: 200 },
    ];

    render(
      <VinylQueueShelf
        queue={queue}
        curIdx={0}
        isPlaying={false}
        consume={false}
        onTogglePlayPause={vi.fn()}
        onPlayIndex={vi.fn()}
        onToggleConsume={vi.fn()}
        onClearQueue={onClearShelf}
      />,
    );

    fireEvent.click(screen.getByTestId("vq-consume-info"));
    expect(screen.getByTestId("vq-consume-note")).toHaveTextContent(
      "Remove cada música da fila automaticamente",
    );

    fireEvent.click(screen.getByTestId("vq-clear-btn"));
    expect(onClearShelf).not.toHaveBeenCalled();
    expect(screen.getByTestId("vq-clear-confirm")).toBeTruthy();
    fireEvent.click(screen.getByTestId("vq-clear-confirm-btn"));
    expect(onClearShelf).toHaveBeenCalledTimes(1);

    render(
      <MobileQueueSheet
        open
        onClose={vi.fn()}
        queue={queue}
        activeTrackId="q1"
        consume={false}
        onToggleConsume={vi.fn()}
        onPlayIndex={vi.fn()}
        onMoveItem={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearQueue={onClearSheet}
      />,
    );

    fireEvent.click(screen.getByTestId("queue-sheet-consume-info"));
    expect(screen.getByTestId("queue-sheet-consume-note")).toHaveTextContent(
      "Remove cada música da fila automaticamente",
    );

    fireEvent.click(screen.getByTestId("queue-sheet-clear-btn"));
    expect(onClearSheet).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("queue-sheet-clear-confirm-btn"));
    expect(onClearSheet).toHaveBeenCalledTimes(1);
  });
});
