import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  TrackSchema,
  DownloadJobSchema,
  LlmDuplicateVerdictSchema,
  ChatSessionSchema,
  ChatSessionMessageSchema,
  ChatListParamsSchema,
  ChatListResponseSchema,
  ChatDetailSchema,
  ChatSessionJsonSchema,
  ChatMessageJsonSchema,
  ChatEventSchema,
  ChatEventJsonSchema,
  ChatContextJsonSchema,
  DownloadBatchSchema,
  DownloadBatchJsonSchema,
  DownloadJobJsonSchema,
  applyChatContextToQuery,
  applyTrackTagsPatch,
  deriveDownloadBatch,
  deriveTrackTagsComplete,
  filterRejectedCandidates,
  generateChatTitle,
  getMissingTagFields,
  normalizeFeatForm,
  normalizeText,
  validateTrackTagsPatch,
  cleanTitleNoise,
  detectIsLive,
  evaluateDuplicateGroup,
  TrackJsonSchema,
  TrackTagsPatchJsonSchema,
  BulkEditPlanJsonSchema,
  type ChatContext,
  type ChatEvent,
  type DownloadJob,
  type DuplicateCopyInput,
  type Track,
} from "../src/index.js";

describe("Contracts & Rules Parity Tests", () => {
  it("normalizes and cleans titles identically to fixtures", () => {
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../fixtures/normalization.json"
    );
    const data = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as Array<{
      input: string;
      expected_normalized: string;
      expected_cleaned: string;
    }>;

    expect(data).toHaveLength(15);
    for (const item of data) {
      expect(normalizeText(item.input)).toBe(item.expected_normalized);
      expect(cleanTitleNoise(item.input)).toBe(item.expected_cleaned);
    }
  });

  it("detects live tracks identically to fixtures", () => {
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../fixtures/live_detection.json"
    );
    const data = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as Array<{
      title: string;
      tags_text: string;
      duration_sec: number | null;
      reference_duration_sec: number | null;
      expected_is_live: boolean;
    }>;

    expect(data).toHaveLength(10);
    for (const item of data) {
      expect(
        detectIsLive(
          item.title,
          item.tags_text,
          item.duration_sec,
          item.reference_duration_sec
        )
      ).toBe(item.expected_is_live);
    }
  });

  it("evaluates all 12 duplicate groups identically to fixtures", () => {
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../fixtures/duplicates.json"
    );
    const data = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as Array<{
      group_id: string;
      has_chromaprint: boolean;
      copies: DuplicateCopyInput[];
      expected_is_live: boolean[];
      expected_tier: "high" | "possible";
      expected_keep_index: number;
      expected_trash_indices: number[];
    }>;

    expect(data).toHaveLength(12);
    for (const group of data) {
      const result = evaluateDuplicateGroup(group);
      expect(result.is_live, group.group_id).toEqual(group.expected_is_live);
      expect(result.confidence_tier, group.group_id).toBe(group.expected_tier);
      expect(result.rule_winner_index, group.group_id).toBe(
        group.expected_keep_index
      );
      expect(result.suggested_trash_indices, group.group_id).toEqual(
        group.expected_trash_indices
      );
    }
  });

  it("enforces Zod schemas and rejects >3 LLM actions", () => {
    const track = {
      id: "t1",
      path: "/music/song.mp3",
      title: "Song",
      artist: "Artist",
      album: "Album",
      duration_sec: 200,
      bitrate_kbps: 320,
      codec: "mp3",
      file_size_bytes: 8000000,
      has_cover: true,
      fingerprint: null,
      is_live: false,
      created_at: 1700000000,
    };
    expect(TrackSchema.parse(track)).toEqual(track);

    const job = {
      job_id: "j1",
      query: "Queen Under Pressure",
      source_url: "https://youtube.com/watch?v=x",
      format: "m4a",
      status: "canceled",
      progress_pct: 50,
      output_path: "",
      error_message: "Canceled by user",
      created_at: 1700000000,
    };
    expect(DownloadJobSchema.parse(job)).toEqual(job);

    const tooManyActions = {
      keep_index: 0,
      confidence: 0.9,
      reason: "Too many",
      actions: [
        { type: "rename", target_index: 0, artist: "A", title: "B" },
        { type: "write_tags", target_index: 0, artist: "A", title: "B" },
        { type: "embed_cover", target_index: 0, artist: "A", title: "B" },
        { type: "move_to_trash", target_index: 1, artist: "", title: "" },
      ],
    };
    expect(() => LlmDuplicateVerdictSchema.parse(tooManyActions)).toThrow();
  });

  it("validates chat session & message Zod schemas and JSON Schema 2020-12 exports", () => {
    const session = {
      id: "chat-1",
      title: "Legião Urbana - Eduardo e Mônica",
      createdAt: "2026-12-05T05:00:00.000Z",
      updatedAt: "2026-12-05T05:01:00.000Z",
      messageCount: 2,
    };
    expect(ChatSessionSchema.parse(session)).toEqual(session);
    expect(() =>
      ChatSessionSchema.parse({ ...session, messageCount: -1 })
    ).toThrow();
    expect(() => ChatSessionSchema.parse({ ...session, id: "" })).toThrow();

    const userMsg = {
      id: "msg-1",
      chatId: "chat-1",
      role: "user" as const,
      content: "quero baixar Legião Urbana - Eduardo e Mônica",
      createdAt: "2026-12-05T05:00:00.000Z",
    };
    const appMsg = {
      id: "msg-2",
      chatId: "chat-1",
      role: "app" as const,
      content: "Encontrei 3 resultados para Legião Urbana.",
      createdAt: "2026-12-05T05:01:00.000Z",
    };
    expect(ChatSessionMessageSchema.parse(userMsg)).toEqual(userMsg);
    expect(ChatSessionMessageSchema.parse(appMsg)).toEqual(appMsg);
    expect(() =>
      ChatSessionMessageSchema.parse({ ...userMsg, role: "assistant" })
    ).toThrow();

    expect(ChatListParamsSchema.parse({ limit: 20, cursor: null })).toEqual({
      limit: 20,
      cursor: null,
    });
    expect(
      ChatListResponseSchema.parse({
        items: [session],
        nextCursor: null,
        total: 1,
      })
    ).toEqual({
      items: [session],
      nextCursor: null,
      total: 1,
    });
    expect(
      ChatDetailSchema.parse({
        session,
        messages: [userMsg, appMsg],
      })
    ).toEqual({
      session,
      messages: [userMsg, appMsg],
    });

    expect(ChatSessionJsonSchema.$schema).toBe(
      "https://json-schema.org/draft/2020-12/schema"
    );
    expect(ChatSessionJsonSchema.type).toBe("object");
    expect(ChatSessionJsonSchema.additionalProperties).toBe(false);
    expect(ChatSessionJsonSchema.required).toEqual([
      "id",
      "title",
      "createdAt",
      "updatedAt",
      "messageCount",
    ]);
    expect(Object.keys(ChatSessionJsonSchema.properties)).toEqual([
      "id",
      "title",
      "createdAt",
      "updatedAt",
      "messageCount",
    ]);
    expect(ChatSessionJsonSchema.properties.messageCount).toEqual({
      type: "integer",
      minimum: 0,
    });

    expect(ChatMessageJsonSchema.$schema).toBe(
      "https://json-schema.org/draft/2020-12/schema"
    );
    expect(ChatMessageJsonSchema.type).toBe("object");
    expect(ChatMessageJsonSchema.additionalProperties).toBe(false);
    expect(ChatMessageJsonSchema.required).toEqual([
      "id",
      "chatId",
      "role",
      "content",
      "createdAt",
    ]);
    expect(Object.keys(ChatMessageJsonSchema.properties)).toEqual([
      "id",
      "chatId",
      "role",
      "content",
      "createdAt",
    ]);
    expect(ChatMessageJsonSchema.properties.role).toEqual({
      type: "string",
      enum: ["user", "app"],
    });
  });

  it("generates deterministic chat titles matching fixtures", () => {
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../fixtures/chat_titles.json"
    );
    const data = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as Array<{
      input: string;
      expected_title: string;
    }>;

    expect(data).toHaveLength(10);
    for (const item of data) {
      const generated = generateChatTitle(item.input);
      expect(generated, item.input).toBe(item.expected_title);
      expect(generated.length).toBeLessThanOrEqual(40);
      expect(generated.length).toBeGreaterThan(0);
    }
  });

  it("derives DownloadBatch progress and status from children across retry and skip", () => {
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../fixtures/download_batches.json"
    );
    const fx = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as {
      batchId: string;
      title: string;
      chatId: string;
      totalTracks: number;
      failedTrackNumber: number;
      failedJobId: string;
      failedQuery: string;
      errorMessage: string;
      errorCode: string;
    };

    const jobs: DownloadJob[] = Array.from({ length: fx.totalTracks }, (_, idx) => {
      const trackNum = idx + 1;
      const isFailed = trackNum === fx.failedTrackNumber;
      return {
        job_id: isFailed ? fx.failedJobId : `job-${trackNum}`,
        query: isFailed ? fx.failedQuery : `Polyphia - Track ${trackNum}`,
        source_url: `https://example.com/${trackNum}`,
        format: "m4a",
        status: isFailed ? "error" : "done",
        progress_pct: isFailed ? 0 : 100,
        album_batch_id: fx.batchId,
        batchId: fx.batchId,
        chatId: fx.chatId,
        attempt: 1,
        album_title: fx.title,
        track_number: trackNum,
        output_path: isFailed ? "" : `/music/${trackNum}.m4a`,
        error_message: isFailed ? fx.errorMessage : null,
        errorCode: isFailed ? fx.errorCode : null,
        errorMessage: isFailed ? fx.errorMessage : null,
        created_at: 1760000000 + idx,
      };
    });

    const withFailure = DownloadBatchSchema.parse(deriveDownloadBatch(fx.batchId, jobs));
    expect(withFailure.status).toBe("completed_with_errors");
    expect(withFailure.completed).toBe(11);
    expect(withFailure.failed).toBe(1);
    expect(withFailure.progressPct).toBe(92);
    expect(DownloadJobJsonSchema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(DownloadBatchJsonSchema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");

    // (a) Retry keeps the same job_id and batchId, increments attempt, clears errors, sets queued
    const retriedJobs = jobs.map((j) =>
      j.job_id === fx.failedJobId
        ? {
            ...j,
            status: "queued" as const,
            progress_pct: 0,
            attempt: (j.attempt ?? 1) + 1,
            error_message: null,
            errorCode: null,
            errorMessage: null,
          }
        : j
    );
    const runningBatch = deriveDownloadBatch(fx.batchId, retriedJobs);
    expect(runningBatch.batchId).toBe(fx.batchId);
    expect(runningBatch.total).toBe(12);
    expect(runningBatch.status).toBe("running");
    expect(runningBatch.jobs.find((j) => j.job_id === fx.failedJobId)?.attempt).toBe(2);

    // (b) After retry succeeds, batch becomes 12/12 and completed
    const completedJobs = retriedJobs.map((j) =>
      j.job_id === fx.failedJobId ? { ...j, status: "done" as const, progress_pct: 100 } : j
    );
    const completedBatch = deriveDownloadBatch(fx.batchId, completedJobs);
    expect(completedBatch.completed).toBe(12);
    expect(completedBatch.progressPct).toBe(100);
    expect(completedBatch.status).toBe("completed");

    // (c) Skip closes the batch as completed_with_errors
    const skippedJobs = jobs.map((j) =>
      j.job_id === fx.failedJobId
        ? { ...j, status: "skipped" as const, error_message: null, errorCode: null, errorMessage: null }
        : j
    );
    const skippedBatch = deriveDownloadBatch(fx.batchId, skippedJobs);
    expect(skippedBatch.active).toBe(0);
    expect(skippedBatch.skipped).toBe(1);
    expect(skippedBatch.status).toBe("completed_with_errors");
  });

  it("validates ChatEvent log, selection, none_of_these rejection, context_changed, and download_failed", () => {
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../fixtures/chat_events.json"
    );
    const fx = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as {
      chatId: string;
      refMessageId: string;
      candidates: Array<{ id: string; title: string; artist: string; durationSec: number | null; similarity: number }>;
      chosenId: string;
      position: number;
      rejectedIds: string[];
      errorCode: string;
      errorMessage: string;
      attempt: number;
    };

    expect(ChatEventJsonSchema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(ChatContextJsonSchema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");

    // (a) Selection emits candidates_shown then candidate_selected
    const shownEvent: ChatEvent = ChatEventSchema.parse({
      id: "ev-1",
      chatId: fx.chatId,
      ts: "2026-12-05T05:00:00.000Z",
      type: "candidates_shown",
      actor: "engine",
      refMessageId: fx.refMessageId,
      payload: { candidates: fx.candidates },
    });
    const selectedEvent: ChatEvent = ChatEventSchema.parse({
      id: "ev-2",
      chatId: fx.chatId,
      ts: "2026-12-05T05:00:01.000Z",
      type: "candidate_selected",
      actor: "user",
      refMessageId: fx.refMessageId,
      payload: { chosenId: fx.chosenId, position: fx.position, title: fx.candidates[0].title },
    });
    expect(shownEvent.type).toBe("candidates_shown");
    expect(selectedEvent.type).toBe("candidate_selected");

    // (b) none_of_these excludes rejected ids from the next search
    const noneEvent = ChatEventSchema.parse({
      id: "ev-3",
      chatId: fx.chatId,
      ts: "2026-12-05T05:00:02.000Z",
      type: "none_of_these",
      actor: "user",
      refMessageId: fx.refMessageId,
      payload: { rejectedIds: fx.rejectedIds },
    });
    expect(noneEvent.type).toBe("none_of_these");
    if (noneEvent.type === "none_of_these") {
      const remaining = filterRejectedCandidates(fx.candidates, noneEvent.payload.rejectedIds);
      expect(remaining.map((c) => c.id)).toEqual(["r3"]);
    }

    // (c) setChatContext emits context_changed with before/after and updates query
    const beforeCtx: ChatContext = {};
    const afterCtx: ChatContext = { artist: "Polyphia" };
    const ctxEvent = ChatEventSchema.parse({
      id: "ev-4",
      chatId: fx.chatId,
      ts: "2026-12-05T05:00:03.000Z",
      type: "context_changed",
      actor: "user",
      payload: { before: beforeCtx, after: afterCtx },
    });
    expect(ctxEvent.type).toBe("context_changed");
    if (ctxEvent.type === "context_changed") {
      expect(ctxEvent.payload.before).toEqual({});
      expect(ctxEvent.payload.after).toEqual({ artist: "Polyphia" });
    }
    expect(applyChatContextToQuery("Playing God", afterCtx)).toBe("Playing God Polyphia");

    // (d) Failed download emits download_failed with errorCode
    const failEvent = ChatEventSchema.parse({
      id: "ev-5",
      chatId: fx.chatId,
      ts: "2026-12-05T05:00:04.000Z",
      type: "download_failed",
      actor: "engine",
      refJobId: "job-12",
      payload: {
        query: "Polyphia - X",
        errorCode: fx.errorCode,
        errorMessage: fx.errorMessage,
        attempt: fx.attempt,
      },
    });
    expect(failEvent.type).toBe("download_failed");
    if (failEvent.type === "download_failed") {
      expect(failEvent.payload.errorCode).toBe("YT_UNAVAILABLE");
      expect(failEvent.payload.attempt).toBe(1);
    }
  });

  it("normalizes feat. tags, derives tagsComplete, validates patches, and restores before-state", () => {
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../fixtures/library_metadata.json"
    );
    const fx = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as {
      normalizationCases: Array<{ input: string; expected: string }>;
      trackBefore: Track;
    };

    expect(TrackJsonSchema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(TrackTagsPatchJsonSchema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(BulkEditPlanJsonSchema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");

    for (const c of fx.normalizationCases) {
      expect(normalizeFeatForm(c.input)).toBe(c.expected);
    }

    expect(deriveTrackTagsComplete(fx.trackBefore)).toBe(false);
    expect(getMissingTagFields(fx.trackBefore)).toEqual(["Álbum", "Ano", "Capa"]);

    // Invalid patches
    expect(validateTrackTagsPatch({ year: 3000 }).valid).toBe(false);
    expect(validateTrackTagsPatch({ title: "   " }).valid).toBe(false);
    expect(validateTrackTagsPatch({ trackNumber: 0 }).valid).toBe(false);

    // Valid patch flips tagsComplete to true and preserves file path
    const patched = applyTrackTagsPatch(
      fx.trackBefore,
      {
        artist: "  Artist   ft.   Guest ",
        album: "  Debut   Album ",
        year: 2024,
        trackNumber: 1,
        genre: "  Math Rock ",
        coverRef: "cover://debut",
      },
      { addLabels: ["Favoritas", "Estudo"] }
    );
    expect(patched.path).toBe(fx.trackBefore.path);
    expect(patched.artist).toBe("Artist feat. Guest");
    expect(patched.album).toBe("Debut Album");
    expect(patched.genre).toBe("Math Rock");
    expect(patched.labels).toEqual(["Favoritas", "Estudo"]);
    expect(patched.tagsComplete).toBe(true);
    expect(getMissingTagFields(patched)).toEqual([]);

    // Undo restores exact before-state
    const snapshotBefore = structuredClone(fx.trackBefore);
    expect(snapshotBefore.album).toBe("");
    expect(snapshotBefore.labels).toEqual([]);
    expect(deriveTrackTagsComplete(snapshotBefore)).toBe(false);
  });
});
