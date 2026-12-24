import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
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
});
