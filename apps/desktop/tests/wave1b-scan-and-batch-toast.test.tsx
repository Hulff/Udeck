import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { DownloadJob } from "@udeck/contracts";

const listenHandlers = new Map<string, Array<(payload: unknown) => void>>();

vi.mock("../src/lib/tauriBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/tauriBridge")>();
  return {
    ...actual,
    tauriListen: (event: string, handler: (payload: unknown) => void) => {
      const list = listenHandlers.get(event) ?? [];
      list.push(handler);
      listenHandlers.set(event, list);
      return () => {
        const cur = listenHandlers.get(event) ?? [];
        listenHandlers.set(
          event,
          cur.filter((fn) => fn !== handler),
        );
      };
    },
  };
});

import { ScanProgressCard } from "../src/components/ScanProgressCard";
import { BatchProgressToast } from "../src/components/Toaster";

function emitScan(payload: Record<string, unknown>) {
  for (const handler of listenHandlers.get("scan:progress") ?? []) {
    handler(payload);
  }
}

function makeJob(overrides: Partial<DownloadJob> & { job_id: string }): DownloadJob {
  return {
    query: `Faixa ${overrides.job_id}`,
    source_url: `https://youtube.com/watch?v=${overrides.job_id}`,
    format: "m4a",
    status: "queued",
    progress_pct: 0,
    output_path: "",
    error_message: null,
    created_at: Date.now(),
    batchId: "batch-1",
    album_batch_id: "batch-1",
    album_title: "Álbum Teste",
    ...overrides,
  };
}

describe("wave1b: ScanProgressCard and BatchProgressToast", () => {
  beforeEach(() => {
    listenHandlers.clear();
  });

  it("does not display '0 adicionadas, 0 erros' when scan completes with zero additions and zero errors", () => {
    render(<ScanProgressCard />);

    act(() => {
      emitScan({
        scanId: "scan-empty",
        status: "completed",
        total: 10,
        lidas: 10,
        adicionadas: 0,
        existentes: 10,
        comCapa: 10,
        semCapa: 0,
        capaGravada: 0,
        erros: 0,
        etapa: "done",
        indice: 10,
        ts: Date.now(),
      });
    });

    expect(screen.queryByText(/0 adicionadas, 0 erros/i)).toBeNull();
    expect(screen.queryByTestId("scan-progress-compact")).toBeNull();
  });

  it("displays summary when scan completes with additions or errors", () => {
    render(<ScanProgressCard />);

    act(() => {
      emitScan({
        scanId: "scan-added",
        status: "completed",
        total: 10,
        lidas: 10,
        adicionadas: 3,
        existentes: 6,
        comCapa: 9,
        semCapa: 0,
        capaGravada: 3,
        erros: 1,
        etapa: "done",
        indice: 10,
        ts: Date.now(),
      });
    });

    expect(screen.getByText(/3 adicionadas, 1 erros/i)).toBeInTheDocument();
  });

  it("renders bottom batch progress toast with completed, in-progress, pending, and error counts", () => {
    const onOpen = vi.fn();
    const jobs: DownloadJob[] = [
      makeJob({ job_id: "j1", status: "done", progress_pct: 100 }),
      makeJob({ job_id: "j2", status: "done", progress_pct: 100 }),
      makeJob({ job_id: "j3", status: "downloading", progress_pct: 50 }),
      makeJob({ job_id: "j4", status: "queued", progress_pct: 0 }),
      makeJob({ job_id: "j5", status: "error", progress_pct: 0, error_message: "Falhou" }),
    ];

    render(<BatchProgressToast jobs={jobs} isMobile={false} onOpenDownloads={onOpen} />);

    const toast = screen.getByTestId("batch-progress-toast");
    expect(toast).toHaveTextContent(/Álbum Teste/);
    expect(toast).toHaveTextContent(/2 concluídas/i);
    expect(toast).toHaveTextContent(/1 em andamento/i);
    expect(toast).toHaveTextContent(/1 pendente/i);
    expect(toast).toHaveTextContent(/1 erro/i);

    fireEvent.click(toast.querySelector("button") ?? toast);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
