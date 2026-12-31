import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { LibraryQueryResult, SearchResult, Track } from "@udeck/contracts";
import { filterAndSortLibraryTracks } from "@udeck/contracts";
import {
  matchUdeckTracksAgainstLibrary,
  parseUdeckSelection,
  serializeUdeckSelection,
  shareOrDownloadUdeckSelection,
  type UdeckSelection,
} from "../src/utils/udeckSelection";
import { LibraryView } from "../src/components/LibraryView";
import { MobileLibraryControls } from "../src/components/mobile/MobileLibraryControls";
import { ImportSelectionSheet } from "../src/components/mobile/ImportSelectionSheet";

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "t-1",
    path: "/home/user/Music/Artist/track-1.m4a",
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
    coverRef: "https://i.ytimg.com/vi/abc123/mqdefault.jpg",
    duration_sec: 195,
    bitrate_kbps: 160,
    codec: "m4a",
    file_size_bytes: 4_000_000,
    has_cover: true,
    fingerprint: "fp-1",
    is_live: false,
    status: "present",
    created_at: 1700000000,
    ...overrides,
  };
}

function mockDesktopMatchMedia() {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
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

describe("Proposal #12 — .udeck format helper", () => {
  it("serializes tracks with version 1, optional name, and no local paths or audio bytes", () => {
    const t1 = makeTrack({
      id: "t-1",
      path: "/secret/local/path/song.m4a",
      title: "Midnight City",
      artist: "M83",
      album: "Hurry Up, We're Dreaming",
      track_number: 1,
      duration_sec: 243,
      coverRef: "https://example.com/cover.jpg",
    }) as Track & { videoId?: string };
    t1.videoId = "dX3k_QDnzHE";

    const t2 = makeTrack({
      id: "t-2",
      path: "/secret/local/path/song2.m4a",
      title: "Wait",
      artist: "M83",
      album: "Hurry Up, We're Dreaming",
      track_number: 2,
      duration_sec: 343,
      coverRef: "asset://localhost/local-cover.jpg",
    });

    const selection = serializeUdeckSelection([t1, t2], { name: "Synth Classics" });
    expect(selection.version).toBe(1);
    expect(selection.name).toBe("Synth Classics");
    expect(selection.tracks).toHaveLength(2);
    expect(selection.tracks[0]).toEqual({
      title: "Midnight City",
      artist: "M83",
      album: "Hurry Up, We're Dreaming",
      trackNumber: 1,
      durationSec: 243,
      videoId: "dX3k_QDnzHE",
      coverUrl: "https://example.com/cover.jpg",
    });
    expect(selection.tracks[1].coverUrl).toBeNull();

    const json = JSON.stringify(selection);
    expect(json).not.toContain("/secret/local/path");
    expect(json).not.toContain("asset://");
    expect(json).not.toContain("fingerprint");
  });

  it("parses and validates .udeck JSON and rejects invalid payloads", () => {
    const valid: UdeckSelection = {
      version: 1,
      name: "Roadtrip",
      tracks: [
        {
          title: "Track A",
          artist: "Artist A",
          album: "Album A",
          trackNumber: 1,
          durationSec: 200,
          videoId: "vid123",
          coverUrl: "https://example.com/a.jpg",
        },
      ],
    };

    const parsed = parseUdeckSelection(JSON.stringify(valid));
    expect(parsed.version).toBe(1);
    expect(parsed.name).toBe("Roadtrip");
    expect(parsed.tracks).toHaveLength(1);
    expect(parsed.tracks[0].videoId).toBe("vid123");

    expect(() => parseUdeckSelection("not json")).toThrow();
    expect(() => parseUdeckSelection(JSON.stringify({ version: 2, tracks: [] }))).toThrow();
    expect(() => parseUdeckSelection(JSON.stringify({ version: 1, tracks: [{ title: "" }] }))).toThrow();
  });

  it("matches imported tracks against library by videoId or normalized artist+title", () => {
    const libTrack1 = makeTrack({
      id: "lib-1",
      title: "Café del Mar",
      artist: "Energy 52",
    });
    const libTrack2 = makeTrack({
      id: "lib-2",
      title: "Different Title",
      artist: "Other Artist",
    }) as Track & { videoId?: string };
    libTrack2.videoId = "yt-999";

    const imported: UdeckSelection = {
      version: 1,
      tracks: [
        {
          title: "Cafe del Mar",
          artist: "energy 52",
          album: "Single",
          trackNumber: 1,
          durationSec: 220,
          videoId: null,
          coverUrl: null,
        },
        {
          title: "Renamed Track",
          artist: "Unknown",
          album: "Album",
          trackNumber: 2,
          durationSec: 180,
          videoId: "yt-999",
          coverUrl: null,
        },
        {
          title: "Brand New Song",
          artist: "New Artist",
          album: "New Album",
          trackNumber: 3,
          durationSec: 210,
          videoId: "yt-new",
          coverUrl: null,
        },
      ],
    };

    const matched = matchUdeckTracksAgainstLibrary(imported.tracks, [libTrack1, libTrack2]);
    expect(matched[0].alreadyInLibrary).toBe(true);
    expect(matched[1].alreadyInLibrary).toBe(true);
    expect(matched[2].alreadyInLibrary).toBe(false);
  });

  it("shares via navigator.share with File when supported, and falls back to Blob download", async () => {
    const selection: UdeckSelection = {
      version: 1,
      name: "My List",
      tracks: [
        {
          title: "Song 1",
          artist: "Artist 1",
          album: "Album 1",
          trackNumber: 1,
          durationSec: 180,
          videoId: "v1",
          coverUrl: null,
        },
      ],
    };

    const shareMock = vi.fn().mockResolvedValue(undefined);
    const canShareMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, "share", { configurable: true, value: shareMock });
    Object.defineProperty(navigator, "canShare", { configurable: true, value: canShareMock });

    const resultShare = await shareOrDownloadUdeckSelection(selection);
    expect(resultShare).toBe("shared");
    expect(shareMock).toHaveBeenCalledTimes(1);
    const shareArg = shareMock.mock.calls[0][0] as { files?: File[] };
    expect(shareArg.files?.[0]?.name).toMatch(/\.udeck$/);

    // Fallback when navigator.share is unavailable
    Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
    Object.defineProperty(navigator, "canShare", { configurable: true, value: undefined });
    const createObjectURL = vi.fn().mockReturnValue("blob:mock-url");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const resultDownload = await shareOrDownloadUdeckSelection(selection);
    expect(resultDownload).toBe("downloaded");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);

    clickSpy.mockRestore();
    vi.unstubAllGlobals();
  });
});

