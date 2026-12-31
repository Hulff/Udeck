import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deriveTrackTagsComplete,
  filterAndSortLibraryTrackIds,
  filterAndSortLibraryTracks,
  trackHasCompleteTags,
  type ActivityLogEntry,
  type BulkEditPlan,
  type LibraryFilters,
  type LibraryQueryResult,
  type Track,
  type TrackTagsPatch,
} from "@udeck/contracts";
import { App } from "../src/App";
import { resetPlaybackClockStore } from "../src/lib/playbackClock";
import { mockEngine, resetMockPlayback, type PrototypePlaybackEngine } from "../src/mockEngine";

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

function makeTrack(overrides: Partial<Track> & { id: string; title: string }): Track {
  const base: Track = {
    id: overrides.id,
    path: `Music/${overrides.id}.m4a`,
    title: overrides.title,
    artist: "Artista Padrão",
    album: "Álbum Padrão",
    album_artist: "Artista Padrão",
    albumArtist: "Artista Padrão",
    track_number: 1,
    trackNumber: 1,
    disc_number: 1,
    discNumber: 1,
    year: 2022,
    genre: "Rock",
    labels: [],
    duration_sec: 180,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 5_000_000,
    has_cover: true,
    coverRef: null,
    fingerprint: null,
    is_live: false,
    status: "present",
    created_at: 1760000000,
  };
  const merged: Track = { ...base, ...overrides };
  if (overrides.tagsComplete === undefined) {
    merged.tagsComplete = deriveTrackTagsComplete(merged);
  }
  return merged;
}

function makeTestEngine(initialTracks: Track[]) {
  let tracks = initialTracks.map((t) =>
    t.tagsComplete === undefined ? { ...t, tagsComplete: deriveTrackTagsComplete(t) } : t
  );
  const activities: ActivityLogEntry[] = [];

  const queryLibrarySpy = vi.fn(
    async (
      filters: Partial<LibraryFilters> = {},
      options: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {}
    ): Promise<LibraryQueryResult> => {
      if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      return filterAndSortLibraryTracks(tracks, filters, {
        cursor: options.cursor,
        limit: options.limit,
      });
    }
  );

  const updateTrackTagsSpy = vi.fn(
    async (trackId: string, patch: TrackTagsPatch): Promise<Track> => {
      const idx = tracks.findIndex((t) => t.id === trackId);
      if (idx < 0) throw new Error(`Track not found: ${trackId}`);
      const prev = tracks[idx];
      const next: Track = {
        ...prev,
        ...patch,
        tagsComplete: deriveTrackTagsComplete({ ...prev, ...patch }),
      };
      tracks[idx] = next;
      const entry: ActivityLogEntry = {
        id: `act-write-${activities.length + 1}`,
        action: "write_tags",
        targets: [next.title],
        before_state: { tracks: [prev] },
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
        undone: false,
      };
      activities.unshift(entry);
      return next;
    }
  );

  const bulkUpdateTagsSpy = vi.fn(
    async (plan: BulkEditPlan): Promise<{ updated: Track[]; activityId: string }> => {
      const idSet = new Set(plan.trackIds);
      const updated: Track[] = [];
      tracks = tracks.map((t) => {
        if (!idSet.has(t.id)) return t;
        const next: Track = {
          ...t,
          ...(plan.patch ?? {}),
          tagsComplete: deriveTrackTagsComplete({ ...t, ...(plan.patch ?? {}) }),
        };
        updated.push(next);
        return next;
      });
      const activityId = `act-bulk-${activities.length + 1}`;
      activities.unshift({
        id: activityId,
        action: "write_tags",
        targets: updated.map((t) => t.title),
        before_state: {},
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
        undone: false,
      });
      return { updated, activityId };
    }
  );

  const engine: PrototypePlaybackEngine = {
    ...mockEngine,
    listLibrary: async () => tracks,
    refreshLibrary: async () => tracks,
    queryLibrary: queryLibrarySpy,
    queryLibraryTrackIds: async (filters: Partial<LibraryFilters> = {}) =>
      filterAndSortLibraryTrackIds(tracks, filters),
    getIncompleteTagsCount: async () =>
      tracks.filter((t) => t.status !== "missing" && !trackHasCompleteTags(t)).length,
    getTracksByIds: async (ids: string[]) => tracks.filter((t) => ids.includes(t.id)),
    updateTrackTags: updateTrackTagsSpy,
    bulkUpdateTags: bulkUpdateTagsSpy,
    listActivity: async () => [...activities],
  };

  return {
    engine,
    queryLibrarySpy,
    updateTrackTagsSpy,
    bulkUpdateTagsSpy,
  };
}

function getMobileViewModeButton(label: "Lista" | "Álbuns" | "Grade") {
  const matches = screen
    .getAllByRole("button", { name: new RegExp(`^${label}$`, "i") })
    .filter((btn) => btn.hasAttribute("aria-pressed"));
  return matches[0];
}

