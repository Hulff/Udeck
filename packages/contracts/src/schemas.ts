import { z } from "zod";

export const TrackSchema = z.object({
  id: z.string(),
  path: z.string(),
  title: z.string(),
  artist: z.string(),
  album: z.string(),
  album_artist: z.string().optional(),
  albumArtist: z.string().optional(),
  track_number: z.number().int().nullable().optional(),
  trackNumber: z.number().int().nullable().optional(),
  disc_number: z.number().int().nullable().optional(),
  discNumber: z.number().int().nullable().optional(),
  year: z.number().int().nullable().optional(),
  genre: z.string().optional(),
  labels: z.array(z.string()).optional(),
  tagsComplete: z.boolean().optional(),
  coverRef: z.string().nullable().optional(),
  duration_sec: z.number(),
  bitrate_kbps: z.number(),
  codec: z.string(),
  file_size_bytes: z.number(),
  has_cover: z.boolean(),
  fingerprint: z.string().nullable(),
  is_live: z.boolean(),
  status: z.enum(["present", "missing"]).optional(),
  created_at: z.union([z.number().int(), z.string()]),
});
export type Track = z.infer<typeof TrackSchema>;

export const DownloadStatusSchema = z.enum([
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
]);
export type DownloadStatus = z.infer<typeof DownloadStatusSchema>;

export const DownloadFormatSchema = z.enum(["m4a", "opus", "mp3"]);
export type DownloadFormat = z.infer<typeof DownloadFormatSchema>;

export const ReviewReasonSchema = z.enum([
  "no_confident_match",
  "ambiguous",
  "already_in_library",
  "duration_mismatch",
]);
export type ReviewReason = z.infer<typeof ReviewReasonSchema>;

export const ReviewActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("pick"), candidateId: z.string().min(1) }).strict(),
  z.object({ type: z.literal("none_of_these") }).strict(),
  z.object({ type: z.literal("refine"), query: z.string().min(1) }).strict(),
  z.object({ type: z.literal("retry") }).strict(),
  z.object({ type: z.literal("skip") }).strict(),
  z.object({ type: z.literal("keep_existing") }).strict(),
  z.object({ type: z.literal("download_anyway") }).strict(),
]);
export type ReviewAction = z.infer<typeof ReviewActionSchema>;

export const SearchResultSchema = z.object({
  id: z.string(),
  candidate_id: z.string().optional(),
  title: z.string(),
  channel: z.string(),
  duration_sec: z.number().nullable(),
  url: z.string(),
  thumbnail_url: z.string().nullable().optional(),
  coverRef: z.string().nullable().optional(),
  similar_in_library: z.boolean(),
  similar_track_title: z.string().nullable(),
  is_topic: z.boolean().optional(),
});
export type SearchResult = z.infer<typeof SearchResultSchema>;

export const CandidateEmbedResponseSchema = z.object({
  embed_url: z.string().url(),
});
export type CandidateEmbedResponse = z.infer<typeof CandidateEmbedResponseSchema>;

export const ReviewCandidateSchema = z.object({
  id: z.string(),
  title: z.string(),
  channel: z.string().optional(),
  artist: z.string().optional(),
  duration_sec: z.number().nullable().optional(),
  durationSec: z.number().nullable().optional(),
  url: z.string().optional(),
  thumbnail_url: z.string().nullable().optional(),
  coverRef: z.string().nullable().optional(),
  similar_in_library: z.boolean().optional(),
  similar_track_title: z.string().nullable().optional(),
  similarity: z.number().min(0).max(1).optional(),
  score: z.number().optional(),
});
export type ReviewCandidate = z.infer<typeof ReviewCandidateSchema>;

export const DownloadRequestSchema = z.object({
  query: z.string(),
  source_url: z.string(),
  format: DownloadFormatSchema.default("m4a"),
  artist: z.string().optional(),
  title: z.string().optional(),
  chat_id: z.string().nullable().optional(),
  replace_track_id: z.string().nullable().optional(),
  replaceTrackId: z.string().nullable().optional(),
});
export type DownloadRequest = z.infer<typeof DownloadRequestSchema>;

