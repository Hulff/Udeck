import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";

vi.mock("../src/lib/tauriBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/tauriBridge")>();
  return {
    ...actual,
    isTauriRuntime: vi.fn(() => true),
    tauriInvoke: vi.fn(),
  };
});

import { isTauriRuntime, tauriInvoke } from "../src/lib/tauriBridge";
import { CoverSearchPanel } from "../src/components/mobile/CoverSearchPanel";
import { MobileAlbumsView } from "../src/components/mobile/MobileAlbumsView";

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "t-1",
    path: "Music/Artist/t-1.opus",
    title: "Track One",
    artist: "Baco Exu do Blues",
    album: "Bluesman",
    album_artist: "Baco Exu do Blues",
    albumArtist: "Baco Exu do Blues",
    track_number: 1,
    trackNumber: 1,
    disc_number: 1,
    year: 2018,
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
    status: "ready",
    ...overrides,
  };
}

describe("CoverSearchPanel", () => {
  beforeEach(() => {
    vi.mocked(isTauriRuntime).mockReturnValue(true);
    vi.mocked(tauriInvoke).mockReset();
  });

  it("searches candidates on mount, filters by source, keeps embed unchecked, and applies selected cover", async () => {
    vi.mocked(tauriInvoke).mockImplementation(async (cmd: string) => {
      if (cmd === "search_cover_candidates") {
        return [
          {
            id: "cand-itunes-1",
            source: "itunes",
            preview_url: "udeck://cover/candidate/cand-itunes-1",
            full_url: "https://is1-ssl.mzstatic.com/image/thumb/600x600bb.jpg",
            width: 600,
            height: 600,
            album_title: "Bluesman",
            artist_name: "Baco Exu do Blues",
            score: 96,
          },
          {
            id: "cand-deezer-1",
            source: "deezer",
            preview_url: "udeck://cover/candidate/cand-deezer-1",
            full_url: "https://cdn-images.dzcdn.net/images/cover/1000x1000.jpg",
            width: 1000,
            height: 1000,
            album_title: "Bluesman",
            artist_name: "Baco Exu do Blues",
            score: 92,
          },
        ];
      }
      if (cmd === "apply_album_cover") {
        return { album_hash: "abc123", updated_tracks: 2 };
      }
      return [];
    });

    const onApplied = vi.fn();
    render(
      <CoverSearchPanel
        album="Bluesman"
        artist="Baco Exu do Blues"
        trackIds={["t-1", "t-2"]}
        onBack={vi.fn()}
        onApplied={onApplied}
      />,
    );

    expect(screen.getByLabelText("Álbum")).toHaveValue("Bluesman");
    expect(screen.getByLabelText("Artista")).toHaveValue("Baco Exu do Blues");

    await waitFor(() => {
      expect(tauriInvoke).toHaveBeenCalledWith("search_cover_candidates", {
        album: "Bluesman",
        artist: "Baco Exu do Blues",
        track: null,
        sources: ["itunes", "deezer"],
      });
      expect(tauriInvoke).toHaveBeenCalledWith("search_cover_candidates", {
        album: "Bluesman",
        artist: "Baco Exu do Blues",
        track: null,
        sources: ["coverartarchive"],
      });
    });

    const cards = await screen.findAllByTestId("cover-candidate-card");
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent("600×600");
    expect(cards[0]).toHaveTextContent(/iTunes/i);

    const embedCheckbox = screen.getByRole("checkbox", { name: /Embutir nos arquivos de áudio/i });
    expect(embedCheckbox).not.toBeChecked();

    const applyBtn = screen.getByRole("button", { name: /Aplicar capa/i });
    expect(applyBtn).toBeDisabled();

    // Select first candidate and apply with default embedInFiles = false
    fireEvent.click(cards[0]);
    expect(applyBtn).toBeEnabled();
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(tauriInvoke).toHaveBeenCalledWith("apply_album_cover", {
        trackIds: ["t-1", "t-2"],
        artist: "Baco Exu do Blues",
        album: "Bluesman",
        sourceUrl: "https://is1-ssl.mzstatic.com/image/thumb/600x600bb.jpg",
        embedInFiles: false,
        singleTrackOnly: false,
      });
    });
    expect(onApplied).toHaveBeenCalled();

    // Check embedInFiles -> passes true
    fireEvent.click(embedCheckbox);
    fireEvent.click(applyBtn);
    await waitFor(() => {
      expect(tauriInvoke).toHaveBeenCalledWith("apply_album_cover", {
        trackIds: ["t-1", "t-2"],
        artist: "Baco Exu do Blues",
        album: "Bluesman",
        sourceUrl: "https://is1-ssl.mzstatic.com/image/thumb/600x600bb.jpg",
        embedInFiles: true,
        singleTrackOnly: false,
      });
    });

    // Source chip filter re-queries with ["itunes"]
    fireEvent.click(screen.getByRole("button", { name: /^iTunes$/i }));
    await waitFor(() => {
      expect(tauriInvoke).toHaveBeenCalledWith("search_cover_candidates", {
        album: "Bluesman",
        artist: "Baco Exu do Blues",
        track: null,
        sources: ["itunes"],
      });
    });
  });
});

