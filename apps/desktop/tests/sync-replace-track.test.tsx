import { describe, expect, it, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { createTauriEngine } from "../src/engine/tauriEngine";
import { transferFavorite, useFavorites } from "../src/hooks/useFavorites";
import * as tauriBridge from "../src/lib/tauriBridge";

describe("Sincronizar (replaceTrack)", () => {
  it("passes replaceTrackId to download_start in tauriEngine", async () => {
    const invokeSpy = vi.spyOn(tauriBridge, "tauriInvoke").mockResolvedValue({
      job_id: "job-1",
      query: "Song",
      status: "done",
      replace_track_id: "track-old",
      track_id: "track-old",
    });

    const engine = createTauriEngine();
    await engine.startDownload({
      query: "Song",
      source_url: "yt-1",
      format: "m4a",
      replaceTrackId: "track-old",
    });

    expect(invokeSpy).toHaveBeenCalledWith(
      "download_start",
      expect.objectContaining({
        replaceTrackId: "track-old",
      }),
    );

    invokeSpy.mockRestore();
  });

  it("transfers favorite status when replacement yields a new track ID", () => {
    const { result } = renderHook(() => useFavorites());
    act(() => {
      if (!result.current.isFavorite("old-1")) {
        result.current.toggleFavorite("old-1");
      }
    });
    expect(result.current.isFavorite("old-1")).toBe(true);

    act(() => {
      transferFavorite("old-1", "new-1");
    });

    expect(result.current.isFavorite("old-1")).toBe(false);
    expect(result.current.isFavorite("new-1")).toBe(true);
  });
});
