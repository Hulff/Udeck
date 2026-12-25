import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { LibraryFilters, LibraryQueryResult, Track } from "@udeck/contracts";
import { filterAndSortLibraryTracks } from "@udeck/contracts";

vi.mock("../src/lib/tauriBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/tauriBridge")>();
  return {
    ...actual,
    isTauriRuntime: vi.fn(() => false),
    tauriInvoke: vi.fn(),
  };
});

import { isTauriRuntime, tauriInvoke } from "../src/lib/tauriBridge";
import { MobileFullPlayer } from "../src/components/mobile/player/MobileFullPlayer";
import { VinylQueueShelf } from "../src/components/mobile/player/VinylQueueShelf";
import { MobileAlbumsView } from "../src/components/mobile/MobileAlbumsView";
import { LibraryView } from "../src/components/LibraryView";
import type { QueueItemInput } from "../src/lib/playbackClock";

function mockMobileMatchMedia() {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("767px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "t-1",
    path: "Music/Artist/t-1.opus",
    title: "Track One",
    artist: "Artist One",
    album: "Album One",
    album_artist: "Artist One",
    albumArtist: "Artist One",
    track_number: 1,
    trackNumber: 1,
    disc_number: 1,
    year: 2024,
    genre: "",
    labels: [],
    tagsComplete: true,
    duration_sec: 195,
    bitrate_kbps: 160,
    codec: "opus",
    file_size_bytes: 4_000_000,
    has_cover: false,
    fingerprint: "fp-1",
    is_live: false,
    status: "present",
    created_at: Math.floor(Date.now() / 1000) - 3600,
    ...overrides,
  };
}

const SAMPLE_QUEUE: QueueItemInput[] = [
  { trackId: "t-1", title: "First Song", artist: "Artist A", durationSec: 185 },
  { trackId: "t-2", title: "Second Song", artist: "Artist B", durationSec: 210 },
  { trackId: "t-3", title: "Third Song", artist: "Artist C", durationSec: 240 },
];

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(isTauriRuntime).mockReturnValue(false);
  vi.mocked(tauriInvoke).mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Milestone 2 — MobileFullPlayer & VinylQueueShelf", () => {
  it("renders Pencil quick-edit button in topbar when onEditCurrentTrack is provided and invokes it with track", () => {
    const track = makeTrack({ id: "t-1", title: "First Song" });
    const onEditCurrentTrack = vi.fn();

    render(
      <MobileFullPlayer
        open={true}
        onClose={vi.fn()}
        track={track}
        title={track.title}
        artist={track.artist}
        album={track.album}
        durationSec={track.duration_sec}
        isPlaying={true}
        status="playing"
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
        onEditCurrentTrack={onEditCurrentTrack}
      />,
    );

    const editBtn = screen.getByRole("button", { name: /editar faixa/i });
    fireEvent.click(editBtn);
    expect(onEditCurrentTrack).toHaveBeenCalledTimes(1);
    expect(onEditCurrentTrack).toHaveBeenCalledWith(track);
  });

  it("SelectedDiscActionBar displays only the focused song name & metadata without control buttons, supports swipe-up delete and drag-to-reorder", () => {
    vi.useFakeTimers();
    const onTogglePlayPause = vi.fn();
    const onPlayIndex = vi.fn();
    const onMoveQueueItem = vi.fn();
    const onRemoveQueueItem = vi.fn();

    render(
      <VinylQueueShelf
        queue={SAMPLE_QUEUE}
        curIdx={0}
        isPlaying={true}
        consume={false}
        onTogglePlayPause={onTogglePlayPause}
        onPlayIndex={onPlayIndex}
        onToggleConsume={vi.fn()}
        onClearQueue={vi.fn()}
        onMoveQueueItem={onMoveQueueItem}
        onRemoveQueueItem={onRemoveQueueItem}
      />,
    );

    const actionBar = screen.getByTestId("selected-disc-action-bar");
    expect(within(actionBar).getByText("First Song")).toBeInTheDocument();
    expect(within(actionBar).queryAllByRole("button")).toHaveLength(0);

    // Click slot 3 (index 2) to focus it -> lower bar shows Third Song, still zero buttons
    const slot3 = screen.getByRole("button", { name: "3. Third Song — Artist C" });
    fireEvent.click(slot3);
    expect(within(actionBar).getByText("Third Song")).toBeInTheDocument();
    expect(within(actionBar).queryAllByRole("button")).toHaveLength(0);

    // Swipe up on slot 3 -> deletes index 2
    fireEvent.pointerDown(slot3, { pointerId: 1, button: 0, clientX: 100, clientY: 200 });
    fireEvent.pointerMove(slot3, { pointerId: 1, clientX: 102, clientY: 120 });
    fireEvent.pointerUp(slot3, { pointerId: 1, clientX: 102, clientY: 120 });
    expect(onRemoveQueueItem).toHaveBeenCalledWith(2);

    // Long-press + drag horizontally on slot 1 (index 0) -> reorders
    const slot1 = screen.getByRole("button", { name: "1. First Song — Artist A" });
    fireEvent.pointerDown(slot1, { pointerId: 2, button: 0, clientX: 50, clientY: 200 });
    vi.advanceTimersByTime(260);
    fireEvent.pointerMove(slot1, { pointerId: 2, clientX: 190, clientY: 200 });
    fireEvent.pointerUp(slot1, { pointerId: 2, clientX: 190, clientY: 200 });
    expect(onMoveQueueItem).toHaveBeenCalledWith(0, 2);
    vi.useRealTimers();
  });

  it("PictureDiscStage renders enlarged circular cover image with vinyl grooves and black center spindle", () => {
    const track = makeTrack({ id: "t-1", title: "First Song" });
    render(
      <MobileFullPlayer
        open={true}
        onClose={vi.fn()}
        track={track}
        title={track.title}
        artist={track.artist}
        album={track.album}
        coverRef="https://example.com/cover.jpg"
        durationSec={track.duration_sec}
        isPlaying={true}
        status="playing"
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

    const frame = screen.getByTestId("mp-disc-frame");
    expect(frame.className).toContain("mp-disc-frame");
    expect(screen.getByTestId("mp-disc-grooves")).toBeInTheDocument();
    expect(frame.innerHTML).toContain("repeating-radial-gradient");
    const spindle = screen.getByTestId("mp-disc-spindle");
    expect(spindle).toBeInTheDocument();
    expect(spindle.className).toContain("bg-black");
    expect(frame.innerHTML).not.toContain("conic-gradient");
  });
});

