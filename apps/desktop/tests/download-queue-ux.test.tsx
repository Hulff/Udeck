import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DownloadJob } from "@udeck/contracts";
import { DownloadQueuePanel } from "../src/components/DownloadQueuePanel";

afterEach(() => {
  cleanup();
});

function makeJob(overrides: Partial<DownloadJob> & { job_id: string; query: string }): DownloadJob {
  return {
    status: "downloading",
    progress: 50,
    progress_pct: 50,
    format: "m4a",
    ...overrides,
  } as DownloadJob;
}

describe("DownloadQueuePanel UX improvements", () => {
  it("strips duplicate artist prefix and noise from track titles", () => {
    const jobs: DownloadJob[] = [
      makeJob({
        job_id: "j-1",
        query: "Fleetwood Mac - Dreams (Official Audio)",
        artist: "Fleetwood Mac",
        status: "downloading",
      }),
    ];

    render(
      <DownloadQueuePanel
        jobs={jobs}
        busy={false}
        hasOpenPlan={false}
        jobActionId={null}
        variant="drawer"
        onClearLogs={vi.fn()}
        onCancelJob={vi.fn()}
        onRequestCancelBatch={vi.fn()}
        onCopyText={vi.fn()}
      />,
    );

    const card = screen.getByTestId("download-job-j-1");
    expect(card).toHaveTextContent("Dreams");
    expect(card).not.toHaveTextContent("Fleetwood Mac - Dreams");
    expect(card).not.toHaveTextContent("Official Audio");
  });

  it("gives all progress bars uniform full-width styling", () => {
    const jobs: DownloadJob[] = [
      makeJob({ job_id: "j-1", query: "Short", status: "downloading", progress: 40, progress_pct: 40 }),
      makeJob({ job_id: "j-2", query: "Very Long Track Title With Extra Words", status: "queued", progress: 0, progress_pct: 0 }),
    ];

    render(
      <DownloadQueuePanel
        jobs={jobs}
        busy={false}
        hasOpenPlan={false}
        jobActionId={null}
        variant="drawer"
        onClearLogs={vi.fn()}
        onCancelJob={vi.fn()}
        onRequestCancelBatch={vi.fn()}
        onCopyText={vi.fn()}
      />,
    );

    const bars = screen.getAllByRole("progressbar");
    expect(bars).toHaveLength(2);
    for (const bar of bars) {
      expect(bar.className).toContain("w-full");
    }
  });

  it("groups completed downloads compactly by album", () => {
    const jobs: DownloadJob[] = [
      makeJob({
        job_id: "d-1",
        query: "Fleetwood Mac - Dreams",
        artist: "Fleetwood Mac",
        album: "Rumours",
        status: "done",
        progress: 100,
        progress_pct: 100,
        trackId: "tr-1",
      }),
      makeJob({
        job_id: "d-2",
        query: "Fleetwood Mac - Go Your Own Way",
        artist: "Fleetwood Mac",
        album: "Rumours",
        status: "done",
        progress: 100,
        progress_pct: 100,
        trackId: "tr-2",
      }),
    ];

    render(
      <DownloadQueuePanel
        jobs={jobs}
        busy={false}
        hasOpenPlan={false}
        jobActionId={null}
        variant="drawer"
        onClearLogs={vi.fn()}
        onCancelJob={vi.fn()}
        onRequestCancelBatch={vi.fn()}
        onCopyText={vi.fn()}
      />,
    );

    const group = screen.getByTestId("completed-album-group-rumours");
    expect(group).toBeInTheDocument();
    expect(group).toHaveTextContent("Rumours");
    expect(group).toHaveTextContent("2 faixas");

    // Collapsed by default; expanding shows clean track titles
    expect(screen.queryByText("Go Your Own Way")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Rumours/i }));
    expect(screen.getByText("Dreams")).toBeInTheDocument();
    expect(screen.getByText("Go Your Own Way")).toBeInTheDocument();
  });

  it("rounds MusicBrainz catalog and file durations consistently in mismatch warnings", () => {
    const jobs: DownloadJob[] = [
      makeJob({
        job_id: "dur-1",
        query: "Artist - Track",
        status: "done",
        progress: 100,
        progress_pct: 100,
        musicbrainz_duration_ms: 259_600,
        musicbrainz_duration_sec: 280,
        musicbrainz_duration_match: false,
      }),
    ];

    render(
      <DownloadQueuePanel
        jobs={jobs}
        busy={false}
        hasOpenPlan={false}
        jobActionId={null}
        variant="page"
        onClearLogs={vi.fn()}
        onCancelJob={vi.fn()}
        onRequestCancelBatch={vi.fn()}
        onCopyText={vi.fn()}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent("catálogo 4:20; arquivo 4:40");
  });

  it("allows expanding and collapsing full error text in Downloads", () => {
    const longErr =
      "Falha detalhada ao baixar faixa do servidor remoto: código HTTP 403 Forbidden durante a obtenção do segmento inicial de áudio na CDN";
    const authErr =
      "ERROR: [youtube] abc123: Please sign in (Precondition check failed during player API request)";

    const jobs: DownloadJob[] = [
      makeJob({
        job_id: "err-long",
        query: "Artist - Long Error",
        status: "failed",
        progress: 0,
        progress_pct: 0,
        error_message: longErr,
      }),
      makeJob({
        job_id: "err-auth",
        query: "Artist - Auth Error",
        status: "failed",
        progress: 0,
        progress_pct: 0,
        error_message: authErr,
      }),
    ];

    render(
      <DownloadQueuePanel
        jobs={jobs}
        busy={false}
        hasOpenPlan={false}
        jobActionId={null}
        variant="page"
        onClearLogs={vi.fn()}
        onCancelJob={vi.fn()}
        onRequestCancelBatch={vi.fn()}
        onCopyText={vi.fn()}
      />,
    );

    const toggles = screen.getAllByRole("button", { name: "Ver erro completo" });
    expect(toggles).toHaveLength(2);

    fireEvent.click(toggles[0]);
    expect(screen.getByText(longErr).className).not.toContain("clamped");

    fireEvent.click(toggles[1]);
    expect(screen.getByTestId("job-full-error-err-auth")).toHaveTextContent(authErr);
    expect(screen.getAllByRole("button", { name: "Ocultar erro" })).toHaveLength(2);
  });

  it("keeps mobile batch album card full-width and unclipped without flex-start shrinkage", () => {
    const stylesCss = fs.readFileSync(path.resolve(process.cwd(), "src/styles.css"), "utf8");
    expect(stylesCss).toMatch(
      /\.download-job\s*\{[^}]*flex-shrink:\s*0/,
    );
    expect(stylesCss).toMatch(
      /@media \(max-width: 760px\)\s*\{[^}]*\.download-job\s*\{[^}]*align-items:\s*stretch/,
    );

    const jobs: DownloadJob[] = [
      makeJob({
        job_id: "b-1",
        query: "Artist - Track 1",
        album: "Album",
        album_batch_id: "batch-align",
        track_number: 1,
        status: "failed",
        progress: 0,
        progress_pct: 0,
        error_message: "Erro",
      }),
    ];

    render(
      <DownloadQueuePanel
        jobs={jobs}
        busy={false}
        hasOpenPlan={false}
        jobActionId={null}
        variant="page"
        onClearLogs={vi.fn()}
        onCancelJob={vi.fn()}
        onRequestCancelBatch={vi.fn()}
        onCopyText={vi.fn()}
      />,
    );

    const panel = screen.getByLabelText("Fila de downloads");
    expect(panel.className).toContain("overflow-visible");
    expect(screen.getByTestId("batch-card-batch-align").className).toContain("w-full");
    expect(screen.getByTestId("batch-card-batch-align").className).toContain("shrink-0");
    expect(screen.getByTestId("download-job-b-1").className).toContain("shrink-0");
    expect(screen.getByTestId("batch-header-batch-align").className).toContain("w-full");
    const tracksWrap = screen.getByTestId("batch-tracks-batch-align");
    expect(tracksWrap.className).toContain("w-full");
    expect(tracksWrap.className).not.toContain("pr-1");
    expect(tracksWrap.className).not.toContain("max-h-[280px]");
  });

  it("renders descriptive PT-BR labels and indeterminate bars instead of 0% for non-byte stages", () => {
    const jobs: DownloadJob[] = [
      makeJob({ job_id: "st-q", query: "A - Queued", status: "queued", progress: 0, progress_pct: 0 }),
      makeJob({ job_id: "st-ex", query: "A - Extracting", status: "resolving", stage: "extracting", progress: null, progress_pct: 5 }),
      makeJob({ job_id: "st-js", query: "A - Challenge", status: "resolving", stage: "solving_challenge", stageDetail: "Desafio 2", progress: null, progress_pct: 12 }),
      makeJob({ job_id: "st-dl0", query: "A - Init DL", status: "downloading", stage: "downloading", progress: null, progress_pct: 18 }),
      makeJob({ job_id: "st-dl", query: "A - Active DL", status: "downloading", stage: "downloading", progress: 42, progress_pct: 42, speed: 1_500_000, eta: 4, stageDetail: "Parte 4/17" }),
      makeJob({ job_id: "st-cv", query: "A - Convert", status: "converting", stage: "converting", progress: null, progress_pct: 85 }),
      makeJob({ job_id: "st-cov", query: "A - Cover", status: "tagging", stage: "embedding_cover", progress: null, progress_pct: 90 }),
      makeJob({ job_id: "st-sav", query: "A - Save", status: "indexing", stage: "saving", progress: null, progress_pct: 93 }),
      makeJob({ job_id: "st-tag", query: "A - Tag", status: "tagging", stage: "tagging", progress: null, progress_pct: 95 }),
      makeJob({ job_id: "st-idx", query: "A - Index", status: "indexing", stage: "indexing", progress: null, progress_pct: 98 }),
    ];

    render(
      <DownloadQueuePanel
        jobs={jobs}
        busy={false}
        hasOpenPlan={false}
        jobActionId={null}
        variant="page"
        onClearLogs={vi.fn()}
        onCancelJob={vi.fn()}
        onRequestCancelBatch={vi.fn()}
        onCopyText={vi.fn()}
      />,
    );

    const q = screen.getByTestId("download-job-st-q");
    expect(q).toHaveTextContent("Na fila");
    expect(q).toHaveTextContent("M4A · Aguardando");
    expect(q.querySelector(".job-progress")?.className).not.toContain("indeterminate");

    const ex = screen.getByTestId("download-job-st-ex");
    expect(ex).toHaveTextContent("Obtendo informações");
    expect(ex).toHaveTextContent("M4A · Buscando faixa…");
    expect(ex.querySelector(".job-progress")?.className).toContain("indeterminate");

    const js = screen.getByTestId("download-job-st-js");
    expect(js).toHaveTextContent("Verificando YouTube");
    expect(js).toHaveTextContent("M4A · Desafio 2");
    expect(js).not.toHaveTextContent("0%");
    expect(js.querySelector(".job-progress")?.className).toContain("indeterminate");

    const dl0 = screen.getByTestId("download-job-st-dl0");
    expect(dl0).toHaveTextContent("Baixando");
    expect(dl0).toHaveTextContent("M4A · Iniciando…");
    expect(dl0.querySelector(".job-progress")?.className).toContain("indeterminate");

    const dl = screen.getByTestId("download-job-st-dl");
    expect(dl).toHaveTextContent("Baixando");
    expect(dl).toHaveTextContent("M4A · 42% · 1.5 MB/s · 0:04 · Parte 4/17");
    expect(dl.querySelector(".job-progress")?.className).not.toContain("indeterminate");

    const cv = screen.getByTestId("download-job-st-cv");
    expect(cv).toHaveTextContent("Convertendo áudio");
    expect(cv.querySelector(".job-progress")?.className).toContain("indeterminate");

    const cov = screen.getByTestId("download-job-st-cov");
    expect(cov).toHaveTextContent("Adicionando capa");
    expect(cov).not.toHaveTextContent("embedding_cover");

    expect(screen.getByTestId("download-job-st-sav")).toHaveTextContent("Salvando arquivo");
    expect(screen.getByTestId("download-job-st-tag")).toHaveTextContent("Aplicando tags");
    expect(screen.getByTestId("download-job-st-idx")).toHaveTextContent("Indexando");
  });

  it("shows at most 3 Em andamento and the remainder Na fila, and exposes Tentar todas as falhas", () => {
    const jobs: DownloadJob[] = Array.from({ length: 12 }, (_, i) =>
      makeJob({
        job_id: `b12-${i + 1}`,
        query: `Artist - Faixa ${i + 1}`,
        album_batch_id: "batch-12",
        batchId: "batch-12",
        album_title: "Álbum 12",
        status: i < 3 ? "downloading" : i === 11 ? "failed" : "queued",
        progress: i < 3 ? 45 : 0,
        progress_pct: i < 3 ? 45 : 0,
        error_message: i === 11 ? "ERROR: [Errno 7] No address associated with hostname" : null,
      }),
    );
    const onRetryAllFailed = vi.fn();

    render(
      <DownloadQueuePanel
        jobs={jobs}
        busy={false}
        hasOpenPlan={false}
        jobActionId={null}
        variant="page"
        onClearLogs={vi.fn()}
        onCancelJob={vi.fn()}
        onRequestCancelBatch={vi.fn()}
        onRetryAllFailed={onRetryAllFailed}
        onCopyText={vi.fn()}
      />,
    );

    const counters = screen.getByTestId("batch-counters-batch-12");
    expect(counters).toHaveTextContent("Em andamento: 3");
    expect(counters).not.toHaveTextContent("Em andamento: 11");
    expect(counters).toHaveTextContent("Na fila: 8");
    expect(counters).toHaveTextContent("Falhas: 1");

    const retryAllBtn = screen.getByRole("button", { name: /Tentar todas as falhas/i });
    expect(retryAllBtn.className).toMatch(/min-h-\[44px\]/);
    fireEvent.click(retryAllBtn);
    expect(onRetryAllFailed).toHaveBeenCalledTimes(1);
  });
});
