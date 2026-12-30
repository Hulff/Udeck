import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DownloadJob } from "@udeck/contracts";
import { DownloadQueuePanel } from "../src/components/DownloadQueuePanel";
import { ChatMessageList } from "../src/components/ChatMessageList";
import {
  NETWORK_ERROR_FRIENDLY_MESSAGE,
  classifyDownloadError,
  isNetworkDownloadError,
  registerOnlineAutoRetry,
} from "../src/lib/downloadErrors";
import type { AppChatMessage } from "../src/types";

afterEach(() => {
  cleanup();
});

function makeJob(overrides: Partial<DownloadJob> & { job_id: string; query: string }): DownloadJob {
  return {
    status: "failed",
    progress: 0,
    progress_pct: 0,
    format: "m4a",
    ...overrides,
  } as DownloadJob;
}

function makeFailedChatMessage(jobId: string, query: string): AppChatMessage {
  return {
    id: `review-msg-${jobId}`,
    role: "app",
    requestId: `req-${jobId}`,
    userMessageId: "user-1",
    text: `Falhou: ${query}.`,
    mode: "track",
    normalizedQuery: query,
    command: "",
    timestamp: new Date().toISOString(),
    status: "failed",
    collapsed: false,
    summary: `Falhou: ${query}.`,
    outcome: `Falhou: ${query}.`,
    planMeta: { singleReviewJobId: jobId },
  };
}