export const DownloadJobSchema = z.object({
  job_id: z.string(),
  query: z.string(),
  source_url: z.string(),
  format: DownloadFormatSchema,
  status: DownloadStatusSchema,
  stage: z.string().optional(),
  stage_detail: z.string().nullable().optional(),
  stageDetail: z.string().nullable().optional(),
  progress_pct: z.number().min(0).max(100),
  progress: z.number().min(0).max(100).nullable().optional(),
  speed: z.number().nullable().optional(),
  eta: z.number().nullable().optional(),
  downloaded_bytes: z.number().nullable().optional(),
  total_bytes: z.number().nullable().optional(),
  log_tail: z.array(z.string()).optional(),
  album_batch_id: z.string().nullable().optional(),
  batchId: z.string().nullable().optional(),
  chatId: z.string().nullable().optional(),
  attempt: z.number().int().min(1).optional(),
  album_title: z.string().nullable().optional(),
  album_artist: z.string().nullable().optional(),
  track_number: z.number().int().nullable().optional(),
  disc_number: z.number().int().nullable().optional(),
  year: z.number().int().nullable().optional(),
  musicbrainz_release_group_id: z.string().nullable().optional(),
  musicbrainz_release_id: z.string().nullable().optional(),
  musicbrainz_recording_id: z.string().nullable().optional(),
  musicbrainz_duration_ms: z.number().int().nullable().optional(),
  musicbrainz_duration_sec: z.number().int().nullable().optional(),
  musicbrainz_duration_match: z.boolean().nullable().optional(),
  needs_review_candidates: z
    .array(z.union([SearchResultSchema, ReviewCandidateSchema]))
    .nullable()
    .optional(),
  reviewReason: ReviewReasonSchema.nullable().optional(),
  reviewMessage: z.string().nullable().optional(),
  existingTrackId: z.string().nullable().optional(),
  trackId: z.string().nullable().optional(),
  replace_track_id: z.string().nullable().optional(),
  replaceTrackId: z.string().nullable().optional(),
  coverRef: z.string().nullable().optional(),
  staleCandidates: z.boolean().optional(),
  output_path: z.string(),
  cover_warning: z.string().nullable().optional(),
  error_message: z.string().nullable(),
  errorCode: z.string().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  created_at: z.union([z.number().int(), z.string()]),
});
export type DownloadJob = z.infer<typeof DownloadJobSchema>;

export const DuplicateActionTypeSchema = z.enum([
  "rename",
  "write_tags",
  "embed_cover",
  "move_to_trash",
]);
export type DuplicateActionType = z.infer<typeof DuplicateActionTypeSchema>;

export const DuplicateActionSchema = z.object({
  type: DuplicateActionTypeSchema,
  target_index: z.number().int().min(0).max(9),
  artist: z.string(),
  title: z.string(),
});
export type DuplicateAction = z.infer<typeof DuplicateActionSchema>;

export const DuplicateVerdictSchema = z.object({
  keep_index: z.number().int().min(0).max(9),
  confidence: z.number().min(0).max(1),
  reason: z.string(),
  actions: z.array(DuplicateActionSchema).max(3),
});
export type DuplicateVerdict = z.infer<typeof DuplicateVerdictSchema>;

export const DuplicateCopySchema = z.object({
  index: z.number().int(),
  track_id: z.string().nullable(),
  title: z.string(),
  artist: z.string(),
  album: z.string(),
  album_artist: z.string().optional(),
  albumArtist: z.string().optional(),
  track_number: z.number().int().nullable().optional(),
  trackNumber: z.number().int().nullable().optional(),
  disc_number: z.number().int().nullable().optional(),
  year: z.number().int().nullable().optional(),
  genre: z.string().optional(),
  labels: z.array(z.string()).optional(),
  tagsComplete: z.boolean().optional(),
  coverRef: z.string().nullable().optional(),
  duration_sec: z.number(),
  bitrate_kbps: z.number(),
  codec: z.string(),
  source_bitrate_kbps: z.number().nullable(),
  file_size_bytes: z.number(),
  has_cover: z.boolean(),
  has_complete_tags: z.boolean(),
  fingerprint_match: z.boolean(),
  is_live: z.boolean(),
});
export type DuplicateCopy = z.infer<typeof DuplicateCopySchema>;

