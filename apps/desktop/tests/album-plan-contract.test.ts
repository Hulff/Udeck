import { describe, expect, it, vi } from "vitest";
import { createTauriEngine } from "../src/engine/tauriEngine";
import * as tauriBridge from "../src/lib/tauriBridge";

describe("Tauri album plan contract", () => {
  it("maps Rust chosen/alternatives into selected_source/found/alternatives", async () => {
    vi.spyOn(tauriBridge, "tauriInvoke").mockImplementation(async (cmd) => {
      if (cmd === "plan_album") {
        return {
          plan_id: "plan-1",
          expires_at: 123,
          release_group_id: "rg",
          release_id: "rel",
          title: "AM",
          artist: "Arctic Monkeys",
          year: 2013,
          allow_live: false,
          audio_format: "mp3",
          selected_count: 1,
          total_count: 3,
          selected_duration_ms: 1000,
          tracks: [
            {
              position: 1, track_number: 1, disc: 1, title: "A", artist: "X", duration_ms: 1000,
              in_library: false, selected: true, match_status: "found", search_error: null,
              chosen: { candidate_id: "yt1", title: "A (Official Audio)", artist: "X - Topic", duration_sec: 200, score: 91 },
              alternatives: [{ candidate_id: "yt2", title: "A live", artist: "Y", duration_sec: 210, score: 40 }],
            },
            {
              position: 2, track_number: 2, disc: 1, title: "B", artist: "X", duration_ms: 1000,
              in_library: false, selected: false, match_status: "low_confidence", search_error: null,
              chosen: null,
              alternatives: [{ candidate_id: "yt3", title: "B slowed", artist: "Z", duration_sec: 250, score: 30 }],
            },
            {
              position: 3, track_number: 3, disc: 1, title: "C", artist: "X", duration_ms: 1000,
              in_library: true, selected: false, match_status: "not_found", search_error: null,
              chosen: null, alternatives: [],
            },
          ],
        };
      }
      return [];
    });

    const plan = await createTauriEngine().planAlbum({ release_group_id: "rg" });
    const [t1, t2, t3] = plan.tracks;
    expect(t1.found).toBe(true);
    expect(t1.selected_source).toMatchObject({ source_id: "yt1", title: "A (Official Audio)", duration_ms: 200000 });
    expect(t1.alternatives[0]).toMatchObject({ source_id: "yt2", duration_ms: 210000 });
    expect(t2.found).toBe(false);
    expect(t2.selected_source).toBeNull();
    expect(t2.match_status).toBe("low_confidence");
    expect(t2.alternatives).toHaveLength(1);
    expect(t3.found).toBe(false);
  });

  it("forwards candidate_overrides to confirm_album", async () => {
    const spy = vi.spyOn(tauriBridge, "tauriInvoke").mockResolvedValue({ jobs: [] } as never);
    await createTauriEngine().confirmAlbum({
      plan_id: "plan-1",
      selected_positions: [2],
      candidate_overrides: { 2: "yt3" },
    });
    expect(spy).toHaveBeenCalledWith(
      "confirm_album",
      expect.objectContaining({ input: expect.objectContaining({ candidate_overrides: { 2: "yt3" } }) }),
    );
  });
});