describe("Mobile 02: Download network error classification, retry button, and online auto-retry", () => {
  it.each([
    "[Errno 7] No address associated with hostname",
    "getaddrinfo ENOTFOUND youtube.com",
    "Network request failed",
    "Device is offline",
    "getaddrinfo EAI_AGAIN music.youtube.com",
  ])("classifies network error %j as Sem conexão while preserving raw detail", (rawError) => {
    expect(isNetworkDownloadError(rawError)).toBe(true);
    const classified = classifyDownloadError(rawError);
    expect(classified.isNetworkError).toBe(true);
    expect(classified.friendlyMessage).toBe(NETWORK_ERROR_FRIENDLY_MESSAGE);
    expect(classified.friendlyMessage).toBe("Sem conexão");
    expect(classified.rawMessage).toBe(rawError);
  });

  it("does not classify non-network errors as Sem conexão", () => {
    const rawError = "HTTP 403 Forbidden";
    expect(isNetworkDownloadError(rawError)).toBe(false);
    const classified = classifyDownloadError(rawError);
    expect(classified.isNetworkError).toBe(false);
    expect(classified.friendlyMessage).toBe(rawError);
  });

  it("renders Sem conexão, expandable Detalhes, and Tentar novamente in DownloadQueuePanel", () => {
    const rawError = "ERROR: Unable to download webpage: <urlopen error [Errno 7] No address associated with hostname>";
    const job = makeJob({
      job_id: "job-net-1",
      query: "Daft Punk - Instant Crush",
      status: "failed",
      error_message: rawError,
    });
    const onRetryJob = vi.fn();

    render(
      <DownloadQueuePanel
        jobs={[job]}
        busy={false}
        hasOpenPlan={false}
        jobActionId={null}
        variant="page"
        onClearLogs={vi.fn()}
        onCancelJob={vi.fn()}
        onRequestCancelBatch={vi.fn()}
        onCopyText={vi.fn()}
        onRetryJob={onRetryJob}
      />,
    );

    const card = screen.getByTestId("download-job-job-net-1");
    expect(card).toHaveTextContent("Sem conexão");
    expect(screen.queryByTestId("job-full-error-job-net-1")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Detalhes" }));
    expect(screen.getByTestId("job-full-error-job-net-1")).toHaveTextContent(rawError);

    fireEvent.click(screen.getByRole("button", { name: /Tentar novamente/i }));
    expect(onRetryJob).toHaveBeenCalledTimes(1);
    expect(onRetryJob).toHaveBeenCalledWith(expect.objectContaining({ job_id: "job-net-1" }));
  });

  it("renders Sem conexão, Detalhes, and Tentar novamente on failed Chat download cards", () => {
    const rawError = "getaddrinfo ENOTFOUND youtube.com";
    const singleJob = makeJob({
      job_id: "job-chat-1",
      query: "Parcels - Tieduprightnow",
      status: "failed",
      error_message: rawError,
    });
    const onRetryJob = vi.fn();
    const onRetryBatchFailed = vi.fn();

    const batchMessage: AppChatMessage = {
      id: "batch-msg-1",
      role: "app",
      requestId: "req-batch-1",
      userMessageId: "user-2",
      text: "Algumas faixas falharam.",
      mode: "album",
      normalizedQuery: "Parcels",
      command: "",
      timestamp: new Date().toISOString(),
      status: "confirmed",
      collapsed: false,
      batchOutcome: {
        batchId: "batch-1",
        title: "Parcels",
        total: 1,
        completed: 0,
        failed: 1,
        skipped: 0,
        status: "completed_with_errors",
        failedJobs: [
          {
            jobId: "job-batch-1",
            query: "Parcels - Lightenup",
            errorMessage: rawError,
          },
        ],
      },
    };

    render(
      <ChatMessageList
        messages={[makeFailedChatMessage("job-chat-1", "Parcels - Tieduprightnow"), batchMessage]}
        busy={false}
        expandedCommands={{}}
        onRetrySearch={vi.fn()}
        onShowAnyway={vi.fn()}
        onDownloadResult={vi.fn()}
        onReopenMessage={vi.fn()}
        onSelectAlbumArtist={vi.fn()}
        onToggleOtherAlbumTypes={vi.fn()}
        onSelectAlbumCandidate={vi.fn()}
        onUpdateEmptyAlbumArtist={vi.fn()}
        onRetryEmptyAlbumSearch={vi.fn()}
        onSelectArtistCandidate={vi.fn()}
        onSelectLatestChoice={vi.fn()}
        downloadJobs={[singleJob]}
        onRetryJob={onRetryJob}
        onRetryBatchFailed={onRetryBatchFailed}
      />,
    );

    const singleCard = screen.getByTestId("single-review-job-chat-1");
    expect(singleCard).toHaveTextContent("Sem conexão");
    fireEvent.click(singleCard.querySelector("button[aria-expanded]") as HTMLButtonElement);
    expect(singleCard).toHaveTextContent(rawError);

    const retryButtons = screen.getAllByRole("button", { name: /Tentar novamente/i });
    expect(retryButtons.length).toBeGreaterThanOrEqual(2);

    fireEvent.click(retryButtons[0]);
    expect(onRetryJob).toHaveBeenCalledWith(expect.objectContaining({ job_id: "job-chat-1" }));

    const batchCard = screen.getByTestId("batch-outcome-batch-1");
    expect(batchCard).toHaveTextContent("Sem conexão");
    fireEvent.click(retryButtons[1]);
    expect(onRetryBatchFailed).toHaveBeenCalledWith("batch-1", "batch-msg-1");
  });

  it("auto-retries failed network jobs when window online event fires", async () => {
    const netJob = makeJob({
      job_id: "job-auto-1",
      query: "Track 1",
      status: "failed",
      error_message: "[Errno 7] No address associated with hostname",
    });
    const otherJob = makeJob({
      job_id: "job-other-2",
      query: "Track 2",
      status: "failed",
      error_message: "HTTP 403 Forbidden",
    });
    const retryJob = vi.fn().mockResolvedValue(undefined);

    const cleanupListener = registerOnlineAutoRetry(() => [netJob, otherJob], retryJob);
    try {
      window.dispatchEvent(new Event("online"));
      await waitFor(() => {
        expect(retryJob).toHaveBeenCalledTimes(1);
      });
      expect(retryJob).toHaveBeenCalledWith("job-auto-1");
    } finally {
      cleanupListener();
    }
  });
});
