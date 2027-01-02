import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { LibraryAlbumsView } from "../src/components/LibraryAlbumsView";
import { LibraryGridView } from "../src/components/LibraryGridView";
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
});
