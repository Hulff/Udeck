import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import {
  TrackNormalizeSheet,
  buildTrackNormalizationPlan,
  computeNormalizationResult,
} from "../src/features/normalization";

function makeTrack(overrides: Partial<Track> & { id?: string; title: string }): Track {
  return {
    id: overrides.id ?? "t-1",
    path: "Music/test.m4a",
    artist: "Artist",
    album: "Album",
    album_artist: "Artist",
    albumArtist: "Artist",
    track_number: null,
    trackNumber: null,
    year: 2020,
    genre: "Rock",
    labels: [],
    duration_sec: 200,
    bitrate_kbps: 256,
    codec: "AAC",
    file_size_bytes: 4_000_000,
    has_cover: false,
    fingerprint: null,
    is_live: false,
    created_at: "2026-12-01T00:00:00Z",
    status: "present",
    ...overrides,
  };
}

function resolveDefault(track: Track) {
  const plan = buildTrackNormalizationPlan(track);
  const defaults = new Set(
    plan.items.filter((i) => i.defaultSelected).map((i) => i.id),
  );
  return { plan, ...computeNormalizationResult(plan, defaults) };
}

describe("Track normalization rules", () => {
  it("treats // as noise separator: removes pure noise by default, keeps non-noise unchecked", () => {
    const pure = resolveDefault(makeTrack({ title: "Música // Official Audio" }));
    expect(pure.patch.title).toBe("Música");

    const withContent = resolveDefault(makeTrack({ title: "Música // Live at Wembley" }));
    expect(withContent.patch.title).toBeUndefined();
    const opt = withContent.plan.items.find((i) => i.id === "double-slash-content");
    expect(opt).toBeDefined();
    expect(opt?.defaultSelected).toBe(false);

    // Applying when user checks the option
    const checked = new Set(
      withContent.plan.items.map((i) => i.id),
    );
    const applied = computeNormalizationResult(withContent.plan, checked);
    expect(applied.patch.title).toBe("Música");
  });

  it("recognizes noise terms in any order, case, or accent, without erasing single-word titles", () => {
    expect(resolveDefault(makeTrack({ title: "Track (Audio) Official" })).patch.title).toBe("Track");
    expect(resolveDefault(makeTrack({ title: "Track Official (Audio)" })).patch.title).toBe("Track");
    expect(resolveDefault(makeTrack({ title: "Track (Vídeo Oficial)" })).patch.title).toBe("Track");
    expect(resolveDefault(makeTrack({ title: "Track [Clip Officiel]" })).patch.title).toBe("Track");
    expect(resolveDefault(makeTrack({ title: "Track (4K)" })).patch.title).toBe("Track");
    expect(resolveDefault(makeTrack({ title: "Track (MV)" })).patch.title).toBe("Track");
    expect(resolveDefault(makeTrack({ title: "Track Vídeo Oficial" })).patch.title).toBe("Track");
    expect(resolveDefault(makeTrack({ title: "Track - 4K" })).patch.title).toBe("Track");

    // Single-word titles must NOT be erased
    expect(resolveDefault(makeTrack({ title: "Audio" })).patch.title).toBeUndefined();
    expect(resolveDefault(makeTrack({ title: "Oficial" })).patch.title).toBeUndefined();
    expect(resolveDefault(makeTrack({ title: "Video" })).patch.title).toBeUndefined();
  });

  it("extracts leading track number only with separator and moves to trackNumber only when empty or equal", () => {
    const emptyNum = resolveDefault(makeTrack({ title: "01 - Primeira Faixa", trackNumber: null, track_number: null }));
    expect(emptyNum.patch.title).toBe("Primeira Faixa");
    expect(emptyNum.patch.trackNumber).toBe(1);

    const dotSep = resolveDefault(makeTrack({ title: "03. Terceira Faixa", trackNumber: null, track_number: null }));
    expect(dotSep.patch.title).toBe("Terceira Faixa");
    expect(dotSep.patch.trackNumber).toBe(3);

    const sameNum = resolveDefault(makeTrack({ title: "02 - Segunda", trackNumber: 2, track_number: 2 }));
    expect(sameNum.patch.title).toBe("Segunda");
    expect(sameNum.patch.trackNumber).toBeUndefined();

    const diffNum = resolveDefault(makeTrack({ title: "02 - Segunda", trackNumber: 5, track_number: 5 }));
    expect(diffNum.patch.title).toBe("Segunda");
    expect(diffNum.patch.trackNumber).toBeUndefined();

    // Must NOT touch "20 Ligações"
    const noSep = resolveDefault(makeTrack({ title: "20 Ligações", trackNumber: null, track_number: null }));
    expect(noSep.patch.title).toBeUndefined();
    expect(noSep.patch.trackNumber).toBeUndefined();
  });

  it("suggests capitalization unchecked by default and preserves AC/DC", () => {
    const upper = resolveDefault(makeTrack({ title: "MINHA MUSICA" }));
    expect(upper.patch.title).toBeUndefined();
    const caseOpt = upper.plan.items.find((i) => i.id === "title-case");
    expect(caseOpt?.defaultSelected).toBe(false);
    expect(caseOpt?.previewAfter).toBe("Minha Musica");

    const acdc = resolveDefault(makeTrack({ title: "AC/DC", artist: "AC/DC", albumArtist: "AC/DC" }));
    expect(acdc.plan.items.find((i) => i.id === "title-case")).toBeUndefined();
    expect(acdc.patch).toEqual({});
  });

  it("keeps Remaster and Bonus Track intact", () => {
    const remaster = resolveDefault(makeTrack({ title: "Dreams (2017 Remaster)" }));
    expect(remaster.patch.title).toBeUndefined();

    const bonus = resolveDefault(makeTrack({ title: "Hidden Song (Bonus Track)" }));
    expect(bonus.patch.title).toBeUndefined();
  });
});