export const DuplicateGroupSchema = z.object({
  group_id: z.string(),
  confidence_tier: z.enum(["high", "possible"]),
  signals: z.array(z.string()),
  copies: z.array(DuplicateCopySchema),
  rule_winner_id: z.string().nullable(),
  rule_winner_index: z.number().int(),
  suggested_trash_indices: z.array(z.number().int()),
  verdict: DuplicateVerdictSchema,
});
export type DuplicateGroup = z.infer<typeof DuplicateGroupSchema>;

export const ActivityActionSchema = z.enum([
  "download",
  "move_to_trash",
  "rename",
  "write_tags",
  "embed_cover",
  "cleanup",
  "cross_volume_copy",
  "cross_volume_delete",
]);
export type ActivityAction = z.infer<typeof ActivityActionSchema>;

export const ActivityLogEntrySchema = z.object({
  id: z.string(),
  action: ActivityActionSchema,
  targets: z.array(z.string()),
  before_state: z.record(z.unknown()),
  created_at: z.union([z.number().int(), z.string()]),
  expires_at: z.union([z.number().int(), z.string()]),
  undone: z.boolean(),
});
export type ActivityLogEntry = z.infer<typeof ActivityLogEntrySchema>;

export const AskIntentSchema = z.enum([
  "search",
  "download_result",
  "retry_query",
  "review_dupes",
  "library_query",
  "cleanup",
  "undo",
  "cancel",
  "retry_job",
  "unknown",
]);
export type AskIntent = z.infer<typeof AskIntentSchema>;

export const ChatFilterSchema = z.object({
  field: z.enum(["none", "bitrate_kbps", "codec", "created_days", "is_live"]),
  op: z.enum(["none", "lt", "lte", "eq", "gt"]),
  value: z.string(),
});
export type ChatFilter = z.infer<typeof ChatFilterSchema>;

export const AskRouteResultSchema = z.object({
  intent: AskIntentSchema,
  confidence: z.number().min(0).max(1),
  query: z.string(),
  result_index: z.union([
    z.literal(-1),
    z.literal(0),
    z.literal(1),
    z.literal(2),
  ]),
  filter: ChatFilterSchema,
  clarification: z.string(),
  used_llm: z.boolean(),
});
export type AskRouteResult = z.infer<typeof AskRouteResultSchema>;

export const PlanCardSchema = z.object({
  plan_id: z.string(),
  kind: z.enum(["download", "cleanup", "duplicates_apply", "move_to_trash", "embed_covers"]),
  title: z.string(),
  items: z.array(z.string()),
  expires_at: z.union([z.number().int(), z.string()]),
});
export type PlanCard = z.infer<typeof PlanCardSchema>;

export const CommandStepLogSchema = z.object({
  command: z.string(),
  output_lines: z.array(z.string()),
  exit_code: z.number().int(),
});
export type CommandStepLog = z.infer<typeof CommandStepLogSchema>;

export const IntentEngineModeSchema = z.enum(["quick", "hybrid", "llm"]);
export type IntentEngineMode = z.infer<typeof IntentEngineModeSchema>;

export const ModelStatusSchema = z.object({
  installed: z.boolean(),
  loaded: z.boolean(),
  model_name: z.string(),
  gguf_size_mb: z.number(),
  ram_guard_multiplier: z.number().default(2.0),
  required_free_ram_mb: z.number(),
  free_ram_mb: z.number(),
  can_load: z.boolean(),
  target_ctx: z.literal(1024),
  download_progress_pct: z.number().nullable(),
  intent_llm_enabled: z.boolean().optional(),
  intent_mode: IntentEngineModeSchema.optional(),
  llama_server_available: z.boolean().optional(),
  server_running: z.boolean().optional(),
  download_state: z.enum(["idle", "downloading", "verifying", "error"]).optional(),
  download_error: z.string().nullable().optional(),
});
export type ModelStatus = z.infer<typeof ModelStatusSchema>;

export const IntentModeSchema = z.enum(["track", "album", "latest"]);
export type IntentMode = z.infer<typeof IntentModeSchema>;

