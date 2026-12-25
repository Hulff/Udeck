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
});