describe("TrackNormalizeSheet UI", () => {
  it("shows before/after comparison and applies only after confirmation", async () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    const track = makeTrack({
      id: "t-norm",
      title: "04. Minha Música // Official Audio",
      artist: "Banda   Legal - Topic",
      albumArtist: "Banda   Legal - Topic",
      trackNumber: null,
      track_number: null,
    });

    render(<TrackNormalizeSheet track={track} onClose={onClose} onApply={onApply} />);

    expect(screen.getByTestId("normalize-diff-title")).toHaveTextContent("Minha Música");
    expect(screen.getByTestId("normalize-diff-trackNumber")).toHaveTextContent("4");
    expect(screen.getByTestId("normalize-diff-artist")).toHaveTextContent("Banda Legal");

    // Cancel does not apply
    fireEvent.click(screen.getByText("Cancelar"));
    expect(onApply).not.toHaveBeenCalled();

    // Confirm applies patch and closes
    fireEvent.click(screen.getByTestId("normalize-apply-btn"));
    await waitFor(() => {
      expect(onApply).toHaveBeenCalledWith("t-norm", {
        title: "Minha Música",
        trackNumber: 4,
        artist: "Banda Legal",
        albumArtist: "Banda Legal",
      });
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("strips trailing VEVO suffix from artist and albumArtist while preserving standalone VEVO", () => {
    const vevoPlan = buildTrackNormalizationPlan(
      makeTrack({
        id: "t-vevo",
        title: "Trevo",
        artist: "AnavitoriaVEVO",
        albumArtist: "Anavitoria VEVO",
      }),
    );
    expect(vevoPlan.items.find((i) => i.field === "artist")?.previewAfter).toBe("Anavitoria");
    expect(vevoPlan.items.find((i) => i.field === "albumArtist")?.previewAfter).toBe("Anavitoria");

    const standalonePlan = buildTrackNormalizationPlan(
      makeTrack({
        id: "t-vevo-only",
        title: "Song",
        artist: "VEVO",
        albumArtist: "VEVO",
      }),
    );
    expect(standalonePlan.items.find((i) => i.field === "artist")).toBeUndefined();
  });
});
