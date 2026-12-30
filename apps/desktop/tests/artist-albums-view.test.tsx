import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { MobileArtistsView } from "../src/features/artists";
import { groupArtistTracksByAlbum } from "../src/lib/libraryViews";
import { TrackTagEditorDrawer } from "../src/components/TrackTagEditorDrawer";

function makeTrack(overrides: Partial<Track> & { id: string; title: string }): Track {
  return {
    path: `Music/${overrides.id}.m4a`,
    artist: "Iron Maiden",
    album: "Powerslave",
    album_artist: "Iron Maiden",
    albumArtist: "Iron Maiden",
    track_number: 1,
    trackNumber: 1,
    year: 1984,
    genre: "Metal",
    labels: [],
    duration_sec: 240,
    bitrate_kbps: 256,
    codec: "AAC",
    file_size_bytes: 5_000_000,
    has_cover: false,
    fingerprint: null,
    is_live: false,
    created_at: "2026-12-01T00:00:00Z",
    status: "present",
    ...overrides,
  };
}

const sampleTracks: Track[] = [
  makeTrack({
    id: "t-b2",
    title: "2 Minutes to Midnight",
    album: "Powerslave",
    year: 1984,
    track_number: 2,
    trackNumber: 2,
    duration_sec: 360,
    coverRef: "udeck://cover/album/powerslave/full",
  }),
  makeTrack({
    id: "t-b1",
    title: "Aces High",
    album: "Powerslave",
    year: 1984,
    track_number: 1,
    trackNumber: 1,
    duration_sec: 270,
    coverRef: "udeck://cover/album/powerslave/full",
  }),
  makeTrack({
    id: "t-c1",
    title: "Fear of the Dark",
    album: "Fear of the Dark",
    year: 1992,
    track_number: 12,
    trackNumber: 12,
    duration_sec: 438,
    coverRef: "udeck://cover/album/fear/full",
  }),
  makeTrack({
    id: "t-no-year",
    title: "Rare Demo",
    album: "Bootleg Tape",
    year: undefined,
    track_number: 1,
    trackNumber: 1,
    duration_sec: 180,
  }),
  makeTrack({
    id: "t-no-album",
    title: "Loose Single",
    album: "",
    year: undefined,
    track_number: undefined,
    trackNumber: undefined,
    duration_sec: 200,
  }),
];

describe("groupArtistTracksByAlbum", () => {
  it("groups by album, orders albums by year desc with Sem álbum last, and orders tracks by track_number", () => {
    const sections = groupArtistTracksByAlbum(sampleTracks);
    expect(sections.map((s) => s.title)).toEqual([
      "Fear of the Dark",
      "Powerslave",
      "Bootleg Tape",
      "Sem álbum",
    ]);
    expect(sections[0].year).toBe(1992);
    expect(sections[1].tracks.map((t) => t.id)).toEqual(["t-b1", "t-b2"]);
    expect(sections[2].year).toBeNull();
    expect(sections[3].isNoAlbum).toBe(true);
  });
});

