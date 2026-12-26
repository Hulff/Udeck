import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadJob } from "@udeck/contracts";
import { App } from "../src/App";
import { mockEngine, type PrototypeEngine } from "../src/mockEngine";

function makeBatchJobsWithOneFailure(batchId = "batch-be-not-afraid"): DownloadJob[] {
  return Array.from({ length: 12 }, (_, idx) => {
    const trackNum = idx + 1;
    const isFailed = trackNum === 12;
    return {
      job_id: `job-${trackNum}`,
      query: isFailed ? "Polyphia - X" : `Polyphia - Track ${trackNum}`,
      source_url: `mock://polyphia/${trackNum}`,
      format: "m4a",
      status: isFailed ? "error" : "done",
      stage: isFailed ? "failed" : "done",
      progress_pct: isFailed ? 0 : 100,
      progress: isFailed ? 0 : 100,
      album_batch_id: batchId,
      batchId,
      chatId: null,
      attempt: 1,
      album_title: "BE NOT AFRAID",
      album_artist: "Polyphia",
      track_number: trackNum,
      disc_number: 1,
      output_path: isFailed ? "" : `Music/Track-${trackNum}.m4a`,
      error_message: isFailed ? "Indisponível no YouTube" : null,
      errorMessage: isFailed ? "Indisponível no YouTube" : null,
      errorCode: isFailed ? "YT_UNAVAILABLE" : null,
      created_at: new Date(1760000000000 + idx * 1000).toISOString(),
    };
  });
}

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, "", "/chat");
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
});