describe("Bug #14: preserve library scroll position, search, filters and view mode on save", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, "", "/library");
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    mockMobileMatchMedia();
    resetMockPlayback();
    resetPlaybackClockStore();
  });

  afterEach(() => {
    resetMockPlayback();
    resetPlaybackClockStore();
  });

  it("patches edited track in place without full reload and preserves scrollTop, search, filters, and list view even when sort order changes", async () => {
    const seededTracks: Track[] = Array.from({ length: 24 }, (_, idx) => {
      const num = String(idx + 1).padStart(2, "0");
      return makeTrack({
        id: `alpha-${num}`,
        title: `Alpha ${num}`,
        artist: "Banda Alpha",
        album: "Disco Alpha",
        codec: "m4a",
        created_at: 1760000000 + (24 - idx),
      });
    });

    const { engine, queryLibrarySpy, updateTrackTagsSpy } = makeTestEngine(seededTracks);
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(await screen.findByRole("button", { name: "Biblioteca" }));

    // Wait for initial tracks to load in mobile list view
    await waitFor(() => {
      expect(screen.getByText("Alpha 01")).toBeInTheDocument();
    });

    // Apply search query
    const searchInput = screen.getByLabelText("Buscar na biblioteca") as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: "Alpha" } });
    await waitFor(() => {
      expect(searchInput.value).toBe("Alpha");
    });

    // Apply a filter (e.g., format m4a via Filtros sheet)
    fireEvent.click(screen.getByRole("button", { name: /Filtros/i }));
    const sheet = await screen.findByRole("dialog", { name: /Filtros/i });
    const m4aButton = within(sheet).getByRole("button", { name: /m4a/i });
    fireEvent.click(m4aButton);
    // Close filter sheet
    fireEvent.click(within(sheet).getByRole("button", { name: /Fechar/i }));

    // Sort by Título so renaming Alpha 05 -> ZZZ Alpha Renamed changes its sort key
    fireEvent.click(screen.getByRole("button", { name: /Recentes/i }));
    const sortDialog = await screen.findByRole("dialog", { name: /Ordenar por/i });
    fireEvent.click(within(sortDialog).getAllByRole("button", { name: /Título/i })[0]);

    await waitFor(() => {
      expect(screen.getByText("Alpha 05")).toBeInTheDocument();
    });

    // Set scrollTop on library scroll region
    const scrollRegion = screen.getByTestId("library-scroll-region") as HTMLDivElement;
    Object.defineProperty(scrollRegion, "scrollTop", {
      value: 420,
      writable: true,
      configurable: true,
    });
    scrollRegion.scrollTop = 420;
    fireEvent.scroll(scrollRegion);

    await waitFor(() => {
      expect(queryLibrarySpy).toHaveBeenCalledWith(
        expect.objectContaining({ q: "Alpha", sort: "title" }),
        expect.anything(),
      );
    });

    const callsBeforeSave = queryLibrarySpy.mock.calls.length;

    // Open actions sheet for Alpha 05 and edit tags
    const rowTitle = screen.getByText("Alpha 05");
    const row = rowTitle.closest("[data-testid]") ?? rowTitle.parentElement?.parentElement;
    expect(row).toBeTruthy();
    const moreBtn = within(row as HTMLElement).getByRole("button", { name: /Mais ações|Ações/i });
    fireEvent.click(moreBtn);

    const editAction = await screen.findByTestId("track-menu-edit-tags");
    fireEvent.click(editAction);

    const dialog = await screen.findByRole("dialog", { name: /Editar tags/i });
    const titleInput = within(dialog).getByLabelText(/Título/i) as HTMLInputElement;
    // Rename to something that would sort to the end if re-sorted
    fireEvent.change(titleInput, { target: { value: "ZZZ Alpha Renamed" } });

    const saveBtn = within(dialog).getByRole("button", { name: /^Salvar$/i });
    await act(async () => {
      fireEvent.click(saveBtn);
    });

    await waitFor(() => {
      expect(updateTrackTagsSpy).toHaveBeenCalledTimes(1);
    });

    // Must patch in place — NO full library reload
    expect(queryLibrarySpy).toHaveBeenCalledTimes(callsBeforeSave);

    // Updated title is rendered in place
    expect(screen.getByText("ZZZ Alpha Renamed")).toBeInTheDocument();

    // Scroll position, search query, active filter, and list view mode are all preserved
    expect(scrollRegion.scrollTop).toBe(420);
    expect((screen.getByLabelText("Buscar na biblioteca") as HTMLInputElement).value).toBe("Alpha");
    expect(getMobileViewModeButton("Lista")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("mobile-virtual-list")).toBeInTheDocument();
  });

  it("preserves scrollTop, search, and grid view mode on batch save", async () => {
    const seededTracks: Track[] = Array.from({ length: 12 }, (_, idx) => {
      const num = String(idx + 1).padStart(2, "0");
      return makeTrack({
        id: `beta-${num}`,
        title: `Beta ${num}`,
        artist: "Banda Beta",
        album: "Disco Beta",
      });
    });

    const { engine, queryLibrarySpy, bulkUpdateTagsSpy } = makeTestEngine(seededTracks);
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(await screen.findByRole("button", { name: "Biblioteca" }));

    await waitFor(() => {
      expect(screen.getByText("Beta 01")).toBeInTheDocument();
    });

    // Switch to Grade (grid) view
    fireEvent.click(getMobileViewModeButton("Grade"));
    await waitFor(() => {
      expect(getMobileViewModeButton("Grade")).toHaveAttribute("aria-pressed", "true");
    });

    const searchInput = screen.getByLabelText("Buscar na biblioteca") as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: "Beta" } });
    await waitFor(() => {
      expect(queryLibrarySpy).toHaveBeenCalledTimes(2);
    });

    const scrollRegion = screen.getByTestId("library-scroll-region") as HTMLDivElement;
    Object.defineProperty(scrollRegion, "scrollTop", {
      value: 300,
      writable: true,
      configurable: true,
    });
    scrollRegion.scrollTop = 300;
    fireEvent.scroll(scrollRegion);

    // Select two tracks via their grid checkboxes and open bulk edit
    fireEvent.click(screen.getByLabelText("Selecionar Beta 01"));
    fireEvent.click(screen.getByLabelText("Selecionar Beta 02"));

    const editSelectedBtn = screen.getByRole("button", { name: /Editar tags das selecionadas/i });
    fireEvent.click(editSelectedBtn);

    const dialog = await screen.findByRole("dialog", { name: /Editar tags/i });
    const albumInput = within(dialog).getByLabelText(/^Álbum$/i);
    fireEvent.change(albumInput, { target: { value: "Disco Beta Remaster" } });

    const callsBeforeBulkSave = queryLibrarySpy.mock.calls.length;

    fireEvent.click(within(dialog).getByRole("button", { name: /^Salvar/i }));
    const confirmBtn = await screen.findByRole("button", { name: /Aplicar alterações/i });
    await act(async () => {
      fireEvent.click(confirmBtn);
    });

    await waitFor(() => {
      expect(bulkUpdateTagsSpy).toHaveBeenCalledTimes(1);
    });

    expect(queryLibrarySpy).toHaveBeenCalledTimes(callsBeforeBulkSave);
    expect(scrollRegion.scrollTop).toBe(300);
    expect((screen.getByLabelText("Buscar na biblioteca") as HTMLInputElement).value).toBe("Beta");
    expect(getMobileViewModeButton("Grade")).toHaveAttribute("aria-pressed", "true");
  });

  it("preserves scrollTop and albums view mode on individual save", async () => {
    const seededTracks: Track[] = [
      makeTrack({ id: "alb-1", title: "Faixa Um", artist: "Artista A", album: "Álbum A" }),
      makeTrack({ id: "alb-2", title: "Faixa Dois", artist: "Artista A", album: "Álbum A" }),
      makeTrack({ id: "alb-3", title: "Faixa Três", artist: "Artista B", album: "Álbum B" }),
    ];

    const { engine, queryLibrarySpy, updateTrackTagsSpy } = makeTestEngine(seededTracks);
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(await screen.findByRole("button", { name: "Biblioteca" }));

    await waitFor(() => {
      expect(screen.getByText("Faixa Um")).toBeInTheDocument();
    });

    // Switch to Álbuns view
    fireEvent.click(getMobileViewModeButton("Álbuns"));
    await waitFor(() => {
      expect(getMobileViewModeButton("Álbuns")).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByText("Álbum A")).toBeInTheDocument();
    });

    const scrollRegion = screen.getByTestId("library-scroll-region") as HTMLDivElement;
    Object.defineProperty(scrollRegion, "scrollTop", {
      value: 250,
      writable: true,
      configurable: true,
    });
    scrollRegion.scrollTop = 250;
    fireEvent.scroll(scrollRegion);

    const callsBeforeSave = queryLibrarySpy.mock.calls.length;

    // Open Álbum A and edit Faixa Um
    fireEvent.click(screen.getByText("Álbum A"));
    const trackButton = (await screen.findByText("Faixa Um")).closest("button");
    expect(trackButton).toBeTruthy();
    const moreBtn = within(trackButton!.parentElement as HTMLElement).getByRole("button", {
      name: /Mais ações|Ações/i,
    });
    fireEvent.click(moreBtn);
    fireEvent.click(await screen.findByTestId("track-menu-edit-tags"));

    const dialog = await screen.findByRole("dialog", { name: /Editar tags/i });
    const titleInput = within(dialog).getByLabelText(/Título/i);
    fireEvent.change(titleInput, { target: { value: "Faixa Um Editada" } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: /^Salvar/i }));
    });

    await waitFor(() => {
      expect(updateTrackTagsSpy).toHaveBeenCalledTimes(1);
    });

    expect(queryLibrarySpy).toHaveBeenCalledTimes(callsBeforeSave);
    expect(scrollRegion.scrollTop).toBe(250);
    expect(getMobileViewModeButton("Álbuns")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Faixa Um Editada")).toBeInTheDocument();
  });
});
