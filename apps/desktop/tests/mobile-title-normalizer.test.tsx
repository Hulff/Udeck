import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { OrganizeNormalizeView } from "../src/components/OrganizeNormalizeView";
import { findNormalizableTracks } from "../src/lib/titleNormalizer";

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "t-mobile-18",
    path: "Music/Shaman/t-mobile-18.opus",
    title: "Shaman - Mudar (Demon Slayer)",
    artist: "Shaman",
    album: "Singles",
    album_artist: "Shaman",
    albumArtist: "Shaman",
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
    fingerprint: "fp-mobile-18",
    is_live: false,
    status: "ready",
    ...overrides,
  };
}

describe("OrganizeNormalizeView antes -> depois confirmation preview", () => {
  it("shows an antes -> depois confirmation preview before saving and hides it when nothing is selected", () => {
    const track = makeTrack();
    const entries = findNormalizableTracks([track]);
    const onApply = vi.fn();

    render(<OrganizeNormalizeView entries={entries} applying={false} onApply={onApply} />);

    const card = screen.getByTestId("normalize-track-t-mobile-18");
    const preview = within(card).getByTestId("normalize-preview-t-mobile-18");
    expect(preview).toHaveTextContent(/antes\s*→\s*depois/i);
    expect(preview).toHaveTextContent("Shaman - Mudar (Demon Slayer) → Mudar (Demon Slayer)");

    // Unchecking the removable hides the antes -> depois preview
    const artistCheckbox = within(card).getByRole("checkbox", { name: /Artista no título/i });
    fireEvent.click(artistCheckbox);
    expect(within(card).queryByTestId("normalize-preview-t-mobile-18")).not.toBeInTheDocument();

    // Re-checking restores the preview and allows saving
    fireEvent.click(artistCheckbox);
    expect(within(card).getByTestId("normalize-preview-t-mobile-18")).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: "Aplicar" }));
    expect(onApply).toHaveBeenCalledWith([{ track, title: "Mudar (Demon Slayer)" }]);
  });
});
