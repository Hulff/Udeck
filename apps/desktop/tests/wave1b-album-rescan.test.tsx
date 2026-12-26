import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DownloadJob } from "@udeck/contracts";
import { App } from "../src/App";
import { mockEngine, type PrototypePlaybackEngine } from "../src/mockEngine";

describe("wave1b: avoid full library rescan after every completed track", () => {
  it("does not call engine.refreshLibrary() when a download job finishes while on library page", async () => {
    let emitJob: ((job: DownloadJob) => void) | null = null;
    const refreshLibrarySpy = vi.fn(async () => ({ scanned: 0, added: 0 }));
    const queryLibrarySpy = vi.fn(mockEngine.queryLibrary.bind(mockEngine));

    const customEngine: PrototypePlaybackEngine = {
      ...mockEngine,
      refreshLibrary: refreshLibrarySpy,
      queryLibrary: queryLibrarySpy,
      subscribeDownloads(listener: (job: DownloadJob) => void) {
        emitJob = listener;
        return () => {
          emitJob = null;
        };
      },
    };

    render(<App engineOverride={customEngine} />);

    // Navigate to library page
    const libButtons = await screen.findAllByRole("button", { name: /biblioteca/i });
    fireEvent.click(libButtons[0]);

    await waitFor(() => {
      expect(queryLibrarySpy).toHaveBeenCalled();
    });
    const queriesBefore = queryLibrarySpy.mock.calls.length;
    refreshLibrarySpy.mockClear();

    expect(emitJob).not.toBeNull();
    act(() => {
      emitJob?.({
        job_id: "job-done-1",
        query: "Track 1",
        source_url: "https://youtube.com/watch?v=1",
        format: "m4a",
        status: "done",
        progress_pct: 100,
        output_path: "/music/track1.m4a",
        error_message: null,
        created_at: Date.now(),
      });
    });

    await waitFor(() => {
      expect(queryLibrarySpy.mock.calls.length).toBeGreaterThan(queriesBefore);
    });
    expect(refreshLibrarySpy).not.toHaveBeenCalled();
  });
});
