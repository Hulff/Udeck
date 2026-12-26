import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadJob } from "@udeck/contracts";
import { createTauriEngine } from "../src/engine/tauriEngine";

describe("F-33 tauriEngine stubs replaced", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("persists chats via localStorage with silent fallback when chat_state_get/save are missing", async () => {
    const invokeMock = vi.fn(async (cmd: string) => {
      if (cmd === "chat_state_get" || cmd === "chat_state_save") {
        throw new Error(`Command ${cmd} not found`);
      }
      return null;
    });
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const engine = createTauriEngine();
    const created = await engine.createChat({ title: "Minha conversa" });
    expect(created.title).toBe("Minha conversa");

    const list1 = await engine.listChats();
    expect(list1.total).toBe(1);
    expect(list1.items[0].id).toBe(created.id);

    const detail = await engine.getChat(created.id);
    expect(detail?.session.title).toBe("Minha conversa");

    const renamed = await engine.renameChat(created.id, "Renomeada");
    expect(renamed.title).toBe("Renomeada");
    expect((await engine.getChat(created.id))?.session.title).toBe("Renomeada");

    await engine.deleteChat(created.id);
    expect((await engine.listChats()).total).toBe(0);
  });

  it("cancels active jobs in cancelBatch and retries failed/cancelled jobs in retryFailed/retryBatch", async () => {
    const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const invokeMock = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      if (cmd === "download_start") {
        return {
          job_id: String(args?.candidateId),
          query: String(args?.query ?? "Song"),
          format: "m4a",
          status: "downloading",
          progress: 10,
          batch_id: "batch-1",
        } as DownloadJob & { batch_id: string };
      }
      if (cmd === "download_cancel") {
        return {
          job_id: String(args?.jobId),
          query: "Song",
          format: "m4a",
          status: "cancelled",
          progress: 10,
          batch_id: "batch-1",
        } as DownloadJob & { batch_id: string };
      }
      if (cmd === "download_retry") {
        return {
          job_id: String(args?.jobId),
          query: "Song",
          format: "m4a",
          status: "queued",
          progress: 0,
          batch_id: "batch-1",
        } as DownloadJob & { batch_id: string };
      }
      return null;
    });
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const engine = createTauriEngine();
    await engine.startDownload({ query: "A", candidate_id: "job-1", format: "m4a" } as Parameters<typeof engine.startDownload>[0]);
    await engine.startDownload({ query: "B", candidate_id: "job-2", format: "m4a" } as Parameters<typeof engine.startDownload>[0]);

    const cancelled = await engine.cancelBatch("batch-1");
    expect(cancelled.map((j) => j.job_id)).toEqual(["job-1", "job-2"]);
    expect(cancelled.every((j) => j.status === "cancelled")).toBe(true);

    const retried = await engine.retryBatch("batch-1");
    expect(retried.map((j) => j.job_id)).toEqual(["job-1", "job-2"]);
    expect(retried.every((j) => j.status === "queued")).toBe(true);

    expect(calls.filter((c) => c.cmd === "download_cancel")).toHaveLength(2);
    expect(calls.filter((c) => c.cmd === "download_retry")).toHaveLength(2);
  });

  it("forwards mode argument in enqueue(trackIds, mode)", async () => {
    const invokeMock = vi.fn(async (cmd: string) => {
      if (cmd === "player_queue") return [];
      return {};
    });
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const engine = createTauriEngine();
    await engine.enqueue(["t-1", "t-2"], "next");
    expect(invokeMock).toHaveBeenCalledWith("player_enqueue", {
      trackIds: ["t-1", "t-2"],
      mode: "next",
    });
  });
});