describe("Milestone 2 — MobileAlbumsView", () => {
  it("renders 2-row action bar, switches to dedicated Editar & MusicBrainz sub-views with Voltar, and formats score 100 as 100%", async () => {
    vi.mocked(isTauriRuntime).mockReturnValue(true);
    vi.mocked(tauriInvoke).mockImplementation(async (cmd: string) => {
      if (cmd === "albums_search") {
        return [
          {
            id: "rg-1",
            release_group_id: "rg-1",
            title: "Album One Deluxe",
            artist: "Artist One",
            first_release_date: "2024-01-01",
            primary_type: "Album",
            score: 100,
          },
        ];
      }
      if (cmd === "album_tracks") {
        return [{ position: 1, title: "Track One" }];
      }
      return [];
    });

    const tracks = [
      makeTrack({ id: "t-1", title: "Track One", album: "Album One", artist: "Artist One" }),
      makeTrack({ id: "t-2", title: "Track Two", album: "Album One", artist: "Artist One", track_number: 2 }),
    ];

    render(
      <MobileAlbumsView
        tracks={tracks}
        onPlayTracks={vi.fn()}
        onEnqueueTracks={vi.fn()}
        onOpenActions={vi.fn()}
        onEditTracks={vi.fn()}
        onRefreshLibrary={vi.fn()}
      />,
    );

    // Open album sheet
    fireEvent.click(screen.getByTestId("mobile-album-card"));
    const sheet = screen.getByTestId("mobile-album-sheet");

    // 2-row action bar: Row 1 has Tocar álbum + Fila; Row 2 is 3-col grid with Editar, MusicBrainz, Selecionar
    expect(within(sheet).getByRole("button", { name: /tocar álbum/i })).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: /^fila$/i })).toBeInTheDocument();
    const editBtn = within(sheet).getByRole("button", { name: /^editar$/i });
    const mbBtn = within(sheet).getByRole("button", { name: /^analisar álbum$/i });
    const selectBtn = within(sheet).getByRole("button", { name: /^selecionar$/i });
    expect(editBtn.parentElement?.className).toContain("grid-cols-3");
    expect(mbBtn.parentElement).toBe(editBtn.parentElement);
    expect(selectBtn.parentElement).toBe(editBtn.parentElement);

    // Click Editar -> dedicated sub-view with Voltar and ClearableInput fields, track list hidden
    fireEvent.click(editBtn);
    expect(within(sheet).getByRole("button", { name: /voltar/i })).toBeInTheDocument();
    expect(within(sheet).getByLabelText("Álbum")).toBeInTheDocument();
    expect(within(sheet).queryByText("Track Two")).toBeNull();

    // Go back to main view
    fireEvent.click(within(sheet).getByRole("button", { name: /voltar/i }));
    expect(within(sheet).getByText("Track Two")).toBeInTheDocument();

    // Click MusicBrainz -> dedicated sub-view with Voltar, ClearableInput, and score 100 -> 100%
    fireEvent.click(within(sheet).getByRole("button", { name: /^analisar álbum$/i }));
    expect(within(sheet).getByRole("button", { name: /voltar/i })).toBeInTheDocument();
    expect(within(sheet).queryByText("Track Two")).toBeNull();

    await waitFor(() => {
      expect(within(sheet).getByText(/Album One Deluxe/)).toBeInTheDocument();
    });
    expect(within(sheet).getByText(/100%/)).toBeInTheDocument();
    expect(within(sheet).queryByText(/10000%/)).toBeNull();
  });
});

