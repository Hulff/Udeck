import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DownloadJob } from "@udeck/contracts";
import { App } from "../src/App";
import { DownloadQueuePanel } from "../src/components/DownloadQueuePanel";
import { normalizeDownloadEvent } from "../src/engine/tauriEngine";
import { mockEngine, type PrototypePlaybackEngine } from "../src/mockEngine";

afterEach(() => {
  cleanup();
});

describe("Item 2.2: Download persistence and interrupted recovery", () => {
  it("hydrates done, failed, and interrupted jobs from listDownloads on startup", async () => {
    const persistedJobs: DownloadJob[] = [
      {
        job_id: "persisted-done",
        query: "Artist A - Finished Song",
        source_url: "yt_1",
        format: "m4a",
        status: "done",
        progress: 100,
        progress_pct: 100,
        output_path: "/music/Finished Song.m4a",
        error_message: null,
        created_at: 1760000010,
      },
      {
        job_id: "persisted-failed",
        query: "Artist B - Failed Song",
        source_url: "yt_2",
        format: "m4a",
        status: "failed",
        progress: 0,
        progress_pct: 0,
        output_path: "",
        error_message: "ERROR: [Errno 7] No address associated with hostname",
        created_at: 1760000020,
      },
      {
        job_id: "persisted-interrupted",
        query: "Artist C - Interrupted Song",
        source_url: "yt_3",
        format: "m4a",
        status: "interrupted",
        progress: 0,
        progress_pct: 0,
        output_path: "",
        error_message: "Download interrompido ao fechar o app. Retome quando quiser.",
        created_at: 1760000030,
      },
    ];

    const listDownloads = vi.fn(async () => persistedJobs);
    const engine: PrototypePlaybackEngine = {
      ...mockEngine,
      listDownloads,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    await waitFor(() => {
      expect(listDownloads).toHaveBeenCalledTimes(1);
    });

    const downloadsBtn = screen.queryByRole("button", { name: /^Downloads$/i });
    if (downloadsBtn) {
      fireEvent.click(downloadsBtn);
    }

    const interruptedCard = await screen.findByTestId("download-job-persisted-interrupted");
    expect(interruptedCard).toHaveTextContent("Interrompido");
    expect(
      within(interruptedCard).getByRole("button", { name: /Retomar/i }),
    ).toBeInTheDocument();

    expect(screen.getByTestId("download-job-persisted-failed")).toHaveTextContent("Falhou");
    const completedGroup = screen.getByTestId("completed-album-group-avulsas");
    expect(completedGroup).toHaveTextContent("Concluído");
    fireEvent.click(within(completedGroup).getByRole("button"));
    expect(screen.getByTestId("download-job-persisted-done")).toBeInTheDocument();
  });

  it("renders Retomar for interrupted jobs and Limpar clears records without touching library files", () => {
    const onRetryJob = vi.fn();
    const onClearLogs = vi.fn();
    const jobs: DownloadJob[] = [
      {
        job_id: "j-int",
        query: "Artist C - Interrupted Song",
        source_url: "yt_3",
        format: "m4a",
        status: "interrupted",
        progress: 0,
        progress_pct: 0,
        output_path: "",
        error_message: "Download interrompido ao fechar o app.",
        created_at: 1760000030,
      },
      {
        job_id: "j-done",
        query: "Artist A - Finished Song",
        source_url: "yt_1",
        format: "m4a",
        status: "done",
        progress: 100,
        progress_pct: 100,
        output_path: "/music/Finished Song.m4a",
        error_message: null,
        created_at: 1760000010,
      },
    ];

    render(
      <DownloadQueuePanel
        jobs={jobs}
        busy={false}
        hasOpenPlan={false}
        jobActionId={null}
        variant="page"
        onClearLogs={onClearLogs}
        onCancelJob={vi.fn()}
        onRequestCancelBatch={vi.fn()}
        onRetryJob={onRetryJob}
        onCopyText={vi.fn()}
      />,
    );

    const card = screen.getByTestId("download-job-j-int");
    expect(card).toHaveTextContent("Interrompido");

    const resumeBtn = within(card).getByRole("button", { name: /Retomar/i });
    expect(resumeBtn.className).toMatch(/min-h-\[44px\]/);
    fireEvent.click(resumeBtn);
    expect(onRetryJob).toHaveBeenCalledWith(expect.objectContaining({ job_id: "j-int" }));

    const clearBtn = screen.getByRole("button", { name: /^Limpar$/i });
    fireEvent.click(clearBtn);
    expect(onClearLogs).toHaveBeenCalledTimes(1);
  });

  it("normalizeDownloadEvent maps snake_case chat_id and track reference fields to camelCase", () => {
    const normalized = normalizeDownloadEvent({
      job_id: "job-snake-1",
      query: "Artist - Song",
      format: "m4a",
      status: "done",
      progress_pct: 100,
      chat_id: "chat-xyz",
      track_id: "track-123",
      existing_track_id: "track-old",
      replace_track_id: "track-rep",
    });

    expect(normalized).not.toBeNull();
    expect(normalized?.chatId).toBe("chat-xyz");
    expect(normalized?.trackId).toBe("track-123");
    expect(normalized?.existingTrackId).toBe("track-old");
    expect(normalized?.replaceTrackId).toBe("track-rep");
  });

  it("does not inject startup-hydrated failed or batch download outcomes into Chat on boot", async () => {
    const persistedJobs: DownloadJob[] = [
      {
        job_id: "boot-batch-1",
        query: "Track 1",
        source_url: "yt_b1",
        format: "m4a",
        status: "done",
        progress: 100,
        progress_pct: 100,
        output_path: "/music/Track 1.m4a",
        error_message: null,
        created_at: 1760000010,
        album_batch_id: "batch-old",
        album_title: "Old Album",
        album_artist: "Old Band",
        chatId: null,
      },
      {
        job_id: "boot-batch-2",
        query: "Track 2",
        source_url: "yt_b2",
        format: "m4a",
        status: "failed",
        progress: 0,
        progress_pct: 0,
        output_path: "",
        error_message: "Erro de rede antigo",
        created_at: 1760000020,
        album_batch_id: "batch-old",
        album_title: "Old Album",
        album_artist: "Old Band",
        chatId: null,
      },
      {
        job_id: "boot-single-failed",
        query: "Old Single Fail",
        source_url: "yt_sf",
        format: "m4a",
        status: "failed",
        progress: 0,
        progress_pct: 0,
        output_path: "",
        error_message: "Falha antiga",
        created_at: 1760000030,
        chatId: null,
      },
    ];

    const listDownloads = vi.fn(async () => persistedJobs);
    const engine: PrototypePlaybackEngine = {
      ...mockEngine,
      listDownloads,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    await waitFor(() => {
      expect(listDownloads).toHaveBeenCalledTimes(1);
    });

    // Give React effects a tick to flush
    await waitFor(() => {
      expect(screen.queryByText(/Falhou: Old Single Fail/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/1 de 2 baixadas/i)).not.toBeInTheDocument();
    });

    const chatArea = document.querySelector(".conversation") as HTMLElement | null;
    expect(chatArea).toBeTruthy();
    expect(document.querySelector(".messages")).toBeNull();
    expect(within(chatArea!).queryByText(/Old Single Fail/i)).not.toBeInTheDocument();
    expect(within(chatArea!).queryByText(/baixadas/i)).not.toBeInTheDocument();

    const trigger = screen.queryByTestId("composer-downloads-trigger");
    if (trigger) fireEvent.click(trigger);
    expect(await screen.findByTestId("download-job-boot-single-failed")).toBeInTheDocument();
  });
});
