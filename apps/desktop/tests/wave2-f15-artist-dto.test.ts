import {
  ArtistLatestResponseSchema,
  ArtistSearchResponseSchema,
} from "@udeck/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTauriEngine } from "../src/engine/tauriEngine";

describe("F-15: tauriEngine artist search and getArtistLatest DTO alignment", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("maps artists_search Rust Vec<ArtistCandidate> to ArtistSearchResponseSchema with res.artists", async () => {
    const invokeMock = vi.fn(async (cmd: string) => {
      if (cmd === "artists_search") {
        return [
          {
            id: "a-1",
            name: "Arctic Monkeys",
            disambiguation: "British rock band",
            score: 100,
          },
        ];
      }
      return null;
    });
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const engine = createTauriEngine();
    const res = await engine.searchArtists("Arctic Monkeys");

    expect(() => ArtistSearchResponseSchema.parse(res)).not.toThrow();
    expect(res.artists).toHaveLength(1);
    expect(res.artists[0].name).toBe("Arctic Monkeys");
    expect(res.artists[0].country).toBeNull();
    expect(res.artists[0].begin_year).toBeNull();
  });

  it("maps artist_latest Rust Vec<AlbumCandidate> to ArtistLatestResponseSchema", async () => {
    const invokeMock = vi.fn(async (cmd: string) => {
      if (cmd === "artist_latest") {
        return [
          {
            release_group_id: "rg-1",
            title: "The Car",
            artist: "Arctic Monkeys",
            primary_type: "Album",
            secondary_types: [],
            first_release_date: "2022-10-21",
            score: 98.5,
            cover_url: null,
          },
        ];
      }
      return null;
    });
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const engine = createTauriEngine();
    const res = await engine.getArtistLatest("a-1", 5, "albums");

    expect(() => ArtistLatestResponseSchema.parse(res)).not.toThrow();
    expect(res.kind).toBe("albums");
    expect(res.albums).toHaveLength(1);
    expect(res.albums?.[0].id).toBe("rg-1");
    expect(res.albums?.[0].year).toBe(2022);
    expect(res.artist.id).toBe("a-1");
    expect(res.artist.name).toBe("Arctic Monkeys");
  });
});