describe("MobileAlbumsView cover search & MusicBrainz CAA integration", () => {
  beforeEach(() => {
    vi.mocked(isTauriRuntime).mockReturnValue(true);
    vi.mocked(tauriInvoke).mockReset();
  });

  it("opens Buscar capa sub-view from Editar and fetches CAA preview in MusicBrainz diff", async () => {
    vi.mocked(tauriInvoke).mockImplementation(async (cmd: string) => {
      if (cmd === "albums_search") {
        return [
          {
            id: "rg-bluesman",
            release_group_id: "rg-bluesman",
            title: "Bluesman",
            artist: "Baco Exu do Blues",
            first_release_date: "2018-11-23",
            primary_type: "Album",
            score: 100,
          },
        ];
      }
      if (cmd === "album_tracks") {
        return [{ position: 1, title: "Bluesman" }];
      }
      if (cmd === "search_cover_candidates") {
        return [
          {
            id: "cand-caa-1",
            source: "coverartarchive",
            preview_url: "udeck://cover/candidate/cand-caa-1",
            full_url: "https://coverartarchive.org/release-group/rg-bluesman/front-500",
            width: 500,
            height: 500,
            album_title: "Bluesman",
            artist_name: "Baco Exu do Blues",
            score: 100,
          },
        ];
      }
      return [];
    });

    const tracks = [
      makeTrack({ id: "t-1", title: "Bluesman", has_cover: false }),
      makeTrack({ id: "t-2", title: "Queima Minha Pele", track_number: 2, has_cover: false }),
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

    fireEvent.click(screen.getByTestId("mobile-album-card"));
    const sheet = screen.getByTestId("mobile-album-sheet");

    // 1. Editar -> Buscar capa sub-view
    fireEvent.click(within(sheet).getByRole("button", { name: /^editar$/i }));
    const searchCoverBtn = within(sheet).getByRole("button", { name: /buscar capa/i });
    fireEvent.click(searchCoverBtn);

    expect(within(sheet).getByRole("button", { name: /voltar/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(tauriInvoke).toHaveBeenCalledWith("search_cover_candidates", expect.objectContaining({
        album: "Bluesman",
        artist: "Baco Exu do Blues",
      }));
    });

    // Voltar -> main
    fireEvent.click(within(sheet).getByRole("button", { name: /voltar/i }));

    // 2. MusicBrainz -> Diff -> CAA cover preview
    fireEvent.click(within(sheet).getByRole("button", { name: /^musicbrainz$/i }));
    const candItem = await within(sheet).findByRole("button", { name: /Bluesman.*100%/i });
    fireEvent.click(candItem);

    await waitFor(() => {
      expect(tauriInvoke).toHaveBeenCalledWith("search_cover_candidates", {
        album: "Bluesman",
        artist: "Baco Exu do Blues",
        mbid: "rg-bluesman",
        sources: ["coverartarchive"],
      });
    });

    expect(
      await within(sheet).findByRole("checkbox", { name: /Aplicar capa do Cover Art Archive/i }),
    ).toBeInTheDocument();
  });
});