describe("Milestone 2 — LibraryView Mobile Filters Sheet", () => {
  it("renders active filter summary chips, ClearableInput fields, opacity-45 on zero-count chips, collapsed empty sections, and sticky footer Aplicar (N)", async () => {
    mockMobileMatchMedia();
    const tracks = [
      makeTrack({ id: "t-1", title: "Café", artist: "Caetano Veloso", album: "Transa", codec: "opus", genre: "", labels: [] }),
      makeTrack({ id: "t-2", title: "Wave", artist: "Tom Jobim", album: "Wave", codec: "m4a", genre: "", labels: [] }),
    ];

    const queryLibrary = vi.fn(
      async (filters: Partial<LibraryFilters> = {}): Promise<LibraryQueryResult> =>
        filterAndSortLibraryTracks(tracks, filters, { limit: 100 }),
    );

    render(
      <LibraryView
        tracks={tracks}
        queryLibrary={queryLibrary}
        activeTrackId={null}
        onPlayTrack={vi.fn()}
        onPlayTracks={vi.fn()}
        onEnqueueTracks={vi.fn()}
        onToggleSelectTrack={vi.fn()}
        onRefreshLibrary={vi.fn()}
        onSaveTrackTags={vi.fn()}
        onUndoTrackTags={vi.fn()}
        onRequestBulkEditPlan={vi.fn()}
        onOpenActions={vi.fn()}
      />,
    );

    await screen.findByText("Café");

    // Open mobile Filtros sheet
    const filterBtn = screen.getByRole("button", { name: /filtros/i });
    fireEvent.click(filterBtn);

    const dialog = screen.getByRole("dialog", { name: "Filtros" });

    // Zero-count chip (e.g. MP3 (0)) has opacity-45
    const zeroChip = within(dialog).getByRole("button", { name: /mp3 \(0\)/i });
    expect(zeroChip.className).toContain("opacity-45");

    // Empty Genre/Labels sections collapse to a compact single line
    expect(within(dialog).getByText("Nenhum disponível")).toBeInTheDocument();
    expect(within(dialog).getByText("Nenhuma disponível")).toBeInTheDocument();

    // Artist/Album/Duration/Year inputs use ClearableInput (× clears in 1 tap)
    const artistInput = within(dialog).getByLabelText("Filtrar artistas") as HTMLInputElement;
    fireEvent.change(artistInput, { target: { value: "Caetano" } });
    const clearArtistBtn = within(dialog).getByRole("button", { name: "Limpar Filtrar artistas" });
    fireEvent.click(clearArtistBtn);
    expect(artistInput.value).toBe("");

    // Select a format chip -> active filter summary bar appears with 1-tap removable chip & Aplicar (1)
    fireEvent.click(within(dialog).getByRole("button", { name: /opus \(1\)/i }));

    await waitFor(() => {
      expect(within(dialog).getByRole("button", { name: /aplicar \(1\)/i })).toBeInTheDocument();
    });

    const removeFormatChip = within(dialog).getByRole("button", { name: /remover filtro formato opus/i });
    expect(removeFormatChip).toBeInTheDocument();
    fireEvent.click(removeFormatChip);

    await waitFor(() => {
      expect(within(dialog).getByRole("button", { name: /aplicar \(2\)/i })).toBeInTheDocument();
    });

    // Sticky footer has Limpar filtros
    expect(within(dialog).getByRole("button", { name: /limpar filtros/i })).toBeInTheDocument();
  });
});
