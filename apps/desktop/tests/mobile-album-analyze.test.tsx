import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { MobileAlbumsView } from "../src/components/mobile/MobileAlbumsView";
import * as tauriBridge from "../src/lib/tauriBridge";

function makeTrack(id: string, title: string, pos: number): Track {
  return {
    id,
    path: `/music/${id}.m4a`,
    title,
    artist: "Arctic Monkeys",
    album: "AM",
    album_artist: "Arctic Monkeys",
    track_number: pos,
    disc_number: 1,
    year: 2013,
    genre: "Rock",
    labels: [],
    duration_sec: 272,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 5000000,
    has_cover: true,
    is_live: false,
    status: "present",
    created_at: 0,
  };
}

describe("Phase 4: MobileAlbumsView Analisar álbum", () => {
  it("runs read-only analyze_library_album, shows Você tem X de Y + Possível duplicata, and hands off Baixar faltantes", async () => {
    vi.spyOn(tauriBridge, "isTauriRuntime").mockReturnValue(true);
    const invokeSpy = vi.spyOn(tauriBridge, "tauriInvoke").mockImplementation(async (cmd) => {
      if (cmd === "albums_search") {
        return [
          {
            release_group_id: "rg-am",
            title: "AM",
            artist: "Arctic Monkeys",
            primary_type: "Album",
            secondary_types: [],
            first_release_date: "2013-09-09",
            score: 100,
          },
        ];
      }
      if (cmd === "analyze_library_album") {
        return {
          release_group_id: "rg-am",
          release_id: "rel-am",
          title: "AM",
          artist: "Arctic Monkeys",
          have_count: 1,
          total_count: 3,
          missing_count: 1,
          possible_duplicate_count: 1,
          editions: [{ release_id: "rel-am", title: "AM", date: "2013-09-09", country: "GB" }],
          tracks: [
            { position: 1, title: "Do I Wanna Know?", artist: "Arctic Monkeys", status: "in_library", matched_track_id: "t1", matched_title: "Do I Wanna Know?" },
            { position: 2, title: "R U Mine?", artist: "Arctic Monkeys", status: "possible_duplicate", matched_track_id: "t2", matched_title: "R U Mine? (Live)" },
            { position: 3, title: "One for the Road", artist: "Arctic Monkeys", status: "missing" },
          ],
        };
      }
      return [];
    });

    const onDownloadMissingTracks = vi.fn();
    render(
      <MobileAlbumsView
        tracks={[
          makeTrack("t1", "Do I Wanna Know?", 1),
          makeTrack("t2", "Arabella", 4),
        ]}
        onOpenActions={vi.fn()}
        onDownloadMissingTracks={onDownloadMissingTracks}
      />,
    );

    fireEvent.click(screen.getByText("AM"));
    const analyzeBtn = await screen.findByRole("button", { name: /Analisar álbum/i });
    expect(screen.queryByRole("button", { name: /^MusicBrainz$/i })).toBeNull();
    fireEvent.click(analyzeBtn);

    const candBtn = await screen.findByText(/Arctic Monkeys · 2013 · Album · 100%/);
    fireEvent.click(candBtn.closest("button")!);

    await waitFor(() => {
      expect(screen.getByTestId("album-analyze-summary").textContent).toContain("Você tem 1 de 3");
    });
    expect(screen.getByText("Possível duplicata")).toBeTruthy();
    expect(screen.getByText("Parecida com: R U Mine? (Live)")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Baixar faltantes \(1\)/i }));
    expect(onDownloadMissingTracks).toHaveBeenCalledWith(
      expect.objectContaining({ release_group_id: "rg-am", title: "AM" }),
      "rel-am",
      [3],
    );
    expect(invokeSpy).not.toHaveBeenCalledWith("track_update_tags", expect.anything());
    expect(invokeSpy).not.toHaveBeenCalledWith("apply_album_cover", expect.anything());
  });
});
