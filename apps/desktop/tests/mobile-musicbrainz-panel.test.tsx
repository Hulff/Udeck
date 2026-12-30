import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import fs from "node:fs";
import path from "node:path";
import type { MusicBrainzMetadataSuggestion, Track } from "@udeck/contracts";
import { TrackTagEditorDrawer } from "../src/components/TrackTagEditorDrawer";

beforeEach(() => {
  Object.defineProperty(navigator, "language", { value: "pt-BR", configurable: true });
  Object.defineProperty(navigator, "languages", { value: ["pt-BR", "pt"], configurable: true });
});

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "t-mb-panel-1",
    path: "Music/song.m4a",
    title: "Song A",
    artist: "Artist A",
    album: "Old Album",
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

describe("Mobile #20 MusicBrainz panel redesign", () => {
  it("renders single primary 'Buscar dados' button and secondary 'Ajustar busca' toggle expanding labeled fields", () => {
    render(
      <TrackTagEditorDrawer
        tracks={[makeTrack()]}
        suggestMetadata={async () => []}
        suggestMusicBrainzMetadata={vi.fn()}
        onClose={vi.fn()}
        onSaveSingle={vi.fn(async () => null)}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    const primaryBtn = screen.getByRole("button", { name: /^Buscar dados$/i });
    expect(primaryBtn).toBeInTheDocument();
    expect(primaryBtn.className).toMatch(/bg-accent/);

    const adjustBtn = screen.getByRole("button", { name: /^Ajustar busca$/i });
    expect(adjustBtn).toBeInTheDocument();
    expect(adjustBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("musicbrainz-search-tuner")).toBeNull();

    fireEvent.click(adjustBtn);
    expect(adjustBtn).toHaveAttribute("aria-expanded", "true");
    const tuner = screen.getByTestId("musicbrainz-search-tuner");
    expect(tuner).toBeInTheDocument();

    // Labeled search fields inside tuner
    expect(screen.getByLabelText(/^Título na busca/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Artista na busca/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Álbum na busca/i)).toBeInTheDocument();
    expect(tuner.querySelectorAll("label").length).toBeGreaterThanOrEqual(3);
  });

  it("shows searching state inside card with attempt indicator 'Tentativa X de 4' and 'Cancelar' button that aborts", async () => {
    let resolveSearch!: (value: MusicBrainzMetadataSuggestion) => void;
    const suggestMock = vi.fn(
      () =>
        new Promise<MusicBrainzMetadataSuggestion>((resolve) => {
          resolveSearch = resolve;
        }),
    );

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

    fireEvent.click(screen.getByRole("button", { name: /^Buscar dados$/i }));

    const searchingCard = await screen.findByTestId("musicbrainz-searching");
    expect(searchingCard).toHaveTextContent(/Tentativa 1 de 4/i);

    const cancelBtn = within(searchingCard).getByRole("button", { name: /^Cancelar$/i });
    fireEvent.click(cancelBtn);

    await waitFor(() => {
      expect(screen.queryByTestId("musicbrainz-searching")).toBeNull();
    });

    // Late resolution after cancel must not show results or error
    resolveSearch({
      matched: false,
      failure: { reason: "catalog_unavailable", catalog_status: 503 },
    });
    await Promise.resolve();
    expect(screen.queryByTestId("musicbrainz-no-proposal")).toBeNull();
    expect(screen.queryByTestId("musicbrainz-proposal-headline")).toBeNull();
  });

  it("shows compact 1-line error + 'Tentar novamente' and omits 'O que foi tentado' and 'Editar à mão'", async () => {
    const suggestMock = vi
      .fn()
      .mockResolvedValueOnce({
        matched: false,
        failure: { reason: "catalog_unavailable", catalog_status: 503 },
        attempted: { album_searched: "Old Album", similar_tracks_found: 0 },
      })
      .mockResolvedValueOnce({
        matched: true,
        confidence: "high",
        attempted: { album_used: "New Album", title_similarity: 99 },
        before: { title: "Song A", artist: "Artist A", album: "Old Album", hasCover: false },
        after: { title: "Song A", artist: "Artist A", album: "New Album", hasCover: false },
        patch: { title: "Song A", artist: "Artist A", album: "New Album" },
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

    fireEvent.click(screen.getByRole("button", { name: /^Buscar dados$/i }));

    const errBox = await screen.findByTestId("musicbrainz-no-proposal");
    expect(errBox).toBeInTheDocument();
    expect(screen.queryByText(/O que foi tentado/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /Editar à mão/i })).toBeNull();

    const retryBtn = screen.getByRole("button", { name: /^Tentar novamente$/i });
    fireEvent.click(retryBtn);

    expect(await screen.findByTestId("musicbrainz-proposal-headline")).toBeInTheDocument();
  });

  it("shows 'antes → depois' preview in results list before applying", async () => {
    const suggestMock = vi.fn().mockResolvedValueOnce({
      matched: true,
      confidence: "high",
      attempted: { album_used: "New Album", title_similarity: 99 },
      before: { title: "Song A", artist: "Artist A", album: "Old Album", year: 2001, hasCover: false },
      after: { title: "Song A", artist: "Artist A", album: "New Album", year: 2022, hasCover: false },
      patch: { album: "New Album", year: 2022 },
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

    fireEvent.click(screen.getByRole("button", { name: /^Buscar dados$/i }));
    await screen.findByTestId("musicbrainz-proposal-headline");

    const oldAlbum = screen.getByText("Old Album");
    const newAlbum = screen.getByText("New Album");
    expect(oldAlbum).toHaveClass("line-through");
    expect(newAlbum).toHaveClass("text-accent");
  });

  it("includes 200-250ms height/fade transition classes and respects prefers-reduced-motion", () => {
    render(
      <TrackTagEditorDrawer
        tracks={[makeTrack()]}
        suggestMetadata={async () => []}
        suggestMusicBrainzMetadata={vi.fn()}
        onClose={vi.fn()}
        onSaveSingle={vi.fn(async () => null)}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    const panel = document.querySelector('[aria-label="Sugestão do MusicBrainz"]');
    expect(panel).not.toBeNull();
    expect(panel?.querySelector(".mb-panel-transition") ?? panel).toHaveClass("mb-panel-transition");

    const cssPath = path.resolve(__dirname, "../src/styles.css");
    const css = fs.readFileSync(cssPath, "utf8");
    expect(css).toMatch(/\.mb-panel-transition/);
    expect(css).toMatch(/2[0-5]0ms/);
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce/);
  });
});
