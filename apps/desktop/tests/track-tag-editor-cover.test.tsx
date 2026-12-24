import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { TrackTagEditorDrawer } from "../src/components/TrackTagEditorDrawer";
import * as DeferredCoverModule from "../src/components/DeferredCover";
import * as tauriBridge from "../src/lib/tauriBridge";

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "t-cover-1",
    path: "Music/track.m4a",
    title: "Track One",
    artist: "Artist One",
    album: "Album One",
    album_artist: "Artist One",
    albumArtist: "Artist One",
    track_number: 1,
    trackNumber: 1,
    year: 2022,
    genre: "Rock",
    labels: [],
    duration_sec: 210,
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

describe("TrackTagEditorDrawer cover replacement", () => {
  it("opens CoverSearchPanel, shows preview before saving, embeds cover on save, and clears cover cache", async () => {
    const invokeSpy = vi.spyOn(tauriBridge, "tauriInvoke").mockImplementation(async (cmd) => {
      if (cmd === "search_cover_candidates") {
        return [
          {
            id: "cand-1",
            source: "itunes",
            preview_url: "udeck://cover/candidate/cand-1",
            full_url: "https://example.com/600.jpg",
            width: 600,
            height: 600,
            album_title: "Album One",
            artist_name: "Artist One",
            score: 98,
          },
        ];
      }
      if (cmd === "apply_album_cover") {
        return { album_hash: "abc", updated_tracks: 1 };
      }
      return null;
    });
    const clearCacheSpy = vi.spyOn(DeferredCoverModule, "clearDecodedCoverCache");
    const onSaveSingle = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <TrackTagEditorDrawer
        tracks={[makeTrack()]}
        onClose={onClose}
        onSaveSingle={onSaveSingle}
        onRequestBulkConfirm={vi.fn()}
        suggestMetadata={vi.fn().mockResolvedValue([])}
      />,
    );

    // Click "Substituir capa"
    fireEvent.click(screen.getByTestId("tag-editor-replace-cover-btn"));

    // Wait for candidate card and select it
    const card = await screen.findByTestId("cover-candidate-card");
    fireEvent.click(card);
    fireEvent.click(screen.getByText("Usar capa"));

    // Preview must appear and apply_album_cover must NOT have been called yet
    const preview = screen.getByTestId("tag-editor-cover-preview") as HTMLImageElement;
    expect(preview.src).toContain("udeck://cover/candidate/cand-1");
    expect(invokeSpy).not.toHaveBeenCalledWith("apply_album_cover", expect.anything());

    // Click Salvar -> embeds cover & clears cache
    fireEvent.click(screen.getByText("Salvar"));

    await waitFor(() => {
      expect(onSaveSingle).toHaveBeenCalled();
      expect(invokeSpy).toHaveBeenCalledWith(
        "apply_album_cover",
        expect.objectContaining({
          trackIds: ["t-cover-1"],
          sourceUrl: "https://example.com/600.jpg",
          embedInFiles: true,
        }),
      );
      expect(clearCacheSpy).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });

    invokeSpy.mockRestore();
    clearCacheSpy.mockRestore();
  });
});