describe("MobileArtistsView", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts with albums collapsed, expands/collapses on tap, plays album without expanding, and highlights active track", () => {
    const onPlayTracks = vi.fn();
    const onEnqueueTracks = vi.fn();
    const onOpenActions = vi.fn();

    render(
      <MobileArtistsView
        tracks={sampleTracks}
        activeTrackId="t-b2"
        onPlayTracks={onPlayTracks}
        onEnqueueTracks={onEnqueueTracks}
        onOpenActions={onOpenActions}
      />,
    );

    fireEvent.click(screen.getByTestId("mobile-artist-card"));
    const sheet = screen.getByTestId("mobile-artist-sheet");
    expect(sheet).toBeTruthy();

    // Collapsed by default: shows "Toque para expandir faixas" and hides tracks
    expect(screen.getAllByText("Toque para expandir faixas").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("artist-track-row-t-b1")).toBeNull();

    // Album without year should not render a cover year badge
    expect(screen.getByTestId("artist-album-cover-year-powerslave")).toHaveTextContent("1984");
    expect(screen.queryByTestId("artist-album-cover-year-bootleg tape")).toBeNull();

    // Play album button plays album without expanding
    fireEvent.click(screen.getByTestId("artist-album-play-powerslave"));
    expect(onPlayTracks).toHaveBeenCalledWith(["t-b1", "t-b2"], 0);

    // Reopen sheet and expand Powerslave
    act(() => {
      vi.advanceTimersByTime(400);
    });
    fireEvent.click(screen.getByTestId("mobile-artist-card"));
    const card = screen.getByTestId("artist-album-card-powerslave");
    fireEvent.click(card);
    expect(screen.getByTestId("artist-track-row-t-b1")).toBeTruthy();
    expect(screen.getByTestId("artist-track-row-t-b2")).toHaveAttribute("data-current", "true");

    // "Toque para expandir faixas" disappears for expanded album (still shown on other collapsed albums)
    expect(card.textContent).not.toContain("Toque para expandir faixas");

    // Collapse back
    fireEvent.click(card);
    expect(screen.queryByTestId("artist-track-row-t-b1")).toBeNull();
  });

  it("lists tracks directly without Sem álbum header when artist has no albums", () => {
    const noAlbumTracks: Track[] = [
      makeTrack({ id: "na-1", artist: "Solo Artist", title: "Loose One", album: "", trackNumber: 1 }),
      makeTrack({ id: "na-2", artist: "Solo Artist", title: "Loose Two", album: "", trackNumber: 2 }),
    ];

    render(
      <MobileArtistsView
        tracks={noAlbumTracks}
        onPlayTracks={vi.fn()}
        onEnqueueTracks={vi.fn()}
        onOpenActions={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("mobile-artist-card"));
    expect(screen.queryByTestId("artist-album-card-__no_album__")).toBeNull();
    expect(screen.queryByText("Sem álbum")).toBeNull();
    expect(screen.getByTestId("artist-track-row-na-1")).toBeTruthy();
    expect(screen.getByTestId("artist-track-row-na-2")).toBeTruthy();
  });

  it("supports selection mode via top button and long press, tri-state album checkbox, preserving selection across collapse, popstate back, and batch actions", () => {
    const onEnqueueTracks = vi.fn();
    const onEditTracks = vi.fn();
    const onRequestTrashTracks = vi.fn();

    render(
      <MobileArtistsView
        tracks={sampleTracks}
        activeTrackId={null}
        onPlayTracks={vi.fn()}
        onEnqueueTracks={onEnqueueTracks}
        onOpenActions={vi.fn()}
        onEditTracks={onEditTracks}
        onRequestTrashTracks={onRequestTrashTracks}
      />,
    );

    fireEvent.click(screen.getByTestId("mobile-artist-card"));

    // Expand Powerslave and long-press t-b1 to enter selection mode
    fireEvent.click(screen.getByTestId("artist-album-card-powerslave"));
    const row = screen.getByTestId("artist-track-row-t-b1");
    fireEvent.pointerDown(row, { button: 0, clientX: 20, clientY: 20, pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(460);
    });
    fireEvent.pointerUp(row);

    expect(screen.getByTestId("artist-selection-bar")).toBeTruthy();
    expect(screen.getByTestId("artist-selection-count")).toHaveTextContent("1 de 5 selecionadas");

    // Tri-state album checkbox is partial (mixed) with 1/2 counter
    const albumCheckbox = screen.getByTestId("artist-album-checkbox-powerslave");
    expect(albumCheckbox).toHaveAttribute("aria-checked", "mixed");
    expect(screen.getByTestId("artist-album-counter-powerslave")).toHaveTextContent("1/2");

    // Collapsing album preserves selection
    fireEvent.click(screen.getByTestId("artist-album-card-powerslave"));
    expect(screen.getByTestId("artist-selection-count")).toHaveTextContent("1 de 5 selecionadas");
    expect(screen.getByTestId("artist-album-counter-powerslave")).toHaveTextContent("1/2");

    // Clicking album checkbox selects entire album (2/2, checked=true)
    fireEvent.click(screen.getByTestId("artist-album-checkbox-powerslave"));
    expect(screen.getByTestId("artist-album-checkbox-powerslave")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("artist-album-counter-powerslave")).toHaveTextContent("2/2");

    // Batch actions: Editar tags and Excluir
    fireEvent.click(screen.getByText("Editar tags"));
    expect(onEditTracks).toHaveBeenCalledTimes(1);
    expect(onEditTracks.mock.calls[0][0].map((t: Track) => t.id)).toEqual(["t-b1", "t-b2"]);

    fireEvent.click(screen.getByText("Excluir"));
    expect(onRequestTrashTracks).toHaveBeenCalledTimes(1);

    // Enqueue selected tracks
    fireEvent.click(screen.getByText("Fila"));
    expect(onEnqueueTracks).toHaveBeenCalledWith(["t-b1", "t-b2"], "end");

    // Re-enter via top button and test Android back button (popstate) exits selection without closing sheet
    fireEvent.click(screen.getByTestId("artist-selection-toggle"));
    expect(screen.getByTestId("artist-selection-bar")).toBeTruthy();
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.queryByTestId("artist-selection-bar")).toBeNull();
    expect(screen.getByTestId("mobile-artist-sheet")).toBeTruthy();
  });

  it("requests full cover tier for artist avatars with square object-cover for high-DPR screens (F-26)", () => {
    const tracksWithCover: Track[] = [
      makeTrack({
        id: "dpr-1",
        artist: "High DPR Artist",
        title: "Track One",
        album: "Album One",
        coverRef: "udeck://cover/track/dpr-1",
      }),
    ];

    render(
      <MobileArtistsView
        tracks={tracksWithCover}
        onPlayTracks={vi.fn()}
        onEnqueueTracks={vi.fn()}
        onOpenActions={vi.fn()}
      />,
    );

    const img = screen.getByRole("img", { name: "High DPR Artist" });
    expect(img.getAttribute("src")).toContain("size=full");
    expect(img.getAttribute("src")).not.toContain("size=thumb");
    expect(img.className).toContain("object-cover");
    expect(img.className).toContain("h-full");
    expect(img.className).toContain("w-full");
  });

  it("bulk tag editor omits title and track number and sends only edited fields", async () => {
    const onSaveBulk = vi.fn().mockResolvedValue(undefined);
    render(
      <TrackTagEditorDrawer
        tracks={[sampleTracks[0], sampleTracks[1]]}
        onClose={vi.fn()}
        onSaveSingle={vi.fn()}
        onRequestBulkConfirm={onSaveBulk}
        suggestMetadata={vi.fn().mockResolvedValue([])}
      />,
    );

    expect(screen.queryByPlaceholderText("Título da faixa")).toBeNull();
    expect(screen.queryByLabelText("Faixa")).toBeNull();

    const albumInput = screen.getByLabelText("Álbum");
    fireEvent.change(albumInput, { target: { value: "Powerslave (Remastered)" } });
    fireEvent.click(screen.getByText(/^Salvar/));

    expect(onSaveBulk).toHaveBeenCalledTimes(1);
    expect(onSaveBulk.mock.calls[0][0].patch).toEqual({ album: "Powerslave (Remastered)" });
  });
});