describe("Proposal #12 — Export & Import UI", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockDesktopMatchMedia();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders 'Exportar .udeck' in MobileLibraryControls when tracks are selected", () => {
    const onExportSelected = vi.fn();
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
        summaryText="2 faixas"
        loading={false}
        canPlayFiltered
        selectedCount={2}
        totalSelectableCount={2}
        onEditSelected={vi.fn()}
        onExportSelected={onExportSelected}
        onClearSelected={vi.fn()}
      />,
    );

    const exportBtn = screen.getByRole("button", { name: /exportar \.udeck/i });
    fireEvent.click(exportBtn);
    expect(onExportSelected).toHaveBeenCalledTimes(1);
  });

  it("opens ImportSelectionSheet from LibraryView, skips duplicates, and downloads with videoId or search fallback confirmation", async () => {
    const existingTrack = makeTrack({
      id: "t-existing",
      title: "Already Here",
      artist: "Existing Artist",
      album: "Existing Album",
    });

    const queryLibrary = vi.fn(async (): Promise<LibraryQueryResult> =>
      filterAndSortLibraryTracks([existingTrack], {}),
    );
    const onStartDownload = vi.fn().mockResolvedValue({ job_id: "j-1" });
    const onSearchTrack = vi.fn(async (): Promise<SearchResult[]> => [
      {
        id: "found-vid-2",
        candidate_id: "found-vid-2",
        title: "Missing No VideoId (Official Audio)",
        channel: "Search Artist",
        duration_sec: 205,
        coverRef: "https://i.ytimg.com/vi/found-vid-2/mqdefault.jpg",
        url: "https://www.youtube.com/watch?v=found-vid-2",
        similar_in_library: false,
        similar_track_title: null,
      },
    ]);

    render(
      <LibraryView
        engineMode="local"
        refreshSignal={0}
        queryLibrary={queryLibrary}
        suggestMetadata={async () => []}
        onSaveTrackTags={async () => {}}
        onRequestBulkEditPlan={() => {}}
        onRedownloadMissing={() => {}}
        onRequestRemoveMissing={() => {}}
        onImportSearchTrack={onSearchTrack}
        onImportStartDownload={onStartDownload}
      />,
    );

    const importTrigger = await screen.findByRole("button", { name: /importar \.udeck/i });
    fireEvent.click(importTrigger);

    const fileInput = await screen.findByLabelText(/selecionar arquivo \.udeck/i);
    const payload: UdeckSelection = {
      version: 1,
      name: "Shared Mix",
      tracks: [
        {
          title: "Already Here",
          artist: "Existing Artist",
          album: "Existing Album",
          trackNumber: 1,
          durationSec: 195,
          videoId: null,
          coverUrl: null,
        },
        {
          title: "Direct Video Track",
          artist: "Direct Artist",
          album: "Direct Album",
          trackNumber: 2,
          durationSec: 210,
          videoId: "direct-vid-1",
          coverUrl: "https://example.com/c1.jpg",
        },
        {
          title: "Missing No VideoId",
          artist: "Search Artist",
          album: "Search Album",
          trackNumber: 3,
          durationSec: 204,
          videoId: null,
          coverUrl: null,
        },
      ],
    };

    const file = new File([JSON.stringify(payload)], "shared-mix.udeck", {
      type: "application/json",
    });
    Object.defineProperty(file, "text", {
      value: async () => JSON.stringify(payload),
    });

    fireEvent.change(fileInput, { target: { files: [file] } });

    const sheet = screen.getByTestId("import-selection-sheet");
    await within(sheet).findByText("Already Here");
    expect(within(sheet).getAllByText(/já na biblioteca/i).length).toBeGreaterThanOrEqual(1);

    const checkboxes = within(sheet).getAllByRole("checkbox");
    expect(checkboxes[0]).not.toBeChecked(); // duplicate skipped
    expect(checkboxes[1]).toBeChecked();
    expect(checkboxes[2]).toBeChecked();

    const downloadBtn = screen.getByRole("button", { name: /baixar selecionadas/i });
    fireEvent.click(downloadBtn);

    // Direct videoId track starts immediately
    await waitFor(() => {
      expect(onStartDownload).toHaveBeenCalledWith(
        expect.objectContaining({
          videoId: "direct-vid-1",
          title: "Direct Video Track",
          artist: "Direct Artist",
        }),
      );
    });

    // Missing videoId triggers search and awaits user confirmation
    await waitFor(() => {
      expect(onSearchTrack).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Missing No VideoId",
          artist: "Search Artist",
          durationSec: 204,
        }),
      );
    });

    const confirmBtn = await screen.findByRole("button", { name: /confirmar/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(onStartDownload).toHaveBeenCalledWith(
        expect.objectContaining({
          videoId: "found-vid-2",
          title: "Missing No VideoId",
          artist: "Search Artist",
        }),
      );
    });
  });

  it("ImportSelectionSheet can be closed cleanly", () => {
    const onClose = vi.fn();
    render(
      <ImportSelectionSheet
        open
        onClose={onClose}
        existingTracks={[]}
        onSearchTrack={vi.fn()}
        onStartDownload={vi.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog");
    const closeBtn = within(dialog).getByRole("button", { name: /fechar/i });
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
