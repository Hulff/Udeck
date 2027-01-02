import { describe, expect, it } from "vitest";
import type { Track } from "@udeck/contracts";
import {
  REMOVABLE_KIND_META,
  analyzeTrackTitle,
  applySelectedRemovables,
  findNormalizableTracks,
  type RemovableKind,
} from "../src/lib/titleNormalizer";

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

function selectedIdsFor(
  removables: ReturnType<typeof analyzeTrackTitle>,
  includeKinds?: RemovableKind[],
): Set<string> {
  if (!includeKinds) {
    return new Set(removables.filter((r) => r.defaultSelected).map((r) => r.id));
  }
  const kindSet = new Set(includeKinds);
  return new Set(removables.filter((r) => kindSet.has(r.kind)).map((r) => r.id));
}

describe("titleNormalizer", () => {
  it("exposes metadata for all removable kinds with feat requiring approval", () => {
    expect(REMOVABLE_KIND_META.artist.requiresApproval).toBe(false);
    expect(REMOVABLE_KIND_META.audio.requiresApproval).toBe(false);
    expect(REMOVABLE_KIND_META.lyric.requiresApproval).toBe(false);
    expect(REMOVABLE_KIND_META.quotes.requiresApproval).toBe(false);
    expect(REMOVABLE_KIND_META.dash.requiresApproval).toBe(false);
    expect(REMOVABLE_KIND_META.feat.requiresApproval).toBe(true);
  });

  describe("artist removal", () => {
    it("removes prefix artist with separator", () => {
      const removables = analyzeTrackTitle({
        id: "1",
        title: "Drake - Hotline Bling",
        artist: "Drake",
      });
      expect(removables.some((r) => r.kind === "artist" && r.defaultSelected)).toBe(true);
      expect(
        applySelectedRemovables("Drake - Hotline Bling", removables, selectedIdsFor(removables)),
      ).toBe("Hotline Bling");
    });

    it("removes suffix artist with separator", () => {
      const removables = analyzeTrackTitle({
        id: "2",
        title: "Hotline Bling - Drake",
        artist: "Drake",
      });
      expect(removables.some((r) => r.kind === "artist" && r.defaultSelected)).toBe(true);
      expect(
        applySelectedRemovables("Hotline Bling - Drake", removables, selectedIdsFor(removables)),
      ).toBe("Hotline Bling");
    });

    it("matches artist accent- and case-insensitively and strips Topic suffix", () => {
      const removables = analyzeTrackTitle({
        id: "3",
        title: "CAETANO VELOSO — Sampa",
        artist: "Caetano Veloso - Topic",
      });
      expect(removables.some((r) => r.kind === "artist")).toBe(true);
      expect(
        applySelectedRemovables("CAETANO VELOSO — Sampa", removables, selectedIdsFor(removables)),
      ).toBe("Sampa");
    });

    it("preserves self-titled songs without emptying the title", () => {
      const removables = analyzeTrackTitle({
        id: "4",
        title: "Paramore",
        artist: "Paramore",
      });
      expect(removables).toEqual([]);
    });
  });

  describe("audio/video noise removal", () => {
    it.each([
      ["Hotline Bling (Official Audio)", "Hotline Bling"],
      ["Hotline Bling [Audio Oficial]", "Hotline Bling"],
      ["Hotline Bling (Áudio Oficial)", "Hotline Bling"],
      ["Hotline Bling (Official Music Video)", "Hotline Bling"],
      ["Hotline Bling (Clipe Oficial)", "Hotline Bling"],
      ["Hotline Bling [HD Audio]", "Hotline Bling"],
      ["Hotline Bling (Visualizer)", "Hotline Bling"],
      ["Hotline Bling - Official Audio", "Hotline Bling"],
      ["Hotline Bling | Audio", "Hotline Bling"],
    ])("cleans %s -> %s", (title, expected) => {
      const removables = analyzeTrackTitle({ id: "a", title, artist: "Drake" });
      expect(removables.some((r) => r.kind === "audio" && r.defaultSelected)).toBe(true);
      expect(applySelectedRemovables(title, removables, selectedIdsFor(removables))).toBe(expected);
    });
  });

  describe("lyric noise removal", () => {
    it.each([
      ["Sampa (Official Lyric Video)", "Sampa"],
      ["Sampa [Lyrics]", "Sampa"],
      ["Sampa (Letra Oficial)", "Sampa"],
      ["Sampa (Com Letra)", "Sampa"],
      ["Sampa (Legendado)", "Sampa"],
      ["Sampa (With Lyrics)", "Sampa"],
      ["Sampa - Lyrics", "Sampa"],
      ["Sampa | Lyric Video", "Sampa"],
    ])("cleans %s -> %s", (title, expected) => {
      const removables = analyzeTrackTitle({ id: "l", title, artist: "Caetano Veloso" });
      expect(removables.some((r) => r.kind === "lyric" && r.defaultSelected)).toBe(true);
      expect(applySelectedRemovables(title, removables, selectedIdsFor(removables))).toBe(expected);
    });
  });

  describe("quotes removal", () => {
    it("removes wrapping and stray double/curly quotes", () => {
      const cases: Array<[string, string]> = [
        ['"Hotline Bling"', "Hotline Bling"],
        ["“Hotline Bling”", "Hotline Bling"],
        ['Drake - "Hotline Bling" (Official Audio)', "Hotline Bling"],
      ];
      for (const [title, expected] of cases) {
        const removables = analyzeTrackTitle({ id: "q", title, artist: "Drake" });
        expect(removables.some((r) => r.kind === "quotes" && r.defaultSelected)).toBe(true);
        expect(applySelectedRemovables(title, removables, selectedIdsFor(removables))).toBe(expected);
      }
    });

    it("preserves apostrophes inside words", () => {
      const removables = analyzeTrackTitle({
        id: "q-safe",
        title: "Don't Stop Me Now",
        artist: "Queen",
      });
      expect(removables).toEqual([]);
    });
  });

  describe("dash and stray separator removal", () => {
    it("removes leading, trailing, repeated, and stray pipe separators", () => {
      const cases: Array<[string, string]> = [
        ["- Bohemian Rhapsody -", "Bohemian Rhapsody"],
        ["Song -- Remix", "Song Remix"],
        ["Song | ", "Song"],
      ];
      for (const [title, expected] of cases) {
        const removables = analyzeTrackTitle({ id: "d", title, artist: "Queen" });
        expect(removables.some((r) => r.kind === "dash" && r.defaultSelected)).toBe(true);
        expect(applySelectedRemovables(title, removables, selectedIdsFor(removables))).toBe(expected);
      }
    });

    it("preserves hyphenated words", () => {
      expect(analyzeTrackTitle({ id: "d1", title: "Anti-Hero", artist: "Taylor Swift" })).toEqual([]);
      expect(analyzeTrackTitle({ id: "d2", title: "Spider-Man", artist: "Ramones" })).toEqual([]);
    });
  });

  describe("feat removal with user approval", () => {
    it.each([
      ["Sampa (feat. Chico Buarque)", "Sampa"],
      ["Song [ft. Rihanna]", "Song"],
      ["Song (featuring Drake)", "Song"],
      ["Song (part. Anitta)", "Song"],
      ["Song (participação Gilberto Gil)", "Song"],
      ["Song (prod. Metro Boomin)", "Song"],
    ])("detects %s as defaultSelected=false and removes when approved -> %s", (title, expected) => {
      const removables = analyzeTrackTitle({ id: "f", title, artist: "Artist" });
      const feat = removables.find((r) => r.kind === "feat");
      expect(feat).toBeDefined();
      expect(feat?.defaultSelected).toBe(false);

      // Default selection preserves feat
      expect(applySelectedRemovables(title, removables, selectedIdsFor(removables))).toBe(title);

      // Approving feat removes it
      const approved = new Set([...selectedIdsFor(removables), feat!.id]);
      expect(applySelectedRemovables(title, removables, approved)).toBe(expected);
    });

    it("detects unbracketed trailing feat before following brackets", () => {
      const title = "Blinding Lights feat. Rosalía (Official Audio)";
      const removables = analyzeTrackTitle({ id: "f-unb", title, artist: "The Weeknd" });
      const feat = removables.find((r) => r.kind === "feat");
      const audio = removables.find((r) => r.kind === "audio");

      expect(feat).toBeDefined();
      expect(feat?.defaultSelected).toBe(false);
      expect(audio).toBeDefined();
      expect(audio?.defaultSelected).toBe(true);

      // Default removes only (Official Audio)
      expect(applySelectedRemovables(title, removables, selectedIdsFor(removables))).toBe(
        "Blinding Lights feat. Rosalía",
      );

      // Approving feat removes both
      const approved = new Set([...selectedIdsFor(removables), feat!.id]);
      expect(applySelectedRemovables(title, removables, approved)).toBe("Blinding Lights");
    });
  });

  describe("combined and edge cases", () => {
    it("combines artist, quotes, feat (unselected by default), and audio", () => {
      const title = 'Drake - "Hotline Bling" (feat. Rihanna) [Official Audio]';
      const removables = analyzeTrackTitle({ id: "combo", title, artist: "Drake" });

      expect(removables.map((r) => r.kind)).toEqual(
        expect.arrayContaining(["artist", "quotes", "feat", "audio"]),
      );

      expect(applySelectedRemovables(title, removables, selectedIdsFor(removables))).toBe(
        "Hotline Bling (feat. Rihanna)",
      );

      const allIds = new Set(removables.map((r) => r.id));
      expect(applySelectedRemovables(title, removables, allIds)).toBe("Hotline Bling");
    });

    it("falls back to originalTitle.trim() if selected removables would empty the title", () => {
      const title = " (Official Audio) ";
      const removables = analyzeTrackTitle({ id: "empty-guard", title, artist: "Artist" });
      const allIds = new Set(removables.map((r) => r.id));
      expect(applySelectedRemovables(title, removables, allIds)).toBe("(Official Audio)");
    });

    it("findNormalizableTracks omits clean tracks and includes feat-only tracks", () => {
      const tracks = [
        makeTrack({ id: "clean", title: "Anti-Hero", artist: "Taylor Swift" }),
        makeTrack({ id: "feat-only", title: "Sampa (feat. Chico Buarque)", artist: "Caetano Veloso" }),
        makeTrack({ id: "dirty", title: "Drake - Hotline Bling (Official Audio)", artist: "Drake" }),
      ];

      const entries = findNormalizableTracks(tracks);
      expect(entries.map((e) => e.track.id)).toEqual(["feat-only", "dirty"]);
      expect(entries[0].defaultSelectedIds).toEqual([]);
      expect(entries[0].defaultPreviewTitle).toBe("Sampa (feat. Chico Buarque)");
      expect(entries[1].defaultPreviewTitle).toBe("Hotline Bling");
    });

    it("supports Phase 3 fixes: // separator, fuzzy artist typo, Coldplay Live and Let Die, non-Latin CJK, no auto A - B without artist, and AC/DC", () => {
      // 1. Coldplay - Live and Let Die preserves song title
      const coldplay = analyzeTrackTitle({
        id: "p3-coldplay",
        title: "Coldplay - Live and Let Die",
        artist: "Coldplay",
      });
      expect(
        applySelectedRemovables("Coldplay - Live and Let Die", coldplay, selectedIdsFor(coldplay)),
      ).toBe("Live and Let Die");

      // 2. // separator for artist/title
      const doubleSlash = analyzeTrackTitle({
        id: "p3-slash",
        title: "trey songz // foreign",
        artist: "Trey Songz",
      });
      expect(doubleSlash.some((r) => r.kind === "artist")).toBe(true);
      expect(
        applySelectedRemovables("trey songz // foreign", doubleSlash, selectedIdsFor(doubleSlash)),
      ).toBe("foreign");

      // 3. Fuzzy artist match (Damerau-Levenshtein <= 1 for >= 5 chars)
      const fuzzy = analyzeTrackTitle({
        id: "p3-fuzzy",
        title: "Shaman - Mudar (Demon Slayer)",
        artist: "oShaman",
      });
      expect(fuzzy.some((r) => r.kind === "artist")).toBe(true);
      expect(
        applySelectedRemovables("Shaman - Mudar (Demon Slayer)", fuzzy, selectedIdsFor(fuzzy)),
      ).toBe("Mudar (Demon Slayer)");

      // 4. Non-Latin script preserved
      const nonLatin = analyzeTrackTitle({
        id: "p3-cjk",
        title: "神山羊 - YELLOW (Official Video)",
        artist: "神山羊",
      });
      expect(
        applySelectedRemovables(
          "神山羊 - YELLOW (Official Video)",
          nonLatin,
          selectedIdsFor(nonLatin),
        ),
      ).toBe("YELLOW");

      // 5. Unknown artist: A - B is never stripped automatically
      expect(analyzeTrackTitle({ id: "p3-no-artist", title: "A - B", artist: "" })).toEqual([]);

      // 6. AC/DC stays intact
      expect(
        analyzeTrackTitle({ id: "p3-acdc", title: "Back in Black", artist: "AC/DC" }),
      ).toEqual([]);
    });
  });
});
