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
import { LibraryView } from "../src/components/LibraryView";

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
    genre: "Trap",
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

const SAMPLE_TRACKS: Track[] = [
  makeTrack({ id: "t-1", title: "Love Song", artist: "oShaman", album: "S1" }),
  makeTrack({ id: "t-2", title: "Night Ride", artist: "oShaman", album: "S1" }),
  makeTrack({ id: "t-3", title: "Coração de Gelo", artist: "WIU", album: "Manual" }),
  makeTrack({ id: "t-4", title: "Flow Espacial", artist: "WIU", album: "Manual" }),
  makeTrack({ id: "t-5", title: "Vampiro", artist: "Matuê", album: "333" }),
];

function renderMobileLibrary(
  tracks: Track[] = SAMPLE_TRACKS,
  overrideQuery?: (filters?: Partial<LibraryFilters>) => Promise<LibraryQueryResult>,
) {
  mockMobileMatchMedia();
  const queryLibrary = vi.fn(
    async (filters: Partial<LibraryFilters> = {}): Promise<LibraryQueryResult> => {
      if (overrideQuery) return overrideQuery(filters);
      return filterAndSortLibraryTracks(tracks, filters, { limit: 100 });
    },
  );

  const utils = render(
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

  return { ...utils, queryLibrary };
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(isTauriRuntime).mockReturnValue(false);
  vi.mocked(tauriInvoke).mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Bug #19 — Mobile search artist chips, multi-artist OR filter, and total counter", () => {
  it("suggests matching artists while typing and adds chip on tap", async () => {
    renderMobileLibrary();

    await waitFor(() => {
      expect(screen.getByText("Love Song")).toBeTruthy();
    });

    const searchInput = screen.getByRole("searchbox", { name: /buscar na biblioteca/i });
    fireEvent.change(searchInput, { target: { value: "oSha" } });

    const suggestions = await screen.findByRole("listbox", { name: /sugestões de artistas/i });
    const suggestionBtn = within(suggestions).getByRole("option", { name: /oShaman/i });
    fireEvent.click(suggestionBtn);

    // Chip is added and search input is cleared
    expect(screen.getByRole("button", { name: /remover filtro artista oShaman/i })).toBeTruthy();
    expect((searchInput as HTMLInputElement).value).toBe("");

    // Only oShaman tracks remain visible
    await waitFor(() => {
      expect(screen.getByText("Love Song")).toBeTruthy();
      expect(screen.getByText("Night Ride")).toBeTruthy();
      expect(screen.queryByText("Coração de Gelo")).toBeNull();
      expect(screen.queryByText("Vampiro")).toBeNull();
    });
  });

  it("confirms artist chip with comma (,) and combines multiple artists with OR", async () => {
    renderMobileLibrary();

    await waitFor(() => {
      expect(screen.getByText("Love Song")).toBeTruthy();
    });

    const searchInput = screen.getByRole("searchbox", { name: /buscar na biblioteca/i });

    // Confirm first artist with comma
    fireEvent.change(searchInput, { target: { value: "oShaman," } });
    expect(screen.getByRole("button", { name: /remover filtro artista oShaman/i })).toBeTruthy();
    expect((searchInput as HTMLInputElement).value).toBe("");

    // Confirm second artist with comma
    fireEvent.change(searchInput, { target: { value: "WIU," } });
    expect(screen.getByRole("button", { name: /remover filtro artista WIU/i })).toBeTruthy();
    expect((searchInput as HTMLInputElement).value).toBe("");

    // Both oShaman and WIU tracks must be listed (OR), Matuê excluded
    await waitFor(() => {
      expect(screen.getByText("Love Song")).toBeTruthy();
      expect(screen.getByText("Night Ride")).toBeTruthy();
      expect(screen.getByText("Coração de Gelo")).toBeTruthy();
      expect(screen.getByText("Flow Espacial")).toBeTruthy();
      expect(screen.queryByText("Vampiro")).toBeNull();
    });
  });

  it("shares exact artist state with the Filtros sheet in both directions", async () => {
    renderMobileLibrary();

    await waitFor(() => {
      expect(screen.getByText("Love Song")).toBeTruthy();
    });

    const searchInput = screen.getByRole("searchbox", { name: /buscar na biblioteca/i });
    fireEvent.change(searchInput, { target: { value: "oShaman," } });
    fireEvent.change(searchInput, { target: { value: "WIU," } });

    // Open Filtros sheet
    fireEvent.click(screen.getByRole("button", { name: /filtros/i }));

    const dialog = await screen.findByRole("dialog", { name: /filtros/i });
    const oShamanCheckbox = within(dialog).getByRole("checkbox", { name: /oShaman/i }) as HTMLInputElement;
    const wiuCheckbox = within(dialog).getByRole("checkbox", { name: /WIU/i }) as HTMLInputElement;
    const matueCheckbox = within(dialog).getByRole("checkbox", { name: /Matuê/i }) as HTMLInputElement;

    expect(oShamanCheckbox.checked).toBe(true);
    expect(wiuCheckbox.checked).toBe(true);
    expect(matueCheckbox.checked).toBe(false);

    // Uncheck oShaman and check Matuê inside Filtros sheet
    fireEvent.click(oShamanCheckbox);
    fireEvent.click(matueCheckbox);
    fireEvent.click(within(dialog).getByRole("button", { name: /aplicar/i }));

    // Search bar chips must reflect the exact updated state
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /remover filtro artista oShaman/i })).toBeNull();
      expect(screen.getByRole("button", { name: /remover filtro artista WIU/i })).toBeTruthy();
      expect(screen.getByRole("button", { name: /remover filtro artista Matuê/i })).toBeTruthy();
    });
  });

  it("keeps remaining text after comma as normal text search combined with active chips", async () => {
    renderMobileLibrary();

    await waitFor(() => {
      expect(screen.getByText("Love Song")).toBeTruthy();
    });

    const searchInput = screen.getByRole("searchbox", { name: /buscar na biblioteca/i });
    fireEvent.change(searchInput, { target: { value: "oShaman, love" } });

    expect(screen.getByRole("button", { name: /remover filtro artista oShaman/i })).toBeTruthy();
    expect((searchInput as HTMLInputElement).value).toBe("love");

    await waitFor(() => {
      expect(screen.getByText("Love Song")).toBeTruthy();
      expect(screen.queryByText("Night Ride")).toBeNull();
      expect(screen.queryByText("Coração de Gelo")).toBeNull();
    });
  });

  it("displays 'X de Y faixas' where Y is the total library track count (e.g. 9 de 741 faixas)", async () => {
    const nineTracks = Array.from({ length: 9 }, (_, i) =>
      makeTrack({
        id: `t-${i + 1}`,
        title: `Track ${i + 1}`,
        artist: "oShaman",
        album: "S1",
      }),
    );

    renderMobileLibrary(nineTracks, async (filters = {}) => {
      const base = filterAndSortLibraryTracks(nineTracks, filters, { limit: 100 });
      return {
        ...base,
        filtered_count: 9,
        total_count: 741,
      };
    });

    await waitFor(() => {
      expect(screen.getByText("Track 1")).toBeTruthy();
    });

    const searchInput = screen.getByRole("searchbox", { name: /buscar na biblioteca/i });
    fireEvent.change(searchInput, { target: { value: "oShaman," } });

    await waitFor(() => {
      expect(screen.getByText("9 de 741 faixas")).toBeTruthy();
    });
  });
});
