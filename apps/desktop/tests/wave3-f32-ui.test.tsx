import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MusicBrainzMetadataSuggestion, Track } from "@udeck/contracts";
import { TrackTagEditorDrawer } from "../src/components/TrackTagEditorDrawer";
import { TrackClassificationSheet } from "../src/components/mobile/TrackClassificationSheet";
import { groupTracksByAlbum } from "../src/lib/libraryViews";

function makeTrack(overrides: Partial<Track> & { id: string; title: string }): Track {
  return {
    path: `Music/${overrides.id}.m4a`,
    artist: "Artist A",
    album: "Album A",
    album_artist: "Artist A",
    albumArtist: "Artist A",
    track_number: 1,
    trackNumber: 1,
    disc_number: 1,
    year: 2024,
    genre: "Rock",
    labels: [],
    duration_sec: 180,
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

describe("F-32 UI fixes", () => {
  it("syncs MusicBrainz tuner with form values when not custom and resets state on track switch", async () => {
    const suggestMock = vi.fn<
      (
        trackId: string,
        overrides?: { title?: string; artist?: string; album?: string; forceRefresh?: boolean },
      ) => Promise<MusicBrainzMetadataSuggestion>
    >();

    const track1 = makeTrack({ id: "t1", title: "Track One", artist: "Artist One", album: "Album One" });
    const track2 = makeTrack({ id: "t2", title: "Track Two", artist: "Artist Two", album: "Album Two" });

    const { rerender } = render(
      <TrackTagEditorDrawer
        tracks={[track1]}
        suggestMetadata={async () => []}
        suggestMusicBrainzMetadata={suggestMock}
        onClose={vi.fn()}
        onSaveSingle={vi.fn(async () => null)}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    // Edit album in main form and open tuner: should reflect live form value
    fireEvent.change(screen.getByLabelText("Álbum"), { target: { value: "Edited Album" } });
    fireEvent.click(screen.getByRole("button", { name: /ajustar busca|tune search/i }));
    const tunerAlbum = screen.getByRole("textbox", { name: /álbum na busca musicbrainz|album for musicbrainz search/i });
    expect(tunerAlbum).toHaveValue("Edited Album");

    // Customize tuner value
    const tunerTitle = screen.getByRole("textbox", { name: /título na busca musicbrainz|title for musicbrainz search/i });
    fireEvent.change(tunerTitle, { target: { value: "Custom Query" } });
    expect(tunerTitle).toHaveValue("Custom Query");

    // Switch track without unmounting drawer: form fields and tuner must reset
    rerender(
      <TrackTagEditorDrawer
        tracks={[track2]}
        suggestMetadata={async () => []}
        suggestMusicBrainzMetadata={suggestMock}
        onClose={vi.fn()}
        onSaveSingle={vi.fn(async () => null)}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("Título")).toHaveValue("Track Two");
    expect(screen.getByLabelText("Artista")).toHaveValue("Artist Two");
    expect(screen.getByLabelText("Álbum")).toHaveValue("Album Two");

    // Reopen tuner: custom flag was reset so it shows Track Two
    fireEvent.click(screen.getByRole("button", { name: /ajustar busca|tune search/i }));
    expect(
      screen.getByRole("textbox", { name: /título na busca musicbrainz|title for musicbrainz search/i }),
    ).toHaveValue("Track Two");
  });

  it("commits pending labelInput on submit in TrackClassificationSheet even without clicking +", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    const track = makeTrack({ id: "cls-1", title: "Song", labels: ["existing"] });

    render(
      <TrackClassificationSheet
        track={track}
        onClose={onClose}
        onSave={onSave}
      />,
    );

    fireEvent.change(screen.getByLabelText("Nova etiqueta"), { target: { value: "  ambient  " } });
    fireEvent.click(screen.getByRole("button", { name: /salvar classificação/i }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith("cls-1", {
        genre: "Rock",
        labels: ["existing", "ambient"],
      });
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("preserves legitimate single-track albums in groupTracksByAlbum when album is explicit and distinct", () => {
    const singleAlbum = makeTrack({
      id: "s-1",
      title: "Midnight",
      artist: "Solo Artist",
      album: "Midnight EP",
      albumArtist: "Solo Artist",
      year: 2023,
      trackNumber: 1,
    });
    const fakeSameName = makeTrack({
      id: "f-1",
      title: "Random",
      artist: "Channel Name",
      album: "Channel Name",
      albumArtist: "",
      year: null,
      trackNumber: undefined,
      track_number: undefined,
    });

    const groups = groupTracksByAlbum([singleAlbum, fakeSameName]);
    expect(groups.map((g) => g.title)).toEqual(["Midnight EP", "Sem álbum"]);
    expect(groups[0].tracks.map((t) => t.id)).toEqual(["s-1"]);
    expect(groups[1].tracks.map((t) => t.id)).toEqual(["f-1"]);
  });
});
