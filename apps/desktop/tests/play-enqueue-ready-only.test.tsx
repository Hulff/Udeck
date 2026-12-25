import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppChatMessage, DownloadJob } from "@udeck/contracts";
import { ChatMessageList } from "../src/components/ChatMessageList";

afterEach(() => {
  cleanup();
});

const noop = vi.fn();

function makeBatchMsg(overrides: Partial<AppChatMessage> = {}): AppChatMessage {
  return {
    id: "app-batch-1",
    role: "app",
    requestId: "req-b1",
    userMessageId: "usr-b1",
    text: "Lote em processamento",
    mode: "album",
    normalizedQuery: "Rumours",
    command: "",
    timestamp: "2026-12-25T12:00:00Z",
    status: "confirmed",
    collapsed: false,
    summary: "Rumours",
    batchOutcome: {
      batchId: "batch-1",
      title: "Rumours",
      status: "completed_with_errors",
      total: 2,
      completed: 1,
      failedJobs: [],
    },
    ...overrides,
  };
}

function renderList(messages: AppChatMessage[], downloadJobs: DownloadJob[]) {
  return render(
    <ChatMessageList
      messages={messages}
      busy={false}
      expandedCommands={{}}
      downloadJobs={downloadJobs}
      onRetrySearch={noop}
      onShowAnyway={noop}
      onDownloadResult={noop}
      onReopenMessage={noop}
      onSelectAlbumArtist={noop}
      onToggleOtherAlbumTypes={noop}
      onSelectAlbumCandidate={noop}
      onUpdateEmptyAlbumArtist={noop}
      onRetryEmptyAlbumSearch={noop}
      onSelectArtistCandidate={noop}
      onSelectLatestChoice={noop}
      onPlayTracks={noop}
      onEnqueueTracks={noop}
    />,
  );
}

describe("Play and Enqueue actions require completed track with resolved track_id", () => {
  it.each(["queued", "downloading", "failed"] as const)(
    "hides Tocar and Adicionar à fila when batch job status is %s",
    (status) => {
      renderList(
        [makeBatchMsg()],
        [
          {
            job_id: "j-1",
            batchId: "batch-1",
            query: "Dreams",
            status,
            progress: 10,
            progress_pct: 10,
            format: "m4a",
          } as DownloadJob,
        ],
      );

      expect(screen.queryByRole("button", { name: "Tocar" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Adicionar à fila" })).not.toBeInTheDocument();
    },
  );

  it("hides Tocar and Adicionar à fila when job is done without track_id", () => {
    renderList(
      [makeBatchMsg()],
      [
        {
          job_id: "j-1",
          batchId: "batch-1",
          query: "Dreams",
          status: "done",
          progress: 100,
          progress_pct: 100,
          format: "m4a",
        } as DownloadJob,
      ],
    );

    expect(screen.queryByRole("button", { name: "Tocar" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Adicionar à fila" })).not.toBeInTheDocument();
  });

  it("shows Tocar and Adicionar à fila when job is done with resolved trackId", () => {
    renderList(
      [makeBatchMsg()],
      [
        {
          job_id: "j-1",
          batchId: "batch-1",
          query: "Dreams",
          status: "done",
          trackId: "track-dreams",
          progress: 100,
          progress_pct: 100,
          format: "m4a",
        } as DownloadJob,
      ],
    );

    expect(screen.getByRole("button", { name: "Tocar" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Adicionar à fila" })).toBeEnabled();
  });
});
