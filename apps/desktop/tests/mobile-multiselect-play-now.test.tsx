import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { LibraryFilters, LibraryQueryResult, Track } from "@udeck/contracts";
import { filterAndSortLibraryTracks } from "@udeck/contracts";
import { LibraryView } from "../src/components/LibraryView";
import { MobileLibraryControls } from "../src/components/mobile/MobileLibraryControls";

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
    created_at: 1700000000,
    ...overrides,
  };
}

describe("Mobile multiselect — Tocar agora", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders both 'Tocar agora' and 'Adicionar à fila' in MobileLibraryControls when >=1 track is selected", () => {
    const onPlaySelected = vi.fn();
    const onEnqueueSelected = vi.fn();

    render(
      <MobileLibraryControls
        searchDraft=""
        onSearchChange={vi.fn()}
        activeGroupCount={0}
        onOpenFilters={vi.fn()}
        sortLabel="Recentes"
        onOpenSort={vi.fn()}
        viewMode="list"
        onViewModeChange={vi.fn()}
        incompleteCount={0}
        onClickIncompleteTags={vi.fn()}
        summaryText="3 faixas"
        loading={false}
        canPlayFiltered
        collapsed={false}
        selectionMode
        selectedCount={2}
        totalSelectableCount={3}
        onPlaySelected={onPlaySelected}
        onEnqueueSelected={onEnqueueSelected}
        onEditSelected={vi.fn()}
        onClearSelected={vi.fn()}
      />,
    );

    const bulkRegion = screen.getByRole("region", { name: "Ações em lote" });
    const playNowBtn = within(bulkRegion).getByRole("button", { name: /tocar agora/i });
    const enqueueBtn = within(bulkRegion).getByRole("button", { name: /adicionar.*fila/i });

    expect(playNowBtn).toBeInTheDocument();
    expect(enqueueBtn).toBeInTheDocument();

    fireEvent.click(playNowBtn);
    expect(onPlaySelected).toHaveBeenCalledTimes(1);
    expect(onEnqueueSelected).not.toHaveBeenCalled();
  });

  it("renders both 'Tocar agora' and 'Adicionar à fila' in LibraryView mobile multiselect and calls onPlayTracks(ids, 0) without breaking enqueue", async () => {
    mockMobileMatchMedia();

    const tracks = [
      makeTrack({ id: "t-1", title: "Alpha Song", artist: "Artist A", created_at: 1700000300 }),
      makeTrack({ id: "t-2", title: "Beta Song", artist: "Artist B", created_at: 1700000200 }),
      makeTrack({ id: "t-3", title: "Gamma Song", artist: "Artist C", created_at: 1700000100 }),
    ];

    const queryLibrary = vi.fn(
      async (filters: Partial<LibraryFilters> = {}): Promise<LibraryQueryResult> =>
        filterAndSortLibraryTracks(tracks, filters, { limit: 100 }),
    );
    const onPlayTracks = vi.fn();
    const onEnqueueTracks = vi.fn();

    render(
      <LibraryView
        tracks={tracks}
        queryLibrary={queryLibrary}
        activeTrackId={null}
        onPlayTrack={vi.fn()}
        onPlayTracks={onPlayTracks}
        onEnqueueTracks={onEnqueueTracks}
        onToggleSelectTrack={vi.fn()}
        onRefreshLibrary={vi.fn()}
        onSaveTrackTags={vi.fn()}
        onUndoTrackTags={vi.fn()}
        onRequestBulkEditPlan={vi.fn()}
        onOpenActions={vi.fn()}
      />,
    );

    await screen.findByText("Alpha Song");

    // Enter mobile selection mode
    fireEvent.click(screen.getByRole("button", { name: /selecionar/i }));

    // Select Alpha Song (t-1) and Gamma Song (t-3)
    fireEvent.click(screen.getByText("Alpha Song"));
    fireEvent.click(screen.getByText("Gamma Song"));

    const bulkRegion = screen.getByRole("region", { name: "Ações em lote" });
    const playNowBtn = within(bulkRegion).getByRole("button", { name: /tocar agora/i });
    const enqueueBtn = within(bulkRegion).getByRole("button", { name: /adicionar.*fila/i });

    expect(playNowBtn).toBeInTheDocument();
    expect(enqueueBtn).toBeInTheDocument();

    // Clicking "Tocar agora" replaces queue and plays from index 0 with selected IDs in order
    fireEvent.click(playNowBtn);
    expect(onPlayTracks).toHaveBeenCalledTimes(1);
    expect(onPlayTracks).toHaveBeenCalledWith(["t-1", "t-3"], 0);
    expect(onEnqueueTracks).not.toHaveBeenCalled();

    // Re-enter selection mode and verify "Adicionar à fila" still works
    fireEvent.click(screen.getByRole("button", { name: /selecionar/i }));
    fireEvent.click(screen.getByText("Beta Song"));
    fireEvent.click(screen.getByText("Gamma Song"));

    const bulkRegionAfter = screen.getByRole("region", { name: "Ações em lote" });
    fireEvent.click(within(bulkRegionAfter).getByRole("button", { name: /adicionar.*fila/i }));
    expect(onEnqueueTracks).toHaveBeenCalledTimes(1);
    expect(onEnqueueTracks).toHaveBeenCalledWith(["t-2", "t-3"], "end");
  });
});
