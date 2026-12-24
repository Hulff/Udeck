import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { MusicBrainzMetadataSuggestion, Track } from "@udeck/contracts";
import { TrackTagEditorDrawer } from "../src/components/TrackTagEditorDrawer";

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "t-mb-fresh-1",
    path: "Music/song.m4a",
    title: "Song A",
    artist: "Artist A",
    album: "Wrong Album",
    album_artist: "",
    track_number: null,
    disc_number: null,
    year: null,
    genre: "",
    labels: [],
    duration_sec: 200,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 4_000_000,
    has_cover: false,
    coverRef: null,
    fingerprint: null,
    is_live: false,
    status: "present",
    created_at: 1760000000,
    ...overrides,
  };
}

describe("MusicBrainz search freshness", () => {
  it("reads live form values including cleared album, discards previous error, and forces refresh", async () => {
    const suggestMock = vi
      .fn<
        (
          trackId: string,
          overrides?: { title?: string; artist?: string; album?: string; forceRefresh?: boolean },
        ) => Promise<MusicBrainzMetadataSuggestion>
      >()
      .mockResolvedValueOnce({
        matched: false,
        failure: { reason: "no_track_match" },
        attempted: { album_searched: "Wrong Album", similar_tracks_found: 0 },
      })
      .mockResolvedValueOnce({
        matched: true,
        confidence: "high",
        attempted: { album_searched: null, album_used: "Right Album", title_similarity: 98 },
        before: { title: "Song A", artist: "Artist A", album: "", year: null, trackNumber: null, discNumber: null, albumArtist: "", hasCover: false },
        after: { title: "Song A", artist: "Artist A", album: "Right Album", year: 2023, trackNumber: 1, discNumber: 1, albumArtist: "Artist A" },
        patch: { title: "Song A", artist: "Artist A", album: "Right Album", year: 2023, trackNumber: 1, discNumber: 1, albumArtist: "Artist A" },
      });

    render(
      <TrackTagEditorDrawer
        tracks={[makeTrack()]}
        suggestMetadata={async () => []}
        suggestMusicBrainzMetadata={suggestMock}
        onClose={vi.fn()}
        onSaveSingle={vi.fn(async () => null)}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /buscar dados no musicbrainz|search musicbrainz/i }));
    expect(await screen.findByTestId("musicbrainz-no-proposal")).toBeTruthy();
    expect(suggestMock).toHaveBeenNthCalledWith(1, "t-mb-fresh-1", {
      title: "Song A",
      artist: "Artist A",
      album: "Wrong Album",
      forceRefresh: false,
    });

    // Clear the album field in the main form and search again
    const albumInput = screen.getByLabelText("Álbum");
    fireEvent.change(albumInput, { target: { value: "" } });

    fireEvent.click(screen.getByRole("button", { name: /buscar de novo|search again/i }));
    expect(await screen.findByTestId("musicbrainz-proposal-headline")).toBeTruthy();
    expect(screen.queryByTestId("musicbrainz-no-proposal")).toBeNull();
    expect(suggestMock).toHaveBeenNthCalledWith(2, "t-mb-fresh-1", {
      title: "Song A",
      artist: "Artist A",
      album: "",
      forceRefresh: true,
    });
  });

  it("ignores late responses when switching track or superseding an in-flight search", async () => {
    let resolveFirst!: (val: MusicBrainzMetadataSuggestion) => void;
    const firstPromise = new Promise<MusicBrainzMetadataSuggestion>((res) => {
      resolveFirst = res;
    });

    const suggestMock = vi.fn().mockReturnValueOnce(firstPromise);

    const { rerender } = render(
      <TrackTagEditorDrawer
        tracks={[makeTrack({ id: "t-old" })]}
        suggestMetadata={async () => []}
        suggestMusicBrainzMetadata={suggestMock}
        onClose={vi.fn()}
        onSaveSingle={vi.fn(async () => null)}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /buscar dados no musicbrainz|search musicbrainz/i }));

    // Switch to another track while first request is still pending
    rerender(
      <TrackTagEditorDrawer
        tracks={[makeTrack({ id: "t-new", title: "New Track" })]}
        suggestMetadata={async () => []}
        suggestMusicBrainzMetadata={suggestMock}
        onClose={vi.fn()}
        onSaveSingle={vi.fn(async () => null)}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    await act(async () => {
      resolveFirst({
        matched: false,
        failure: { reason: "no_track_match" },
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId("musicbrainz-no-proposal")).toBeNull();
    });
  });
});
