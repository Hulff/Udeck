import { describe, expect, it } from "vitest";
import { deriveDownloadBatch, type DownloadJob } from "../src/index.js";

function makeBatchJob(index: number, overrides: Partial<DownloadJob> = {}): DownloadJob {
  return {
    job_id: `job-${index}`,
    query: `Faixa ${index}`,
    source_url: `https://youtube.com/watch?v=${index}`,
    format: "m4a",
    status: "queued",
    progress_pct: 0,
    output_path: "",
    error_message: null,
    created_at: 1760000000 + index,
    batchId: "batch-13",
    album_batch_id: "batch-13",
    album_title: "Álbum 13 Faixas",
    ...overrides,
  };
}

describe("deriveDownloadBatch partial progress (wave1b)", () => {
  it("computes partial progressPct for a 13-track batch while tracks are actively downloading", () => {
    const jobs: DownloadJob[] = Array.from({ length: 13 }, (_, i) => {
      if (i === 0) return makeBatchJob(i + 1, { status: "downloading", progress_pct: 65 });
      if (i === 1) return makeBatchJob(i + 1, { status: "downloading", progress_pct: 39 });
      if (i === 2) return makeBatchJob(i + 1, { status: "converting", progress_pct: 90 });
      return makeBatchJob(i + 1, { status: "queued", progress_pct: 0 });
    });

    const batch = deriveDownloadBatch("batch-13", jobs);
    expect(batch.total).toBe(13);
    expect(batch.completed).toBe(0);
    expect(batch.active).toBe(13);
    // (65 + 39 + 90) / 13 = 14.92 -> 15%
    expect(batch.progressPct).toBe(15);
  });

  it("does not count skipped tracks as completed in progressPct (parity with download_batches fixture)", () => {
    const jobs: DownloadJob[] = Array.from({ length: 4 }, (_, i) => {
      if (i === 0) return makeBatchJob(i + 1, { status: "done", progress_pct: 100 });
      if (i === 1) return makeBatchJob(i + 1, { status: "skipped", progress_pct: 0 });
      return makeBatchJob(i + 1, { status: "queued", progress_pct: 0 });
    });

    const batch = deriveDownloadBatch("batch-13", jobs);
    expect(batch.progressPct).toBe(25);
  });

  it("prefers live numeric job.progress over initial progress_pct during active downloads", () => {
    const jobs: DownloadJob[] = [
      makeBatchJob(1, { status: "downloading", progress: 60, progress_pct: 10 }),
      makeBatchJob(2, { status: "queued", progress: 0, progress_pct: 0 }),
    ];

    const batch = deriveDownloadBatch("batch-13", jobs);
    expect(batch.progressPct).toBe(30);
  });

  it("separates inProgress downloads from queued tracks in a 12-track batch", () => {
    const jobs: DownloadJob[] = Array.from({ length: 12 }, (_, i) =>
      makeBatchJob(i + 1, {
        status: i < 3 ? "downloading" : "queued",
        progress: i < 3 ? 50 : 0,
        progress_pct: i < 3 ? 50 : 0,
      }),
    );

    const batch = deriveDownloadBatch("batch-13", jobs);
    expect(batch.inProgress).toBe(3);
    expect(batch.queued).toBe(9);
    expect(batch.status).toBe("running");
  });
});
