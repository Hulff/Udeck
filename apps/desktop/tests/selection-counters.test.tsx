import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Track } from "@udeck/contracts";
import { MobileArtistsView } from "../src/features/artists/MobileArtistsView";
import { MobileLibraryControls } from "../src/components/mobile/MobileLibraryControls";
import { AlbumPlanCard, type AlbumPlanState } from "../src/components/AlbumPlanCard";

function makeTrack(id: string, title: string): Track {
  return {
    id,
    path: `/music/${id}.m4a`,
    title,
    artist: "Artist A",
    album: "Album A",
    duration_sec: 180,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 4_000_000,
    has_cover: false,
    is_live: false,
    status: "present",
    created_at: 1700000000,
  };
}

describe("x de y selection counters", () => {
  it("displays x de y in MobileArtistsView and prunes deleted tracks from count", () => {
    const t1 = makeTrack("a1", "Song 1");
    const t2 = makeTrack("a2", "Song 2");
    const t3 = makeTrack("a3", "Song 3");

    const { rerender } = render(
      <MobileArtistsView
        tracks={[t1, t2, t3]}
        onPlayTracks={vi.fn()}
        onEnqueueTracks={vi.fn()}
        onOpenActions={vi.fn()}
        onEditTracks={vi.fn()}
        onRequestTrashTracks={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("mobile-artist-card"));
    fireEvent.click(screen.getByTestId("artist-selection-toggle"));
    expect(screen.getByTestId("artist-selection-count")).toHaveTextContent("0 de 3 selecionadas");

    fireEvent.click(screen.getByTestId("artist-album-checkbox-album a"));
    expect(screen.getByTestId("artist-selection-count")).toHaveTextContent("3 de 3 selecionadas");

    // Simulate t3 being deleted -> count must prune to 2 de 2
    rerender(
      <MobileArtistsView
        tracks={[t1, t2]}
        onPlayTracks={vi.fn()}
        onEnqueueTracks={vi.fn()}
        onOpenActions={vi.fn()}
        onEditTracks={vi.fn()}
        onRequestTrashTracks={vi.fn()}
      />,
    );
    expect(screen.getByTestId("artist-selection-count")).toHaveTextContent("2 de 2 selecionadas");
  });

  it("displays x de y in MobileLibraryControls", () => {
    render(
      <MobileLibraryControls
        searchDraft=""
        onSearchChange={vi.fn()}
        activeGroupCount={0}
        onOpenFilters={vi.fn()}
        sortLabel="Recentes"
        onOpenSort={vi.fn()}
        viewMode="list"
        onViewModeChange={vi.fn()}
        incompleteCount={0}
        onClickIncompleteTags={vi.fn()}
        summaryText="10 faixas"
        loading={false}
        canPlayFiltered
        collapsed={false}
        selectionMode
        selectedCount={3}
        totalSelectableCount={10}
        onEditSelected={vi.fn()}
      />,
    );

    expect(screen.getByText("3 de 10 selecionadas")).toBeTruthy();
  });

  it("displays accurate x de y over plan.tracks.length in AlbumPlanCard", () => {
    const state: AlbumPlanState = {
      mode: "album",
      editions: [],
      inferredSlots: [],
      selectedPositions: [1],
      manualPositions: {},
      plan: {
        plan_id: "p1",
        expires_at: 9999999999,
        release_group_id: "rg-1",
        release_id: "rel-1",
        title: "Album",
        artist: "Artist",
        year: 2024,
        allow_live: false,
        audio_format: "m4a",
        selected_count: 1,
        total_count: 99, // intentionally stale
        selected_duration_ms: 180000,
        tracks: [
          { position: 1, track_number: 1, disc: 1, title: "T1", artist: "Artist", duration_ms: 180000, in_library: false, found: true, selected_source: null, alternatives: [] },
          { position: 2, track_number: 2, disc: 1, title: "T2", artist: "Artist", duration_ms: 180000, in_library: false, found: true, selected_source: null, alternatives: [] },
        ],
      },
    };

    render(
      <AlbumPlanCard
        state={state}
        busy={false}
        onChangeEdition={vi.fn()}
        onUpdateSlots={vi.fn()}
        onToggleTrack={vi.fn()}
        onSelectAll={vi.fn()}
        onClearAll={vi.fn()}
        onApplyTextEdit={vi.fn(async () => undefined)}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(/1 de 2 faixas/)).toBeTruthy();
  });
});
