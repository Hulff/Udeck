import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { OrganizeNormalizeView } from "../src/components/OrganizeNormalizeView";
import { findNormalizableTracks } from "../src/lib/titleNormalizer";
import { App } from "../src/App";
import { mockEngine, type PrototypeEngine } from "../src/mockEngine";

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

describe("OrganizeNormalizeView", () => {
  it("renders empty state when there are no normalizable tracks", () => {
    render(<OrganizeNormalizeView entries={[]} applying={false} onApply={vi.fn()} />);
    expect(screen.getByText(/Nenhum título para normalizar/i)).toBeInTheDocument();
  });

  it("lists found tracks, keeps feat unchecked by default, updates live preview on toggle, and applies selected items", () => {
    const tracks = [
      makeTrack({
        id: "t-dirty",
        title: 'Drake - "Hotline Bling" [Official Audio]',
        artist: "Drake",
      }),
      makeTrack({
        id: "t-feat",
        title: "Sampa (feat. Chico Buarque)",
        artist: "Caetano Veloso",
      }),
    ];
    const entries = findNormalizableTracks(tracks);
    const onApply = vi.fn();

    render(<OrganizeNormalizeView entries={entries} applying={false} onApply={onApply} />);

    // Removables selector panel shows categories with counts; feat starts unchecked
    const panel = screen.getByRole("region", { name: "Itens removíveis" });
    const featGlobalCheckbox = within(panel).getByRole("checkbox", { name: /Participação \(feat\)/i });
    expect(featGlobalCheckbox).not.toBeChecked();

    const artistGlobalCheckbox = within(panel).getByRole("checkbox", { name: /Artista no título/i });
    expect(artistGlobalCheckbox).toBeChecked();

    // Per-track card for feat-only track starts with disabled Aplicar button
    const featCard = screen.getByTestId("normalize-track-t-feat");
    const featApplyBtn = within(featCard).getByRole("button", { name: "Aplicar" });
    expect(featApplyBtn).toBeDisabled();

    // Bulk apply initially only includes t-dirty (1 track)
    const bulkBtn = screen.getByRole("button", { name: /Aplicar selecionados \(1\)/i });
    expect(bulkBtn).toBeEnabled();

    // Toggle per-track feat checkbox -> preview updates and Aplicar becomes enabled
    const featTrackCheckbox = within(featCard).getByRole("checkbox", { name: /feat\. Chico Buarque/i });
    expect(featTrackCheckbox).not.toBeChecked();
    fireEvent.click(featTrackCheckbox);
    expect(featTrackCheckbox).toBeChecked();
    expect(within(featCard).getByText("Sampa")).toBeInTheDocument();
    expect(featApplyBtn).toBeEnabled();
    expect(screen.getByRole("button", { name: /Aplicar selecionados \(2\)/i })).toBeEnabled();

    // Since the only feat item was checked on the track, global feat is now checked; clicking it unchecks all feat items
    expect(featGlobalCheckbox).toBeChecked();
    fireEvent.click(featGlobalCheckbox);
    expect(featGlobalCheckbox).not.toBeChecked();
    expect(featTrackCheckbox).not.toBeChecked();
    expect(featApplyBtn).toBeDisabled();

    // Click per-track Aplicar on t-dirty
    const dirtyCard = screen.getByTestId("normalize-track-t-dirty");
    expect(within(dirtyCard).getByText("Hotline Bling")).toBeInTheDocument();
    fireEvent.click(within(dirtyCard).getByRole("button", { name: "Aplicar" }));
    expect(onApply).toHaveBeenCalledWith([{ track: tracks[0], title: "Hotline Bling" }]);

    // Approve feat globally and click bulk Aplicar selecionados (2)
    fireEvent.click(featGlobalCheckbox);
    fireEvent.click(screen.getByRole("button", { name: /Aplicar selecionados \(2\)/i }));
    expect(onApply).toHaveBeenLastCalledWith([
      { track: tracks[0], title: "Hotline Bling" },
      { track: tracks[1], title: "Sampa" },
    ]);
  });
});

describe("Organizar -> Normalizar integration in App", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.location.hash = "#duplicates";
  });

  it("navigates to Normalizar tab, approves feat removal, and persists updated title via updateTrackTags", async () => {
    const tracks: Track[] = [
      makeTrack({
        id: "t-int-1",
        title: "Drake - Hotline Bling (feat. Rihanna) [Official Audio]",
        artist: "Drake",
      }),
    ];

    const updateTrackTags = vi.fn(async (id: string, patch: { title?: string }) => {
      const target = tracks.find((t) => t.id === id);
      if (!target) throw new Error("not found");
      const updated = { ...target, ...patch };
      tracks[0] = updated;
      return updated;
    });

    const engine: PrototypeEngine = {
      ...mockEngine,
      listDuplicates: vi.fn(async () => []),
      queryLibrary: vi.fn(async () => ({
        items: tracks,
        total: tracks.length,
        next_cursor: null,
      })),
      updateTrackTags,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const normalizeTab = await screen.findByRole("tab", { name: /Normalizar \(1\)/i });
    fireEvent.click(normalizeTab);

    await screen.findByTestId("normalize-track-t-int-1");

    const panel = screen.getByRole("region", { name: "Itens removíveis" });
    const featCheckbox = within(panel).getByRole("checkbox", { name: /Participação \(feat\)/i });
    expect(featCheckbox).not.toBeChecked();
    fireEvent.click(featCheckbox);

    const card = screen.getByTestId("normalize-track-t-int-1");
    expect(within(card).getByText("Hotline Bling")).toBeInTheDocument();

    fireEvent.click(within(card).getByRole("button", { name: "Aplicar" }));

    await waitFor(() => {
      expect(updateTrackTags).toHaveBeenCalledWith("t-int-1", { title: "Hotline Bling" });
    });
  });
});
