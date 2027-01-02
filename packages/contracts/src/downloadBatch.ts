import { z } from "zod";
import { DownloadJobSchema, ReviewReasonSchema, type DownloadJob } from "./schemas.js";

export const DownloadBatchStatusSchema = z.enum([
  "running",
  "needs_review",
  "completed_with_errors",
  "completed",
]);
export type DownloadBatchStatus = z.infer<typeof DownloadBatchStatusSchema>;

export const DownloadBatchSchema = z.object({
  batchId: z.string(),
  title: z.string(),
  chatId: z.string().nullable().optional(),
  status: DownloadBatchStatusSchema,
  total: z.number().int().min(0),
  completed: z.number().int().min(0),
  failed: z.number().int().min(0),
  needsReviewCount: z.number().int().min(0),
  needsReview: z.number().int().min(0).optional(),
  skipped: z.number().int().min(0),
  interrupted: z.number().int().min(0).optional(),
  active: z.number().int().min(0),
  inProgress: z.number().int().min(0).optional(),
  queued: z.number().int().min(0).optional(),
  progressPct: z.number().min(0).max(100),
  jobs: z.array(DownloadJobSchema),
});
export type DownloadBatch = z.infer<typeof DownloadBatchSchema>;

export const DownloadJobJsonSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "DownloadJob",
  type: "object",
  required: ["job_id", "query", "source_url", "format", "status", "progress_pct", "output_path", "error_message", "created_at"],
  properties: {
    job_id: { type: "string" },
    query: { type: "string" },
    source_url: { type: "string" },
    format: { type: "string", enum: ["m4a", "opus", "mp3"] },
    status: {
      type: "string",
      enum: [
        "queued",
        "resolving",
        "downloading",
        "converting",
        "tagging",
        "indexing",
        "done",
        "error",
        "failed",
        "interrupted",
        "needs_review",
        "canceled",
        "skipped",
      ],
    },
    progress_pct: { type: "number", minimum: 0, maximum: 100 },
    batchId: { type: ["string", "null"] },
    album_batch_id: { type: ["string", "null"] },
    chatId: { type: ["string", "null"] },
    attempt: { type: "integer", minimum: 1 },
    reviewReason: {
      type: ["string", "null"],
      enum: [...ReviewReasonSchema.options, null],
    },
    reviewMessage: { type: ["string", "null"] },
    existingTrackId: { type: ["string", "null"] },
    trackId: { type: ["string", "null"] },
    replace_track_id: { type: ["string", "null"] },
    replaceTrackId: { type: ["string", "null"] },
    coverRef: { type: ["string", "null"] },
    staleCandidates: { type: "boolean" },
    output_path: { type: "string" },
    error_message: { type: ["string", "null"] },
    errorCode: { type: ["string", "null"] },
    errorMessage: { type: ["string", "null"] },
    created_at: { type: ["integer", "string"] },
  },
} as const;

export const DownloadBatchJsonSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "DownloadBatch",
  type: "object",
  required: [
    "batchId",
    "title",
    "status",
    "total",
    "completed",
    "failed",
    "needsReviewCount",
    "skipped",
    "active",
    "progressPct",
    "jobs",
  ],
  properties: {
    batchId: { type: "string" },
    title: { type: "string" },
    chatId: { type: ["string", "null"] },
    status: {
      type: "string",
      enum: ["running", "needs_review", "completed_with_errors", "completed"],
    },
    total: { type: "integer", minimum: 0 },
    completed: { type: "integer", minimum: 0 },
    failed: { type: "integer", minimum: 0 },
    needsReviewCount: { type: "integer", minimum: 0 },
    needsReview: { type: "integer", minimum: 0 },
    skipped: { type: "integer", minimum: 0 },
    interrupted: { type: "integer", minimum: 0 },
    active: { type: "integer", minimum: 0 },
    inProgress: { type: "integer", minimum: 0 },
    queued: { type: "integer", minimum: 0 },
    progressPct: { type: "number", minimum: 0, maximum: 100 },
    jobs: { type: "array", items: DownloadJobJsonSchema },
  },
} as const;

const ACTIVE_STATUSES = new Set<string>([
  "queued",
  "resolving",
  "downloading",
  "converting",
  "tagging",
  "indexing",
  "retrying",
  "started",
  "running",
]);

const COMPLETED_STATUSES = new Set<string>(["done", "completed"]);
const FAILED_STATUSES = new Set<string>(["error", "failed"]);
const SKIPPED_STATUSES = new Set<string>(["skipped", "canceled"]);

export function getJobBatchId(job: Pick<DownloadJob, "batchId" | "album_batch_id">): string | null {
  return job.batchId ?? job.album_batch_id ?? null;
}

export function getJobErrorMessage(job: Pick<DownloadJob, "errorMessage" | "error_message">): string | null {
  return job.errorMessage ?? job.error_message ?? null;
}

export function deriveDownloadBatch(batchId: string, jobs: DownloadJob[]): DownloadBatch {
  const children = jobs.filter((j) => getJobBatchId(j) === batchId);
  const total = children.length;
  const completed = children.filter((j) => COMPLETED_STATUSES.has(j.status)).length;
  const failed = children.filter((j) => FAILED_STATUSES.has(j.status)).length;
  const needsReviewCount = children.filter((j) => j.status === "needs_review").length;
  const skipped = children.filter((j) => SKIPPED_STATUSES.has(j.status)).length;
  const interrupted = children.filter((j) => j.status === "interrupted").length;
  const active = children.filter((j) => ACTIVE_STATUSES.has(j.status)).length;
  const queued = children.filter((j) => j.status === "queued").length;
  const inProgress = Math.max(0, active - queued);

  let status: DownloadBatchStatus = "running";
  if (total === 0 || active > 0) {
    status = "running";
  } else if (needsReviewCount > 0) {
    status = "needs_review";
  } else if (failed > 0 || interrupted > 0) {
    status = "completed_with_errors";
  } else if (completed + skipped === total) {
    status = "completed";
  }

  const totalProgress = children.reduce((sum, j) => {
    if (COMPLETED_STATUSES.has(j.status)) {
      return sum + 100;
    }
    if (ACTIVE_STATUSES.has(j.status)) {
      const pct = typeof j.progress === "number" ? j.progress : Number(j.progress_pct) || 0;
      return sum + Math.max(0, Math.min(100, pct));
    }
    return sum;
  }, 0);
  const progressPct = total === 0 ? 0 : Math.min(100, Math.round(totalProgress / total));
  const title = children[0]?.album_title || "Lote de álbum";
  const chatId = children.find((j) => j.chatId)?.chatId ?? null;

  return {
    batchId,
    title,
    chatId,
    status,
    total,
    completed,
    failed,
    needsReviewCount,
    needsReview: needsReviewCount,
    skipped,
    interrupted,
    active,
    inProgress,
    queued,
    progressPct,
    jobs: children,
  };
}