describe("Batch retry in place & read-only Downloads with chat decisions", () => {
  it("shows batch failure in chat, keeps Downloads read-only, retries in same batch to 12/12, and updates message in place", async () => {
    let jobs = makeBatchJobsWithOneFailure();
    const listeners = new Set<(job: DownloadJob) => void>();

    const retryFailedSpy = vi.fn(async (batchId: string) => {
      const updated = jobs.map((j) =>
        (j.batchId ?? j.album_batch_id) === batchId && j.status === "error"
          ? {
              ...j,
              status: "queued" as const,
              stage: "queued",
              progress_pct: 0,
              progress: 0,
              attempt: (j.attempt ?? 1) + 1,
              error_message: null,
              errorMessage: null,
              errorCode: null,
            }
          : j
      );
      jobs = updated;
      const retried = jobs.find((j) => j.job_id === "job-12")!;
      for (const l of listeners) l(retried);
      return jobs;
    });

    const engine: PrototypeEngine = {
      ...mockEngine,
      subscribeDownloads: (cb) => {
        listeners.add(cb);
        jobs.forEach(cb);
        return () => listeners.delete(cb);
      },
      retryFailed: retryFailedSpy,
      retryBatch: retryFailedSpy,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    // Downloads rail is read-only: 1 top-level item, 11/12 (92%), no Repetir falhas / Apagar
    const rail = await screen.findByTestId("downloads-rail");
    expect(within(rail).getByTestId("downloads-count")).toHaveTextContent("1 item");
    expect(within(rail).getByTestId("batch-counters-batch-be-not-afraid")).toHaveTextContent("Concluídas: 11/12");
    expect(within(rail).getByText("Indisponível no YouTube")).toBeInTheDocument();
    expect(within(rail).queryByRole("button", { name: /Repetir falhas/i })).not.toBeInTheDocument();
    expect(within(rail).queryByRole("button", { name: /^Apagar/i })).not.toBeInTheDocument();

    // Chat shows batch failure message with action buttons
    const outcomeCard = await screen.findByTestId("batch-outcome-batch-be-not-afraid");
    expect(outcomeCard).toHaveTextContent(
      "11 de 12 baixadas. 1 falhou: Polyphia - X (motivo: Indisponível no YouTube)."
    );
    const retryBtn = within(outcomeCard).getByRole("button", { name: "Tentar novamente" });
    expect(within(outcomeCard).getByRole("button", { name: "Ignorar" })).toBeInTheDocument();
    expect(within(outcomeCard).getByRole("button", { name: "Buscar outra versão" })).toBeInTheDocument();

    // Click "Tentar novamente" -> updates in place, no new top-level job in Downloads
    fireEvent.click(retryBtn);
    await waitFor(() => expect(retryFailedSpy).toHaveBeenCalledWith("batch-be-not-afraid"));
    expect(within(rail).getByTestId("downloads-count")).toHaveTextContent("1 item");
    expect(outcomeCard).toHaveTextContent("Tentando novamente...");

    // Emit completion of retried job-12 -> batch reaches 12/12 and chat message updates in place
    act(() => {
      const done12: DownloadJob = {
        ...jobs.find((j) => j.job_id === "job-12")!,
        status: "done",
        stage: "done",
        progress_pct: 100,
        progress: 100,
        output_path: "Music/Track-12.m4a",
      };
      jobs = jobs.map((j) => (j.job_id === "job-12" ? done12 : j));
      for (const l of listeners) l(done12);
    });

    await waitFor(() => {
      expect(within(rail).getByTestId("batch-counters-batch-be-not-afraid")).toHaveTextContent("Concluídas: 12/12");
      expect(outcomeCard).toHaveTextContent("12 de 12 baixadas.");
    });
    expect(screen.getAllByTestId("batch-outcome-batch-be-not-afraid")).toHaveLength(1);
    expect(within(rail).getByTestId("downloads-count")).toHaveTextContent("1 item");
  });

  it("skips failed track via Ignorar button in chat and closes batch", async () => {
    let jobs = makeBatchJobsWithOneFailure("batch-skip");
    const listeners = new Set<(job: DownloadJob) => void>();

    const skipJobSpy = vi.fn(async (jobId: string) => {
      const skipped: DownloadJob = {
        ...jobs.find((j) => j.job_id === jobId)!,
        status: "skipped",
        stage: "skipped",
        error_message: null,
        errorMessage: null,
        errorCode: null,
      };
      jobs = jobs.map((j) => (j.job_id === jobId ? skipped : j));
      for (const l of listeners) l(skipped);
      return skipped;
    });

    const engine: PrototypeEngine = {
      ...mockEngine,
      subscribeDownloads: (cb) => {
        listeners.add(cb);
        jobs.forEach(cb);
        return () => listeners.delete(cb);
      },
      skipJob: skipJobSpy,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const outcomeCard = await screen.findByTestId("batch-outcome-batch-skip");
    fireEvent.click(within(outcomeCard).getByRole("button", { name: "Ignorar" }));

    await waitFor(() => expect(skipJobSpy).toHaveBeenCalledWith("job-12"));
    await waitFor(() => {
      expect(outcomeCard).toHaveTextContent("11 de 12 baixadas (1 ignorada).");
    });
    expect(within(outcomeCard).queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
  });

  it("renders full list of all 6 failed tracks and their reasons in chat without truncating", async () => {
    const batchId = "batch-six-fails";
    const jobs: DownloadJob[] = Array.from({ length: 8 }, (_, idx) => {
      const n = idx + 1;
      const failed = n > 2;
      return {
        job_id: `job-6-${n}`,
        query: `Artist - Track ${n}`,
        format: "m4a",
        status: failed ? "failed" : "done",
        stage: failed ? "failed" : "done",
        progress_pct: failed ? 0 : 100,
        progress: failed ? 0 : 100,
        album_batch_id: batchId,
        album_title: "Album Six",
        album_artist: "Artist",
        track_number: n,
        output_path: failed ? "" : `Music/Track-${n}.m4a`,
        error_message: failed ? `Motivo específico da faixa ${n}` : null,
      };
    });

    const engine: PrototypeEngine = {
      ...mockEngine,
      subscribeDownloads: (cb) => {
        jobs.forEach(cb);
        return () => {};
      },
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const outcomeCard = await screen.findByTestId(`batch-outcome-${batchId}`);
    expect(outcomeCard).toHaveTextContent("2 de 8 baixadas. 6 falharam:");
    const list = within(outcomeCard).getByTestId("batch-outcome-failures");
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(6);
    for (let n = 3; n <= 8; n++) {
      expect(list).toHaveTextContent(`Artist - Track ${n}`);
      expect(list).toHaveTextContent(`Motivo específico da faixa ${n}`);
    }
  });
});