export const IntentSlotsSchema = z.object({
  track: z.string().nullable().optional(),
  tracks: z.array(z.string()).nullable().optional(),
  album: z.string().nullable().optional(),
  artist: z.string().nullable().optional(),
  count: z.number().int().nullable().optional(),
  kind: z.enum(["tracks", "release", "albums"]).nullable().optional(),
  include: z.array(z.number().int()).nullable().optional(),
  exclude: z.array(z.number().int()).nullable().optional(),
  range: z.tuple([z.number().int(), z.number().int()]).nullable().optional(),
});
export type IntentSlots = z.infer<typeof IntentSlotsSchema>;

export const ClarificationOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  intent: z.enum(["search_track", "download_tracks", "download_album", "download_latest"]),
  query: z.string().nullable().optional(),
  tracks: z.array(z.string()).nullable().optional(),
  artist: z.string().nullable().optional(),
  album: z.string().nullable().optional(),
  kind: z.enum(["tracks", "release", "albums"]).nullable().optional(),
  count: z.number().int().nullable().optional(),
});
export type ClarificationOption = z.infer<typeof ClarificationOptionSchema>;

export const LatestKindClarificationOptionSchema = z.discriminatedUnion("kind", [
  z.object({
    id: z.literal("latest_tracks"),
    label: z.literal("Músicas"),
    intent: z.literal("download_latest"),
    query: z.null(),
    tracks: z.null(),
    artist: z.string().nullable(),
    album: z.null(),
    kind: z.literal("tracks"),
    count: z.number().int().positive(),
  }).strict(),
  z.object({
    id: z.literal("latest_albums"),
    label: z.literal("Álbum"),
    intent: z.literal("download_latest"),
    query: z.null(),
    tracks: z.null(),
    artist: z.string().nullable(),
    album: z.null(),
    kind: z.literal("albums"),
    count: z.number().int().positive(),
  }).strict(),
]);
export type LatestKindClarificationOption = z.infer<typeof LatestKindClarificationOptionSchema>;

export const IntentExplainedEventSchema = z.object({
  type: z.literal("intent_explained"),
  payload: z.object({
    source: z.enum(["rules", "local_model"]),
    sentences: z.array(z.string().min(1)).min(1),
  }).strict(),
}).strict();
export type IntentExplainedEvent = z.infer<typeof IntentExplainedEventSchema>;

export const IntentProposalSchema = z.object({
  intent: z.enum(["search_track", "download_tracks", "download_album", "download_latest", "edit_selection", "other"]),
  slots: IntentSlotsSchema,
  source: z.enum(["mode", "rules", "llm", "default"]),
  mode: IntentModeSchema.nullable().optional(),
  inferred_slots: z.array(z.string()).default([]),
  needs_choice: z.array(z.string()).default([]),
  clarification: z.string().nullable().optional(),
  clarification_type: z.enum(["latest_kind"]).nullable().optional(),
  clarification_options: z.array(ClarificationOptionSchema).default([]),
  fallback_notice: z.string().nullable().optional(),
  catalog_artist_match: z.string().nullable().optional(),
  fallback_source: z.enum(["youtube_top3"]).nullable().optional(),
  fallback_candidates: z.array(SearchResultSchema).nullable().optional(),
  reasoning: z.string().nullable().optional(),
  reasoning_duration_ms: z.number().int().nullable().optional(),
  diagnostic_id: z.string().optional(),
  explanation_event: IntentExplainedEventSchema.optional(),
}).superRefine((proposal, ctx) => {
  if (proposal.clarification_type !== "latest_kind") return;
  if (proposal.intent !== "download_latest" || proposal.slots.kind != null || !proposal.clarification) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "latest_kind requires an ambiguous download_latest proposal" });
    return;
  }
  if (proposal.clarification_options.length !== 2) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "latest_kind requires exactly two options" });
    return;
  }
  const parsed = proposal.clarification_options.map((option) => LatestKindClarificationOptionSchema.safeParse(option));
  if (parsed.some((result) => !result.success)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "latest_kind options must be the exact Músicas and Álbum payloads" });
    return;
  }
  const values = parsed.map((result) => result.success ? result.data : null);
  if (
    values[0]?.id !== "latest_tracks" ||
    values[1]?.id !== "latest_albums" ||
    values.some((option) => option?.artist !== (proposal.slots.artist ?? null) || option?.count !== (proposal.slots.count ?? null))
  ) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "latest_kind options must preserve the proposal artist and count in tracks/albums order" });
  }
});
export type IntentProposal = z.infer<typeof IntentProposalSchema>;

