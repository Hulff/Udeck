import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { MusicBrainzMetadataSuggestion, Track } from "@udeck/contracts";
import { TrackTagEditorDrawer } from "../src/components/TrackTagEditorDrawer";

function makeTrack(): Track {
  return {
    id: "t-mb-rel-1",
    path: "Music/blow_your_mind.m4a",
    title: "Blow Your Mind (Mwah)",
    artist: "Dua Lipa",
    album: "",
    album_artist: "",
    track_number: null,
    disc_number: null,
    year: null,
    genre: "",
    labels: [],
    duration_sec: 178,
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

describe("MusicBrainz release options in TrackTagEditorDrawer", () => {
  it("lists all release options, lets user switch before saving, and hides missing title similarity", async () => {
    const onSaveSingle = vi.fn(async () => null);
    const suggestion: MusicBrainzMetadataSuggestion = {
      matched: true,
      confidence: "high",
      selectedReleaseId: null,
      attempted: {
        album_searched: null,
        album_used: null,
      },
      releaseOptions: [
        {
          releaseId: "rel-comp",
          releaseGroupId: "rg-comp",
          title: "Hit's Winter!",
          albumArtist: "Various Artists",
          year: 2017,
          primaryType: "Album",
          secondaryTypes: ["Compilation"],
          isCompilation: true,
          isOwnArtist: false,
          trackNumber: 12,
          discNumber: 1,
          coverUrl: "https://coverartarchive.org/release-group/rg-comp/front-250",
        },
        {
          releaseId: "rel-album",
          releaseGroupId: "rg-album",
          title: "Dua Lipa",
          albumArtist: "Dua Lipa",
          year: 2017,
          primaryType: "Album",
          secondaryTypes: [],
          isCompilation: false,
          isOwnArtist: true,
          trackNumber: 10,
          discNumber: 1,
          coverUrl: "https://coverartarchive.org/release-group/rg-album/front-250",
        },
      ],
      before: {
        title: "Blow Your Mind (Mwah)",
        artist: "Dua Lipa",
        albumArtist: "",
        album: "",
        year: null,
        trackNumber: null,
        discNumber: null,
        hasCover: false,
      },
      after: {
        title: "Blow Your Mind (Mwah)",
        artist: "Dua Lipa",
        albumArtist: "Dua Lipa",
        album: "",
        year: null,
        trackNumber: null,
        discNumber: null,
      },
      patch: {
        title: "Blow Your Mind (Mwah)",
        artist: "Dua Lipa",
        albumArtist: "Dua Lipa",
        album: "",
        year: null,
        trackNumber: null,
        discNumber: null,
      },
    };

    render(
      <TrackTagEditorDrawer
        tracks={[makeTrack()]}
        suggestMetadata={async () => []}
        suggestMusicBrainzMetadata={vi.fn(async () => suggestion)}
        onClose={vi.fn()}
        onSaveSingle={onSaveSingle}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /buscar dados no musicbrainz|search musicbrainz/i }));
    const releaseList = await screen.findByTestId("musicbrainz-release-options");
    expect(releaseList).toBeTruthy();

    // Missing title_similarity should NOT render "—%"
    const headline = screen.getByTestId("musicbrainz-proposal-headline");
    expect(headline.textContent).not.toContain("—%");

    // Nothing saved yet when clicking a release option
    fireEvent.click(screen.getByTestId("mb-release-option-rel-album"));
    expect(onSaveSingle).not.toHaveBeenCalled();

    // Before/after diff now reflects "Dua Lipa" album and track 10
    expect(screen.getAllByText("Dua Lipa").length).toBeGreaterThan(0);
    expect(screen.getByText("10")).toBeTruthy();

    // Save only when clicking Apply
    const applyBtn = screen.getByRole("button", { name: /aplicar|apply/i });
    await act(async () => {
      fireEvent.click(applyBtn);
    });
    expect(onSaveSingle).toHaveBeenCalledTimes(1);
    expect(onSaveSingle).toHaveBeenCalledWith(
      "t-mb-rel-1",
      expect.objectContaining({
        album: "Dua Lipa",
        trackNumber: 10,
      }),
    );
  });
});
