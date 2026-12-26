import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { filterAndSortLibraryTracks, type AlbumPlanResponse, type AlbumTracksResponse, type LibraryFilters, type Track } from "@udeck/contracts";
import { App } from "../src/App";
import { mockEngine, type PrototypePlaybackEngine } from "../src/mockEngine";
import { notify } from "../src/lib/notify";
import * as tauriBridge from "../src/lib/tauriBridge";

function setMobileMatchMedia(isMobile: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: isMobile ? query.includes("max-width") : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

const sampleTracks: Track[] = [
  {
    id: "t-lib-1",
    path: "/music/one-more-time.m4a",
    title: "One More Time",
    artist: "Daft Punk",
    album: "Discovery",
    album_artist: "Daft Punk",
    track_number: 1,
    trackNumber: 1,
    disc_number: 1,
    year: 2001,
    genre: "Electronic",
    labels: [],
    duration_sec: 320,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 5_000_000,
    has_cover: true,
    fingerprint: null,
    is_live: false,
    status: "present",
    created_at: 1760000000,
  },
  {
    id: "t-lib-2",
    path: "/music/aerodynamic.m4a",
    title: "Aerodynamic",
    artist: "Daft Punk",
    album: "Discovery",
    album_artist: "Daft Punk",
    track_number: 2,
    trackNumber: 2,
    disc_number: 1,
    year: 2001,
    genre: "Electronic",
    labels: [],
    duration_sec: 212,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 4_000_000,
    has_cover: true,
    fingerprint: null,
    is_live: false,
    status: "present",
    created_at: 1760000001,
  },
];

const sampleTracksRes: AlbumTracksResponse = {
  release_group_id: "rg-discovery",
  release_id: "rel-deluxe",
  title: "Discovery",
  artist: "Daft Punk",
  year: 2001,
  editions: [
    {
      release_id: "rel-deluxe",
      title: "Discovery (Deluxe)",
      edition_label: "Deluxe",
      date: "2001-03-12",
      year: 2001,
      country: "JP",
    },
  ],
  tracks: [
    { disc: 1, position: 1, title: "One More Time", artist: "Daft Punk", duration_ms: 320000, in_library: true },
    { disc: 1, position: 2, title: "Aerodynamic", artist: "Daft Punk", duration_ms: 212000, in_library: false },
    { disc: 1, position: 3, title: "Digital Love", artist: "Daft Punk", duration_ms: 301000, in_library: false },
  ],
  total_duration_ms: 833000,
  cached: false,
};

const samplePlanRes: AlbumPlanResponse = {
  plan_id: "plan-discovery",
  release_group_id: "rg-discovery",
  release_id: "rel-deluxe",
  title: "Discovery",
  artist: "Daft Punk",
  year: 2001,
  total_count: 3,
  selected_count: 2,
  already_in_library_count: 1,
  tracks: [
    {
      disc: 1,
      position: 1,
      title: "One More Time",
      artist: "Daft Punk",
      duration_ms: 320000,
      in_library: true,
      selected: false,
      match_status: "matched",
      selected_source: null,
      alternatives: [],
    },
    {
      disc: 1,
      position: 2,
      title: "Aerodynamic",
      artist: "Daft Punk",
      duration_ms: 212000,
      in_library: false,
      selected: true,
      match_status: "matched",
      selected_source: { source_id: "yt-2", title: "Aerodynamic", artist: "Daft Punk", score: 95, duration_ms: 212000 },
      alternatives: [],
    },
    {
      disc: 1,
      position: 3,
      title: "Digital Love",
      artist: "Daft Punk",
      duration_ms: 301000,
      in_library: false,
      selected: true,
      match_status: "matched",
      selected_source: { source_id: "yt-3", title: "Digital Love", artist: "Daft Punk", score: 94, duration_ms: 301000 },
      alternatives: [],
    },
  ],
};

describe("wave1b: Analyze album -> Download missing tracks full flow", () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    window.localStorage.removeItem("udeck.desktop.libraryView.v1");
    vi.restoreAllMocks();
    notify.clearHistory();
  });

  function setupSpies(planAlbumImpl: PrototypePlaybackEngine["planAlbum"]) {
    vi.spyOn(tauriBridge, "isTauriRuntime").mockReturnValue(true);
    vi.spyOn(tauriBridge, "tauriInvoke").mockImplementation(async (cmd) => {
      if (cmd === "albums_search") {
        // Real backend payload uses release_group_id (no `id` field!)
        return [
          {
            release_group_id: "rg-discovery",
            title: "Discovery",
            artist: "Daft Punk",
            primary_type: "Album",
            secondary_types: [],
            first_release_date: "2001-03-12",
            score: 100,
          },
        ];
      }
      if (cmd === "analyze_library_album") {
        return {
          release_group_id: "rg-discovery",
          release_id: "rel-deluxe",
          title: "Discovery",
          artist: "Daft Punk",
          have_count: 1,
          total_count: 3,
          missing_count: 2,
          possible_duplicate_count: 0,
          editions: [{ release_id: "rel-deluxe", title: "Discovery (Deluxe)", date: "2001-03-12", country: "JP" }],
          tracks: [
            { position: 1, title: "One More Time", artist: "Daft Punk", status: "in_library", matched_track_id: "t-lib-1", matched_title: "One More Time" },
            { position: 2, title: "Aerodynamic", artist: "Daft Punk", status: "missing" },
            { position: 3, title: "Digital Love", artist: "Daft Punk", status: "missing" },
          ],
        };
      }
      return [];
    });

    const getAlbumTracksSpy = vi.fn(async () => sampleTracksRes);
    const planAlbumSpy = vi.fn(planAlbumImpl);
    const engine: PrototypePlaybackEngine = {
      ...mockEngine,
      async listLibrary() {
        return sampleTracks;
      },
      async queryLibrary(filters: Partial<LibraryFilters> = {}, options = {}) {
        return filterAndSortLibraryTracks(sampleTracks, filters, options);
      },
      getAlbumTracks: getAlbumTracksSpy,
      planAlbum: planAlbumSpy,
    };
    return { engine, getAlbumTracksSpy, planAlbumSpy };
  }

  async function navigateAndClickDownloadMissing() {
    const libTabs = await screen.findAllByRole("button", { name: /^Biblioteca$/i });
    fireEvent.click(libTabs[libTabs.length - 1]);

    const albumCard = await screen.findByText("Discovery");
    fireEvent.click(albumCard);

    const analyzeBtn = await screen.findByRole("button", { name: /Analisar álbum/i });
    fireEvent.click(analyzeBtn);

    const candBtn = await screen.findByText(/Daft Punk · 2001 · Album · 100%/);
    fireEvent.click(candBtn.closest("button")!);

    const missingBtn = await screen.findByRole("button", { name: /Baixar faltantes \(2\)/i });
    await waitFor(() => expect(missingBtn).not.toBeDisabled());
    fireEvent.click(missingBtn);
  }

  it("preserves release_group_id/release_id, shows error in chat and retry toast on mobile when planAlbum fails, then retries into plan dialog", async () => {
    setMobileMatchMedia(true);
    window.localStorage.setItem("udeck.desktop.libraryView.v1", "albums");
    let callCount = 0;
    const { engine, getAlbumTracksSpy, planAlbumSpy } = setupSpies(async () => {
      callCount += 1;
      if (callCount === 1) {
        throw new Error("Álbum sem faixas para planejar");
      }
      return samplePlanRes;
    });

    render(<App engineOverride={engine} />);
    await navigateAndClickDownloadMissing();

    await waitFor(() => {
      expect(planAlbumSpy).toHaveBeenCalledTimes(1);
    });
    expect(getAlbumTracksSpy).toHaveBeenCalledWith("rg-discovery", "rel-deluxe", false, undefined);
    expect(planAlbumSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        release_group_id: "rg-discovery",
        release_id: "rel-deluxe",
        title: "Discovery",
        artist: "Daft Punk",
        include: [2, 3],
      }),
    );

    // Chat must NOT fall back to blank home state — error message must appear in chat
    const errorMatches = await screen.findAllByText(/Álbum sem faixas para planejar/i);
    expect(errorMatches.length).toBeGreaterThan(0);

    // Error log must include album context
    const logs = notify.getErrorLogsText();
    expect(logs).toContain("rg-discovery");
    expect(logs).toContain("rel-deluxe");
    expect(logs).toContain("Discovery");
    expect(logs).toContain("Daft Punk");

    // Toast with "Tentar de novo" must be visible even on mobile
    const alertToast = await screen.findByRole("alert");
    const retryBtn = alertToast.querySelector("button.toast-retry") as HTMLButtonElement;
    expect(retryBtn).toBeTruthy();
    expect(retryBtn).toHaveTextContent(/Tentar de novo/i);
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(planAlbumSpy).toHaveBeenCalledTimes(2);
    });
    expect(planAlbumSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        release_group_id: "rg-discovery",
        release_id: "rel-deluxe",
        include: [2, 3],
      }),
    );

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/Discovery/);
    expect(dialog).toHaveTextContent(/2 de 3/i);
  });
});