export const AlbumCandidateSchema = z.object({
  id: z.string(),
  title: z.string(),
  artist: z.string(),
  year: z.number().int().nullable(),
  first_release_date: z.string().nullable().optional(),
  primary_type: z.string(),
  secondary_types: z.array(z.string()),
  score: z.number(),
  title_similarity: z.number().optional(),
  cover_url: z.string().nullable().optional(),
});
export type AlbumCandidate = z.infer<typeof AlbumCandidateSchema>;

export const AlbumSearchResponseSchema = z.object({
  query: z.object({ album: z.string(), artist: z.string().nullable() }),
  candidates: z.array(AlbumCandidateSchema),
  other_candidates: z.array(AlbumCandidateSchema).default([]),
  artists: z.array(z.string()),
  can_auto_pick: z.boolean().optional(),
  cached: z.boolean(),
  suggested_query: z.string().nullable().optional(),
  partial: z.boolean().optional(),
  timed_out: z.boolean().optional(),
});
export type AlbumSearchResponse = z.infer<typeof AlbumSearchResponseSchema>;

export const AlbumEditionSchema = z.object({
  release_id: z.string(),
  title: z.string(),
  status: z.string(),
  date: z.string(),
  year: z.number().int().nullable(),
  country: z.string(),
  disambiguation: z.string(),
  edition_label: z.string(),
  is_standard: z.boolean(),
});
export type AlbumEdition = z.infer<typeof AlbumEditionSchema>;

export const AlbumTrackItemSchema = z.object({
  position: z.number().int(),
  track_number: z.number().int(),
  disc: z.number().int(),
  title: z.string(),
  artist: z.string(),
  duration_ms: z.number().nullable(),
  recording_id: z.string().nullable().optional(),
  release_group_id: z.string().nullable().optional(),
  release_id: z.string().nullable().optional(),
  is_bonus: z.boolean().default(false),
  is_extra: z.boolean().default(false),
  in_library: z.boolean().optional(),
  selected: z.boolean().optional(),
  album_title: z.string().optional(),
  year: z.number().int().nullable().optional(),
  release_date: z.string().nullable().optional(),
  date_precision: z.string().optional(),
  match_status: z.enum(["found", "not_found", "error", "low_confidence"]).optional(),
  search_error: z.string().nullable().optional(),
});
export type AlbumTrackItem = z.infer<typeof AlbumTrackItemSchema>;

export const AlbumTracksResponseSchema = z.object({
  release_group_id: z.string(),
  release_id: z.string(),
  title: z.string(),
  artist: z.string(),
  year: z.number().int().nullable(),
  primary_type: z.string(),
  secondary_types: z.array(z.string()),
  editions: z.array(AlbumEditionSchema),
  tracks: z.array(AlbumTrackItemSchema),
  total_duration_ms: z.number(),
  cached: z.boolean(),
});
export type AlbumTracksResponse = z.infer<typeof AlbumTracksResponseSchema>;

export const ArtistCandidateSchema = z.object({
  id: z.string(),
  name: z.string(),
  country: z.string().nullable(),
  begin_year: z.number().int().nullable(),
  disambiguation: z.string().nullable().optional(),
  score: z.number().optional(),
});
export type ArtistCandidate = z.infer<typeof ArtistCandidateSchema>;

export const ArtistSearchResponseSchema = z.object({
  query: z.string(),
  artists: z.array(ArtistCandidateSchema),
  fuzzy_fallback: z.boolean().optional(),
  cached: z.boolean(),
});
export type ArtistSearchResponse = z.infer<typeof ArtistSearchResponseSchema>;

