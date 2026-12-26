import { describe, expect, it } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import type { DownloadJob } from "@udeck/contracts";
import { App } from "../src/App";
import { mockEngine, type PrototypePlaybackEngine } from "../src/mockEngine";

describe("wave1b: preserve all active batch jobs beyond the 40-job cap", () => {
  it("keeps all 13 jobs of an active batch even when 35 newer jobs arrive and partial update omits batchId", async () => {
    let emitJob: ((job: DownloadJob) => void) | null = null;
    const customEngine: PrototypePlaybackEngine = {
      ...mockEngine,
      subscribeDownloads(listener: (job: DownloadJob) => void) {
        emitJob = listener;
        return () => {
          emitJob = null;
        };
      },
    };

    render(<App engineOverride={customEngine} />);
    await waitFor(() => {
      expect(emitJob).not.toBeNull();
    });
    const baseTs = 1760000000;

    act(() => {
      // Emit 13 tracks of active album batch
      for (let i = 1; i <= 13; i += 1) {
        emitJob?.({
          job_id: `album-13-job-${i}`,
          query: `Faixa ${i}`,
          source_url: `https://youtube.com/watch?v=a${i}`,
          format: "m4a",
          status: i <= 2 ? "downloading" : "queued",
          progress_pct: i <= 2 ? 65 : 0,
          output_path: "",
          error_message: null,
          created_at: baseTs + i,
          batchId: "batch-13",
          album_batch_id: "batch-13",
          album_title: "Álbum 13",
        });
      }
      // Partial progress update omitting batchId/album_batch_id/album_title
      emitJob?.({
        job_id: "album-13-job-1",
        query: "Faixa 1",
        source_url: "https://youtube.com/watch?v=a1",
        format: "m4a",
        status: "downloading",
        progress_pct: 80,
        output_path: "",
        error_message: null,
        created_at: baseTs + 1,
      });
      // Emit 35 newer unrelated completed jobs (total 48 > 40)
      for (let i = 1; i <= 35; i += 1) {
        emitJob?.({
          job_id: `other-job-${i}`,
          query: `Outra ${i}`,
          source_url: `https://youtube.com/watch?v=o${i}`,
          format: "m4a",
          status: "done",
          progress_pct: 100,
          output_path: `/music/other-${i}.m4a`,
          error_message: null,
          created_at: baseTs + 1000 + i,
        });
      }
    });

    const toast = await screen.findByTestId("batch-progress-toast");
    // 2 em andamento + 11 pendentes = 13 total (never truncated to 5!)
    expect(toast).toHaveTextContent(/2 em andamento/i);
    expect(toast).toHaveTextContent(/11 pendentes/i);
    // (80 + 65) / 13 = 11% (not stuck at 0%!)
    expect(toast).toHaveTextContent(/11%/);
  });
});
