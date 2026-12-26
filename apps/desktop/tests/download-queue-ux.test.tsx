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
});
