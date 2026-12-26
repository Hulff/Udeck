import { createRef } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { MobileAlbumsView } from "../src/components/mobile/MobileAlbumsView";
import { MobileArtistsView } from "../src/features/artists/MobileArtistsView";

function makeTrack(id: string, artist: string, album: string): Track {
  return {
    id,
    path: `Music/${id}.m4a`,
    title: `Track ${id}`,
    artist,
    album,
    album_artist: artist,
    albumArtist: artist,
    track_number: 1,
    trackNumber: 1,
    year: 2024,
    genre: "Rock",
    labels: [],
    duration_sec: 180,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 4_000_000,
    has_cover: false,
    coverRef: null,
    fingerprint: null,
    is_live: false,
    status: "present",
    created_at: 1760000000,
  };
}

describe("F-27 mobile virtualization", () => {
  it("virtualizes large MobileAlbumsView grids with scrollElementRef while keeping jsdom safe", () => {
    const tracks: Track[] = [];
    for (let i = 0; i < 60; i++) {
      tracks.push(makeTrack(`a-${i}-1`, `Artist ${i}`, `Album ${i}`));
      tracks.push(makeTrack(`a-${i}-2`, `Artist ${i}`, `Album ${i}`));
    }

    const scrollRef = createRef<HTMLDivElement>();
    const { rerender } = render(
      <div ref={scrollRef} style={{ height: 600, overflowY: "auto" }}>
        <MobileAlbumsView
          tracks={tracks}
          scrollElementRef={scrollRef}
          onOpenActions={vi.fn()}
        />
      </div>,
    );

    rerender(
      <div ref={scrollRef} style={{ height: 600, overflowY: "auto" }}>
        <MobileAlbumsView
          tracks={tracks}
          scrollElementRef={scrollRef}
          onOpenActions={vi.fn()}
        />
      </div>,
    );

    const grid = screen.getByTestId("mobile-albums-grid");
    const cards = screen.getAllByTestId("mobile-album-card");
    expect(grid.style.height).toBeTruthy();
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.length).toBeLessThan(60);
  });

  it("virtualizes large MobileArtistsView grids with scrollElementRef while keeping jsdom safe", () => {
    const tracks: Track[] = [];
    for (let i = 0; i < 60; i++) {
      tracks.push(makeTrack(`ar-${i}`, `Artist ${i}`, `Album ${i}`));
    }

    const scrollRef = createRef<HTMLDivElement>();
    const { rerender } = render(
      <div ref={scrollRef} style={{ height: 600, overflowY: "auto" }}>
        <MobileArtistsView
          tracks={tracks}
          scrollElementRef={scrollRef}
          onOpenActions={vi.fn()}
        />
      </div>,
    );

    rerender(
      <div ref={scrollRef} style={{ height: 600, overflowY: "auto" }}>
        <MobileArtistsView
          tracks={tracks}
          scrollElementRef={scrollRef}
          onOpenActions={vi.fn()}
        />
      </div>,
    );

    const grid = screen.getByTestId("mobile-artists-grid");
    const cards = screen.getAllByTestId("mobile-artist-card");
    expect(grid.style.height).toBeTruthy();
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.length).toBeLessThan(60);
  });
});
