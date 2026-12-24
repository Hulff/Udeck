import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { AlbumPlanCard, type AlbumPlanState } from "../src/components/AlbumPlanCard";
import { createTauriEngine } from "../src/engine/tauriEngine";
import * as tauriBridge from "../src/lib/tauriBridge";

describe("Album mode (tauriEngine + UI flow)", () => {
  it("maps albums_search and album_tracks into full contract shapes", async () => {
    const invokeSpy = vi.spyOn(tauriBridge, "tauriInvoke").mockImplementation(async (cmd) => {
      if (cmd === "albums_search") {
        return [
          {
            release_group_id: "rg-1",
            title: "Powerslave",
            artist: "Iron Maiden",
            primary_type: "Album",
            first_release_date: "1984-09-03",
            score: 99,
          },
        ];
      }
      if (cmd === "album_tracks") {
        return [
          {
            position: 1,
            title: "Aces High",
            artist: "Iron Maiden",
            duration_sec: 271,
            recording_id: "rec-1",
          },
        ];
      }
      return [];
    });

    const engine = createTauriEngine();
    const searchRes = await engine.searchAlbums("Powerslave", "Iron Maiden");
    expect(searchRes.query).toEqual({ album: "Powerslave", artist: "Iron Maiden" });
    expect(searchRes.candidates[0]).toMatchObject({
      id: "rg-1",
      title: "Powerslave",
      artist: "Iron Maiden",
      year: 1984,
      secondary_types: [],
    });

    const tracksRes = await engine.getAlbumTracks("rg-1");
    expect(tracksRes.editions).toEqual([]);
    expect(tracksRes.tracks[0]).toMatchObject({
      position: 1,
      track_number: 1,
      title: "Aces High",
      duration_ms: 271000,
    });

    invokeSpy.mockRestore();
  });

  it("completes MusicBrainz album search -> select match -> review tracks -> confirm in demo mode", async () => {
    render(<App initialEngineMode="demo" />);

    const albumChip = await screen.findByRole("button", { name: "Álbum" });
    fireEvent.click(albumChip);

    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Fear of the Dark" } });
    fireEvent.submit(input.closest("form")!);

    // Match list or direct review opens
    const reviewButtons = await screen.findAllByRole("button", { name: "Revisar faixas" });
    expect(reviewButtons.length).toBeGreaterThan(0);
    fireEvent.click(reviewButtons[0]);

    // Album plan modal opens for track review
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
  });

  it("keeps valid tracks when some searches fail and retries only failed positions", () => {
    const onRetryFailedTracks = vi.fn();
    const state: AlbumPlanState = {
      mode: "album",
      editions: [],
      inferredSlots: [],
      selectedPositions: [1],
      manualPositions: {},
      plan: {
        plan_id: "plan-partial-1",
        expires_at: 9999999999,
        release_group_id: "rg-1",
        release_id: "rel-1",
        title: "Album Partial",
        artist: "Artist",
        year: 2024,
        allow_live: false,
        audio_format: "m4a",
        selected_count: 1,
        total_count: 2,
        failed_count: 1,
        selected_duration_ms: 180000,
        tracks: [
          {
            position: 1,
            track_number: 1,
            disc: 1,
            title: "Valid Track",
            artist: "Artist",
            duration_ms: 180000,
            in_library: false,
            selected: true,
            match_status: "found",
            found: true,
            selected_source: { source_id: "yt-1", title: "Valid Track", artist: "Artist", score: 95 },
            alternatives: [],
          },
          {
            position: 2,
            track_number: 2,
            disc: 1,
            title: "Failed Track",
            artist: "Artist",
            duration_ms: 200000,
            in_library: false,
            selected: false,
            match_status: "error",
            search_error: "CanceledException",
            found: false,
            selected_source: null,
            alternatives: [],
          },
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
        onRetryFailedTracks={onRetryFailedTracks}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getAllByText("Valid Track").length).toBeGreaterThan(0);
    expect(screen.getByText("Falha na busca")).toBeTruthy();

    const retryBtn = screen.getByTestId("album-plan-retry-failed");
    expect(retryBtn).toHaveTextContent("Tentar novamente (1)");
    fireEvent.click(retryBtn);
    expect(onRetryFailedTracks).toHaveBeenCalledWith([2]);
  });
});
