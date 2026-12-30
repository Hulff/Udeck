import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Track } from "@udeck/contracts";
import { TrackCoverSheet } from "../src/features/covers/TrackCoverSheet";
import { TrackTagEditorDrawer } from "../src/components/TrackTagEditorDrawer";
import * as tauriBridge from "../src/lib/tauriBridge";

const SAMPLE_TRACK: Track = {
  id: "tr-cover-1",
  path: "/music/01. Song Title (Official Audio).m4a",
  title: "01. Song Title (Official Audio)",
  artist: "Artist X",
  album: "Album Y",
  albumArtist: "Artist X",
  year: 2022,
  trackNumber: 1,
  genre: "Pop",
  labels: [],
  duration_sec: 190,
  bitrate_kbps: 256,
  codec: "m4a",
  file_size_bytes: 4_000_000,
  has_cover: false,
  coverRef: null,
  fingerprint: null,
  is_live: false,
  status: "present",
  created_at: 1700000000,
};

describe("TrackCoverSheet (Alterar capa)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("shows Buscar online & Escolher do aparelho, runs progressive non-blocking search, previews, and saves singleTrackOnly", async () => {
    const invokeSpy = vi.spyOn(tauriBridge, "tauriInvoke").mockImplementation(async (cmd, args) => {
      if (cmd === "search_cover_candidates") {
        const sources = (args as { sources?: string[] })?.sources ?? [];
        if (sources.includes("coverartarchive")) {
          return [
            {
              id: "cand-caa-1",
              source: "coverartarchive",
              preview_url: "https://coverartarchive.org/release/r1/front-500.jpg",
              full_url: "https://coverartarchive.org/release/r1/front-500.jpg",
              width: 500,
              height: 500,
              album_title: "Album Y (CAA)",
              artist_name: "Artist X",
              score: 98,
              year: 2022,
              release_type: "Album",
              is_compilation: false,
            },
          ];
        }
        return [
          {
            id: "cand-itunes-1",
            source: "itunes",
            preview_url: "https://example.com/itunes-600.jpg",
            full_url: "https://example.com/itunes-600.jpg",
            width: 600,
            height: 600,
            album_title: "Album Y",
            artist_name: "Artist X",
            score: 95,
            year: 2022,
            release_type: "Album",
            is_compilation: false,
          },
        ];
      }
      if (cmd === "apply_album_cover") {
        return { album_hash: "abc", updated_tracks: 1 };
      }
      return undefined;
    });

    const onClose = vi.fn();
    const coversUpdatedSpy = vi.fn();
    window.addEventListener("udeck:covers-updated", coversUpdatedSpy);

    render(<TrackCoverSheet track={SAMPLE_TRACK} onClose={onClose} />);

    expect(screen.getByTestId("cover-sheet-search-online-btn")).toBeTruthy();
    expect(screen.getByTestId("cover-sheet-pick-local-btn")).toBeTruthy();

    fireEvent.click(screen.getByTestId("cover-sheet-search-online-btn"));

    // Track input pre-filled with cleaned title (noise stripped)
    const musicInput = await screen.findByLabelText("Música");
    expect((musicInput as HTMLInputElement).value).toBe("Song Title");

    const cards = await screen.findAllByTestId("cover-candidate-card");
    expect(cards.length).toBeGreaterThanOrEqual(2);

    fireEvent.click(cards[0]);
    fireEvent.click(screen.getByRole("button", { name: "Usar capa" }));

    expect(await screen.findByTestId("cover-sheet-preview")).toBeTruthy();
    expect(invokeSpy).not.toHaveBeenCalledWith("apply_album_cover", expect.anything());

    fireEvent.load(screen.getByTestId("cover-sheet-preview-img"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("cover-sheet-save-btn"));
    });

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith(
        "apply_album_cover",
        expect.objectContaining({
          trackIds: ["tr-cover-1"],
          embedInFiles: true,
          singleTrackOnly: true,
        }),
      );
      expect(coversUpdatedSpy).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });

    window.removeEventListener("udeck:covers-updated", coversUpdatedSpy);
  });

  it("removes manual Capa section from TrackTagEditorDrawer and includes Identificação + Disco", () => {
    render(
      <TrackTagEditorDrawer
        tracks={[SAMPLE_TRACK]}
        suggestMetadata={async () => []}
        onClose={vi.fn()}
        onSaveSingle={vi.fn(async () => null)}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("tag-editor-replace-cover-btn")).toBeNull();
    expect(screen.queryByTestId("tag-editor-cover-file-input")).toBeNull();
    expect(screen.getByText("Identificação")).toBeTruthy();
    expect(screen.getByLabelText("Disco")).toBeTruthy();
  });
});