export const ArtistLatestResponseSchema = z.object({
  artist: ArtistCandidateSchema,
  kind: z.enum(["release", "tracks", "albums"]),
  count: z.number().int(),
  title: z.string(),
  releases_considered: z.array(z.object({
    release_group_id: z.string(),
    release_id: z.string(),
    title: z.string(),
    release_date: z.string().nullable(),
    date_precision: z.string(),
    year_only: z.boolean(),
  })),
  tracks: z.array(AlbumTrackItemSchema),
  albums: z.array(AlbumCandidateSchema).optional(),
  total_duration_ms: z.number(),
  catalog_note: z.string(),
  youtube_fallback_query: z.string(),
  cached: z.boolean(),
});
export type ArtistLatestResponse = z.infer<typeof ArtistLatestResponseSchema>;

export const AlbumPlanRequestSchema = z.object({
  release_group_id: z.string().optional(),
  release_id: z.string().optional(),
  title: z.string().optional(),
  artist: z.string().optional(),
  year: z.number().int().nullable().optional(),
  include: z.array(z.number().int()).optional(),
  exclude: z.array(z.number().int()).optional(),
  range: z.tuple([z.number().int(), z.number().int()]).optional(),
  tracks: z.array(AlbumTrackItemSchema).optional(),
  audio_format: DownloadFormatSchema.optional(),
  allow_live: z.boolean().optional(),
});
export type AlbumPlanRequest = z.infer<typeof AlbumPlanRequestSchema>;

export const AlbumSourceCandidateSchema = z.object({
  source_id: z.string(),
  title: z.string(),
  artist: z.string(),
  url: z.string().optional(),
  score: z.number(),
  duration_ms: z.number().nullable().optional(),
});
export type AlbumSourceCandidate = z.infer<typeof AlbumSourceCandidateSchema>;

export const AlbumPlannedTrackSchema = AlbumTrackItemSchema.extend({
  found: z.boolean(),
  selected_source: AlbumSourceCandidateSchema.nullable(),
  alternatives: z.array(AlbumSourceCandidateSchema),
});
export type AlbumPlannedTrack = z.infer<typeof AlbumPlannedTrackSchema>;

export const AlbumPlanResponseSchema = z.object({
  plan_id: z.string(),
  expires_at: z.union([z.number().int(), z.string()]),
  release_group_id: z.string().nullable(),
  release_id: z.string().nullable(),
  title: z.string(),
  artist: z.string(),
  year: z.number().int().nullable(),
  allow_live: z.boolean(),
  audio_format: DownloadFormatSchema,
  tracks: z.array(AlbumPlannedTrackSchema),
  selected_count: z.number().int(),
  total_count: z.number().int(),
  failed_count: z.number().int().optional(),
  selected_duration_ms: z.number(),
});
export type AlbumPlanResponse = z.infer<typeof AlbumPlanResponseSchema>;

export const AlbumConfirmResponseSchema = z.object({
  album_batch_id: z.string(),
  album_title: z.string(),
  artist: z.string(),
  total_tracks: z.number().int(),
  jobs: z.array(DownloadJobSchema),
});
export type AlbumConfirmResponse = z.infer<typeof AlbumConfirmResponseSchema>;

export const TrackBatchPlanItemSchema = z.object({
  position: z.number().int(),
  title: z.string(),
  artist: z.string(),
  query: z.string(),
  selected: z.boolean().default(true),
  already_in_library: z.boolean().default(false),
});
export type TrackBatchPlanItem = z.infer<typeof TrackBatchPlanItemSchema>;

export const TrackBatchPlanResponseSchema = z.object({
  plan_id: z.string(),
  kind: z.literal("track_batch"),
  title: z.string(),
  expires_at: z.union([z.number().int(), z.string()]).optional(),
  items: z.array(TrackBatchPlanItemSchema),
});
export type TrackBatchPlanResponse = z.infer<typeof TrackBatchPlanResponseSchema>;

export const TrackBatchConfirmResponseSchema = z.object({
  batch_id: z.string(),
  album_batch_id: z.string().optional(),
  title: z.string().optional(),
  total_tracks: z.number().int().optional(),
  jobs: z.array(DownloadJobSchema),
});
export type TrackBatchConfirmResponse = z.infer<typeof TrackBatchConfirmResponseSchema>;
