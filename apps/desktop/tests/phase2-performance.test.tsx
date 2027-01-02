import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { clearDecodedCoverCache } from "../src/components/DeferredCover";
import { LibraryAlbumsView } from "../src/components/LibraryAlbumsView";
import { LibraryGridView } from "../src/components/LibraryGridView";
import { LibraryView } from "../src/components/LibraryView";
import { MobileAlbumsView } from "../src/components/mobile/MobileAlbumsView";

function makePerfTrack(overrides: Partial<Track> & { id: string; title: string }): Track {
  return {
    id: overrides.id,
    path: `Music/${overrides.id}.m4a`,
    title: overrides.title,
    artist: "Artista Teste",
    album: "Álbum Teste",
    album_artist: "Artista Teste",
    albumArtist: "Artista Teste",
    track_number: 1,
    trackNumber: 1,
    disc_number: 1,
    year: 2025,
    genre: "Rock",
    labels: [],
    duration_sec: 190,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 5_000_000,
    has_cover: true,
    coverRef: `udeck://cover/track/${overrides.id}`,
    fingerprint: null,
    is_live: false,
    status: "present",
    created_at: 1760000000,
    tagsComplete: true,
    ...overrides,
  };
}

describe("Phase 2 — Performance optimizations", () => {
  afterEach(() => {
    vi.useRealTimers();
    clearDecodedCoverCache();
  });

  it("Priority 1: LibraryGridView, LibraryAlbumsView, and MobileAlbumsView request size=thumb cover URLs", () => {
    const trackA = makePerfTrack({ id: "t-grid", title: "Track Grid", album: "Album Grid" });
    const trackB = makePerfTrack({ id: "t-album", title: "Track Album", album: "Album Desktop" });
    const trackC = makePerfTrack({ id: "t-mob", title: "Track Mobile", album: "Album Mobile" });

    const grid = render(
      <LibraryGridView
        tracks={[trackA]}
        totalCount={1}
        columns={4}
        visibleCount={1}
        selectedIds={[]}
        activeTrackId={null}
        onToggleSelectTrack={vi.fn()}
        onEditTracks={vi.fn()}
      />,
    );
    const gridImgs = Array.from(grid.container.querySelectorAll("img"));
    expect(gridImgs).toHaveLength(1);
    expect(gridImgs[0].getAttribute("src")).toContain("size=thumb");
    expect(gridImgs[0].getAttribute("src")).not.toContain("size=full");

    const albums = render(
      <LibraryAlbumsView
        tracks={[trackB]}
        selectedIds={[]}
        activeTrackId={null}
        onToggleSelectTrack={vi.fn()}
        onEditTracks={vi.fn()}
      />,
    );
    const albumImgs = Array.from(albums.container.querySelectorAll("img"));
    expect(albumImgs).toHaveLength(1);
    expect(albumImgs[0].getAttribute("src")).toContain("size=thumb");
    expect(albumImgs[0].getAttribute("src")).not.toContain("size=full");

    const mobAlbums = render(
      <MobileAlbumsView
        tracks={[trackC]}
        onOpenActions={vi.fn()}
      />,
    );
    const mobImgs = Array.from(mobAlbums.container.querySelectorAll("img"));
    expect(mobImgs).toHaveLength(1);
    expect(mobImgs[0].getAttribute("src")).toContain("size=thumb");
    expect(mobImgs[0].getAttribute("src")).not.toContain("size=full");
  });

  it("Priority 2: desktop list rows in LibraryView use DeferredCover to defer cold covers past dwell delay", async () => {
    clearDecodedCoverCache();
    window.localStorage.setItem("udeck.library.viewMode", "list");
    const track = makePerfTrack({ id: "t-defer", title: "Deferred Desktop Track" });

    render(
      <LibraryView
        engineMode="local"
        refreshSignal={0}
        viewMode="list"
        queryLibrary={async () => ({
          items: [track],
          total_count: 1,
          filtered_count: 1,
          incomplete_count: 0,
          missing_count: 0,
          total_duration_sec: 190,
          facets: { artists: [], albums: [], genres: [], labels: [], formats: [], statuses: [], years: [] },
        })}
        suggestMetadata={async () => []}
        onSaveTrackTags={async () => null}
        onRequestBulkEditPlan={vi.fn()}
        onPlayTracks={vi.fn()}
      />,
    );

    const row = (await screen.findByText("Deferred Desktop Track")).closest(".library-dense-row")!;
    expect(row).toBeTruthy();

    // Immediately after mount (before DeferredCover dwellMs=140ms), cold cover <img> is deferred.
    expect(row.querySelector("img")).toBeNull();

    await act(async () => {
      await new Promise((r) => setTimeout(r, 180));
    });

    const img = row.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toContain("size=thumb");
  });
});
