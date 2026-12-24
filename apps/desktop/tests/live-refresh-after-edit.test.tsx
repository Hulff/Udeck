import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  deriveTrackTagsComplete,
  filterAndSortLibraryTracks,
  type ActivityLogEntry,
  type LibraryFilters,
  type Track,
  type TrackTagsPatch,
} from "@udeck/contracts";
import { App } from "../src/App";
import { mockEngine, resetMockPlayback, type PrototypePlaybackEngine } from "../src/mockEngine";
import { applyCoverCacheBuster, bumpCoverVersion, toCoverSizeUrl } from "../src/lib/media";

function makeTrack(overrides: Partial<Track> & { id: string; title: string }): Track {
  const base: Track = {
    id: overrides.id,
    path: `Music/${overrides.id}.m4a`,
    title: overrides.title,
    artist: "Artista Original",
    album: "Álbum Original",
    track_number: 1,
    trackNumber: 1,
    disc_number: 1,
    year: 2022,
    genre: "Pop",
    labels: [],
    duration_sec: 195,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 4_000_000,
    has_cover: true,
    coverRef: `https://udeck.localhost/cover/track/${encodeURIComponent(overrides.id)}`,
    fingerprint: null,
    is_live: false,
    status: "present",
    created_at: 1760000000,
  };
  const merged = { ...base, ...overrides };
  merged.tagsComplete = deriveTrackTagsComplete(merged);
  return merged;
}

describe("live refresh after editing tags or covers", () => {
  it("appends a cache-busting version query to local cover URLs when bumpCoverVersion is called", () => {
    const base = "https://udeck.localhost/cover/track/t-cache-1";
    const v1 = bumpCoverVersion(["t-cache-1"]);
    expect(applyCoverCacheBuster(base)).toBe(`${base}?v=${v1}`);
    expect(toCoverSizeUrl(base, "full")).toBe(`${base}?size=full&v=${v1}`);

    const v2 = bumpCoverVersion(["t-cache-1"]);
    expect(v2).toBeGreaterThan(v1);
    expect(applyCoverCacheBuster(base)).toBe(`${base}?v=${v2}`);
    expect(toCoverSizeUrl(base, "thumb")).toBe(`${base}?size=thumb&v=${v2}`);
  });

  it("updates library, player, queue, and coverRef immediately after editing tags", async () => {
    resetMockPlayback();
    window.localStorage.setItem("udeck.desktop.libraryView.v1", "list");

    let track = makeTrack({
      id: "t-live-1",
      title: "Título Antigo",
      artist: "Artista Antigo",
      album: "Álbum Antigo",
    });

    await mockEngine.play([track.id], 0);

    const customEngine: PrototypePlaybackEngine = {
      ...mockEngine,
      async queryLibrary(filters: Partial<LibraryFilters> = {}, options = {}) {
        return filterAndSortLibraryTracks([track], filters, options);
      },
      async listLibrary() {
        return [track];
      },
      async getTracksByIds(ids: string[]) {
        return ids.includes(track.id) ? [track] : [];
      },
      async getPlayerState() {
        return {
          status: "play",
          state: "play",
          trackId: track.id,
          songId: track.id,
          elapsedSec: 12,
          durationSec: track.duration_sec,
          volume: 80,
          repeat: false,
          single: false,
          random: false,
          consume: false,
          queueVersion: 1,
          errorCode: null,
          errorMessage: null,
        };
      },
      async getPlayerQueue() {
        return [
          {
            position: 0,
            trackId: track.id,
            songId: track.id,
            title: "Título Antigo",
            artist: "Artista Antigo",
            durationSec: track.duration_sec,
          },
        ];
      },
      async updateTrackTags(id: string, patch: TrackTagsPatch) {
        if (id !== track.id) throw new Error("not found");
        track = {
          ...track,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.artist !== undefined ? { artist: patch.artist } : {}),
          ...(patch.album !== undefined ? { album: patch.album } : {}),
        };
        return track;
      },
      async listActivity(): Promise<ActivityLogEntry[]> {
        return [];
      },
    };

    const { container } = render(<App initialEngineMode="demo" engineOverride={customEngine} />);

    // Navigate to library
    const libButtons = await screen.findAllByRole("button", { name: /biblioteca/i });
    fireEvent.click(libButtons[0]);

    expect((await screen.findAllByText("Título Antigo")).length).toBeGreaterThan(0);

    // Open tag editor on the library row
    fireEvent.keyDown(document.querySelector(".library-dense-row")!, { key: "Enter" });

    const titleInput = await screen.findByLabelText("Título");
    fireEvent.change(titleInput, { target: { value: "Título Novo" } });
    const artistInput = screen.getByLabelText("Artista");
    fireEvent.change(artistInput, { target: { value: "Artista Novo" } });

    const saveBtn = screen.getByRole("button", { name: /salvar/i });
    await act(async () => {
      fireEvent.click(saveBtn);
    });

    // Library and Now Playing bar reflect new title/artist without reload
    await waitFor(() => {
      expect(screen.getAllByText("Título Novo").length).toBeGreaterThan(0);
      expect(screen.getAllByText(/Artista Novo/).length).toBeGreaterThan(0);
    });
    expect(container.textContent).not.toContain("Título Antigo");

    // Dispatch cover update event and verify cache-buster updates coverRef in DOM
    await act(async () => {
      window.dispatchEvent(new CustomEvent("udeck:covers-updated", { detail: { trackIds: ["t-live-1"] } }));
    });
    await waitFor(() => {
      const imgs = Array.from(document.querySelectorAll("img"));
      const hasBusted = imgs.some((img) => img.getAttribute("src")?.includes("v="));
      expect(hasBusted).toBe(true);
    });
  });
});
