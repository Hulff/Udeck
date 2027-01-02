import {
  applyChatContextToQuery,
  applyTrackTagsPatch,
  ChatEventSchema,
  cleanTitleNoise,
  DEFAULT_CHAT_TITLE,
  deriveTrackTagsComplete,
  filterAndSortLibraryTrackIds,
  filterAndSortLibraryTracks,
  trackHasCompleteTags,
  filterRejectedCandidates,
  generateChatTitle,
  isLoopbackHost,
  mapLibraryRelToMpdUri,
  MAX_CHAT_SESSIONS,
  MpdSettingsPatchSchema,
  normalizeText,
  ReviewActionSchema,
  stripCommandWords,
  validateTrackTagsPatch,
  type ActivityLogEntry,
  type AlbumCandidate,
  type AlbumConfirmResponse,
  type AlbumPlanResponse,
  type AlbumPlanRequest,
  type AlbumSearchResponse,
  type AlbumTrackItem,
  type AlbumTracksResponse,
  type ArtistLatestResponse,
  type ArtistSearchResponse,
  type BulkEditPlan,
  type ChatContext,
  type ChatDetail,
  type ChatEvent,
  type ChatEventsResponse,
  type ChatListResponse,
  type ChatSession,
  type ChatSessionMessage,
  type ChatStateResponse,
  type ChatThread,
  type DownloadFormat,
  type DownloadJob,
  type DuplicateAction,
  type DuplicateGroup,
  type EnqueueMode,
  type IntentEngineMode,
  type IntentMode,
  type IntentProposal,
  type LibraryFilters,
  type LibraryQueryResult,
  type MetadataSuggestField,
  type MusicBrainzMetadataSuggestion,
  type ModelStatus,
  type MpdConnectionTestResult,
  type MpdSettings,
  type MpdSettingsPatch,
  type PersistedChatMessage,
  type PlanCard,
  type PlaybackEngine,
  type PlayerOptionsPatch,
  type PlayerState,
  type QueueItem,
  type ReviewAction,
  type ReviewCandidate,
  type ReviewReason,
  type SearchResult,
  type Track,
  type TrackBatchPlanItem,
  type TrackBatchPlanResponse,
  type TrackTagsPatch,
  type UdeckEngine,
  type YtdlpCookiesStatus,
} from "@udeck/contracts";
import {
  getInstalledAppVersionFallback,
  mergeOfflineReleaseNotes,
  type AppUpdateCheckResult,
  type AppUpdateInstallResult,
  type AppUpdateProgress,
  type AppUpdateSettings,
  type AvailableAppUpdate,
} from "./lib/updaterNotes";

export interface CoverBackfillIssue {
  track_id: string;
  title: string;
  reason: string;
}

export interface CoverBackfillResult {
  activity_id?: string | null;
  updated: number;
  skipped_no_source: CoverBackfillIssue[];
  failed: CoverBackfillIssue[];
  total: number;
}

export interface MusicFolderStatus {
  configured: boolean;
  valid: boolean;
  path: string | null;
  suggestedPath: string | null;
  isSaf: boolean;
  reason: string | null;
  message: string | null;
}

/** Contract-shaped mock implementation for the desktop prototype flows. */
export type PrototypeEngine = Pick<UdeckEngine,
  "startDownload" | "cancelDownload" | "retryDownload" | "retryJob" | "retryFailed" | "skipJob" | "subscribeDownloads" | "listLibrary" | "queryLibrary" | "listDuplicates" | "listActivity" |
  "undoActivity" | "clearActivity" | "planDuplicatesApply" | "applyDuplicatesPlan" | "getModelStatus" | "startModelDownload" | "cancelModelDownload" | "deleteModel" | "unloadModel" | "updateYtdlp" |
  "listChats" | "createChat" | "getChat" | "renameChat" | "deleteChat" | "listChatEvents" | "setChatContext" |
  "updateTrackTags" | "suggestMusicBrainzMetadata" | "bulkUpdateTags" | "listLabels" | "suggestMetadata"
> & {
  getCapabilities?: UdeckEngine["getCapabilities"];
  getBatteryOptimizationStatus?: UdeckEngine["getBatteryOptimizationStatus"];
  openBatterySettings?: UdeckEngine["openBatterySettings"];
  queryLibraryTrackIds?: UdeckEngine["queryLibraryTrackIds"];
  getIncompleteTagsCount?: UdeckEngine["getIncompleteTagsCount"];
  getTracksByIds?: UdeckEngine["getTracksByIds"];
  getYtdlpVersion?: UdeckEngine["getYtdlpVersion"];
  getYtdlpCookiesStatus?: UdeckEngine["getYtdlpCookiesStatus"];
  saveYtdlpCookies?: UdeckEngine["saveYtdlpCookies"];
  clearYtdlpCookies?: UdeckEngine["clearYtdlpCookies"];
  pickYtdlpCookiesFile?: UdeckEngine["pickYtdlpCookiesFile"];
  connectYoutubeCookies?: UdeckEngine["connectYoutubeCookies"];
  testYtdlpCookies?: UdeckEngine["testYtdlpCookies"];
  getMusicFolder?(): Promise<string | null>;
  pickMusicFolder?(path?: string): Promise<string | null>;
  getMusicFolderStatus?(): Promise<MusicFolderStatus>;
  confirmMusicFolder?(path?: string | null): Promise<MusicFolderStatus>;
  resolveReview?: UdeckEngine["resolveReview"];
  getCandidateEmbed?: UdeckEngine["getCandidateEmbed"];
  getCandidateAudioPreview?: UdeckEngine["getCandidateAudioPreview"];
  search(query: string, limit?: number, signal?: AbortSignal, refresh?: boolean, chatId?: string | null): Promise<SearchResult[]>;
  recordCandidateSelected?(chatId: string, candidate: SearchResult, position: number, refMessageId?: string): Promise<ChatEvent>;
  rejectCandidates?(chatId: string, rejectedIds: string[], refMessageId?: string, query?: string): Promise<ChatEvent>;
  deleteDownloadJob(jobId: string): Promise<void>;
  clearDownloadLogs(): Promise<void>;
  listDownloads?(): Promise<DownloadJob[]>;
  refreshLibrary(): Promise<Track[]>;
  removeTrackFromIndex(trackId: string): Promise<void>;
  planTrashTracks?(trackIds: string[]): Promise<PlanCard>;
  executeTrashTracks?(planId: string): Promise<ActivityLogEntry>;
  getCoverSettings?(): Promise<{ square_crop: boolean }>;
  saveCoverSettings?(squareCrop: boolean): Promise<{ square_crop: boolean }>;
  getMusicBrainzDebugSettings?(): Promise<{ enabled: boolean }>;
  saveMusicBrainzDebugSettings?(enabled: boolean): Promise<{ enabled: boolean }>;
  planCoverBackfill?(): Promise<PlanCard>;
  executeCoverBackfill?(planId: string): Promise<CoverBackfillResult>;
  parseIntent(input: { text: string; mode?: IntentMode | null; has_active_plan?: boolean; artist_context?: string | null; language?: "pt" | "en" }, signal?: AbortSignal): Promise<IntentProposal>;
  recordIntentDiagnostic(diagId: string, correctedSlots: Record<string, unknown>): Promise<void>;
  searchAlbums(album: string, artist?: string, refresh?: boolean, includeOtherTypes?: boolean, limit?: number, signal?: AbortSignal): Promise<AlbumSearchResponse>;
  getAlbumTracks(releaseGroupId: string, releaseId?: string, refresh?: boolean, signal?: AbortSignal): Promise<AlbumTracksResponse>;
  searchArtists(q: string, refresh?: boolean, signal?: AbortSignal): Promise<ArtistSearchResponse>;
  getArtistLatest(artistId: string, count?: number, kind?: "release" | "tracks" | "albums", includeLive?: boolean, refresh?: boolean, signal?: AbortSignal): Promise<ArtistLatestResponse>;
  planAlbum(input: AlbumPlanRequest): Promise<AlbumPlanResponse>;
  retryAlbumPlanTracks?(planId: string, positions?: number[]): Promise<AlbumPlanResponse>;
  confirmAlbum(input: { plan_id: string; selected_positions?: number[]; audio_format?: DownloadFormat; chat_id?: string | null; candidate_overrides?: Record<number, string>; embed_cover?: boolean }): Promise<AlbumConfirmResponse>;
  planTrackBatch?: UdeckEngine["planTrackBatch"];
  confirmTrackBatch?: UdeckEngine["confirmTrackBatch"];
  cancelBatch(batchId: string): Promise<DownloadJob[]>;
  retryBatch(batchId: string): Promise<DownloadJob[]>;
  retryAllFailedDownloads?(): Promise<DownloadJob[]>;
  setIntentMode?(mode: IntentEngineMode): Promise<ModelStatus>;
  setLlmIntentEnabled(enabled: boolean): Promise<ModelStatus>;
  getChatState(): Promise<ChatStateResponse>;
  saveActiveThread(input: { id: string; title: string; messages: PersistedChatMessage[] }): Promise<ChatThread>;
  archiveActiveThread(): Promise<ChatThread | null>;
  clearActiveThread(): Promise<void>;
  saveChatMessages?(chatId: string, messages: PersistedChatMessage[], title?: string): Promise<ChatSession | null>;
  getAppUpdateSettings?(): Promise<AppUpdateSettings>;
  setAppUpdateIncludePrereleases?(include: boolean): Promise<AppUpdateSettings>;
  checkAppUpdates?(options?: { includePrereleases?: boolean; autoCheck?: boolean }): Promise<AppUpdateCheckResult>;
  installAppUpdate?(update: AvailableAppUpdate): Promise<AppUpdateInstallResult>;
  cancelAppUpdate?(): Promise<void>;
  subscribeAppUpdateProgress?(onProgress: (progress: AppUpdateProgress) => void): () => void;
  previewNormalizeTitle?(rawTitle: string, knownArtist?: string | null): Promise<ParsedTrackTitle>;
};

export type VersionKind =
  | "remaster"
  | "live"
  | "arrangement"
  | "remix"
  | "speed"
  | "explicit"
  | "media";

export interface ExtractedVersion {
  raw: string;
  kind: VersionKind;
}

export interface ParsedTrackTitle {
  raw: string;
  coreTitle: string;
  displayTitle: string;
  detectedArtist: string | null;
  suggestedArtist: string | null;
  suggestedTitle: string | null;
  featuredArtists: string[];
  producers: string[];
  versions: ExtractedVersion[];
  noiseRemoved: string[];
  trackNumber: number | null;
  discNumber: number | null;
}

/** PrototypeEngine extended with the Stage 2.3 PlaybackEngine contract. */
export type PrototypePlaybackEngine = PrototypeEngine &
  Omit<PlaybackEngine, "play" | "enqueue"> & {
    play(trackIds: string[], startIndex?: number, options?: { chatId?: string | null }): Promise<PlayerState>;
    enqueue(trackIds: string[], mode: EnqueueMode, options?: { chatId?: string | null }): Promise<QueueItem[]>;
  };

const results: SearchResult[] = [
  { id: "r1", title: "Under Pressure (Remastered)", channel: "Queen Official", duration_sec: 248, url: "mock://under-pressure", thumbnail_url: null, similar_in_library: true, similar_track_title: "Under Pressure — Queen" },
  { id: "r2", title: "Under Pressure (Live Aid 1985)", channel: "Live Aid", duration_sec: 241, url: "mock://live-aid", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
  { id: "r3", title: "Queen & David Bowie — Under Pressure", channel: "Classic Rock Archive", duration_sec: 245, url: "mock://classic-rock", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
];

const library: Track[] = [
  { id: "track-dreams", path: "Music/Fleetwood Mac/Dreams.m4a", title: "Dreams", artist: "Fleetwood Mac", album: "Rumours", album_artist: "Fleetwood Mac", albumArtist: "Fleetwood Mac", track_number: 2, trackNumber: 2, year: 1977, genre: "Soft Rock", labels: ["Clássicos"], tagsComplete: true, duration_sec: 257, bitrate_kbps: 256, codec: "AAC", file_size_bytes: 8_400_000, has_cover: true, fingerprint: "mock-fingerprint-1", is_live: false, created_at: "2026-12-04T14:32:00Z" },
  { id: "track-pressure", path: "Music/Queen/Under Pressure.opus", title: "Under Pressure", artist: "Queen feat. David Bowie", album: "Hot Space", album_artist: "Queen", albumArtist: "Queen", track_number: 11, trackNumber: 11, year: 1982, genre: "Rock", labels: ["Clássicos", "Favoritas"], tagsComplete: true, duration_sec: 248, bitrate_kbps: 160, codec: "Opus", file_size_bytes: 6_200_000, has_cover: true, fingerprint: "mock-fingerprint-2", is_live: false, created_at: "2026-12-04T11:46:00Z" },
];

const duplicateGroups: DuplicateGroup[] = [{
  group_id: "mock-dreams-group", confidence_tier: "high", signals: ["title", "duration", "fingerprint"],
  copies: [
    { index: 0, track_id: "track-dreams", title: "Dreams", artist: "Fleetwood Mac", album: "Rumours", duration_sec: 257, bitrate_kbps: 256, codec: "AAC", source_bitrate_kbps: 256, file_size_bytes: 8_400_000, has_cover: true, has_complete_tags: true, fingerprint_match: true, is_live: false },
    { index: 1, track_id: null, title: "Dreams", artist: "Fleetwood Mac", album: "", duration_sec: 257, bitrate_kbps: 128, codec: "MP3", source_bitrate_kbps: 128, file_size_bytes: 4_200_000, has_cover: false, has_complete_tags: false, fingerprint_match: true, is_live: false },
  ],
  rule_winner_id: "track-dreams", rule_winner_index: 0, suggested_trash_indices: [1],
  verdict: { keep_index: 0, confidence: 0.9, reason: "A maior taxa de bits vence.", actions: [{ type: "move_to_trash", target_index: 1, artist: "", title: "" }] },
}];
const duplicatePaths: Record<string, Record<number, string>> = {
  "mock-dreams-group": {
    0: "Music/Fleetwood Mac/Dreams.m4a",
    1: "Downloads/dreams-copy.mp3",
  },
};
const pendingDuplicatePlans = new Map<string, PlanCard>();
const pendingDuplicateTrashIds = new Map<string, string[]>();
const pendingMockTrashPlans = new Map<string, { plan: PlanCard; trackIds: string[] }>();
const pendingMockCoverPlans = new Map<string, { plan: PlanCard; trackIds: string[] }>();
const pendingMockAlbumPlans = new Map<string, AlbumPlanResponse>();
const pendingMockTrackBatchPlans = new Map<string, TrackBatchPlanResponse>();
let mockCoverSquareCrop = true;
let mockMusicBrainzDebugEnabled = false;
let mockIncludePrereleases = false;
let mockLastCheckedAt: number | null = null;
const MOCK_BACKFILL_COVER_URI =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="hsl(165 65% 54%)"/><circle cx="60" cy="60" r="28" fill="hsl(200 14% 11%)"/><circle cx="60" cy="60" r="8" fill="hsl(165 65% 54%)"/></svg>',
  );
let nextMockPlanId = 1;
let nextMockJobId = 1;
let nextMockCandidateId = 1;
const mockJobs: DownloadJob[] = [];
const mockCandidateMetadata = new Map<string, string>();
const rejectedReviewCandidatesByJob = new Map<string, Set<string>>();
const downloadListeners = new Set<(job: DownloadJob) => void>();

function emitMockJob(job: DownloadJob) {
  for (const listener of downloadListeners) listener(job);
}

const DEFAULT_REVIEW_MESSAGES: Record<ReviewReason, string> = {
  no_confident_match: "Nenhuma opção confiável encontrada. Escolha uma opção ou refine a busca.",
  ambiguous: "Encontramos mais de uma opção parecida. Escolha qual baixar.",
  already_in_library: "Essa faixa já existe na sua biblioteca.",
  duration_mismatch: "A duração das opções encontradas difere da faixa esperada.",
};

function registerMockCandidate(cand: {
  id?: string;
  title: string;
  artist?: string;
  channel?: string;
  durationSec?: number | null;
  similarity?: number;
  similarInLibrary?: boolean;
  similarTrackTitle?: string | null;
}): ReviewCandidate {
  const id = cand.id?.trim() || `cand_${nextMockCandidateId++}`;
  const artist = (cand.artist ?? cand.channel ?? "Artista").trim() || "Artista";
  const durationSec = cand.durationSec ?? null;
  mockCandidateMetadata.set(
    id,
    JSON.stringify({
      title: cand.title,
      artist,
      durationSec,
    }),
  );
  return {
    id,
    title: cand.title,
    channel: artist,
    artist,
    duration_sec: durationSec,
    durationSec,
    similarity: cand.similarity,
    similar_in_library: cand.similarInLibrary ?? false,
    similar_track_title: cand.similarTrackTitle ?? null,
  };
}

function buildMockQueryVariants(query: string): string[] {
  const cleaned = stripCommandWords(query) || query.trim();
  const denoised = cleanTitleNoise(cleaned, false);
  const parts = cleaned.split(/\s+[-–—]\s+/).map((p) => p.trim()).filter(Boolean);
  const variants = [cleaned, denoised];
  if (parts.length >= 2) {
    variants.push(`${parts[0]} ${parts[1]}`, `${parts[1]} ${parts[0]}`);
  }
  return [...new Set(variants.map((v) => v.trim()).filter(Boolean))];
}

function findExistingLibraryTrack(query: string): Track | undefined {
  const normQ = normalizeText(cleanTitleNoise(query, false) || query);
  if (!normQ) return undefined;
  return library.find((t) => {
    const normTitle = normalizeText(t.title);
    const normArtistTitle = normalizeText(`${t.artist} ${t.title}`);
    return (
      (normTitle.length >= 4 && normQ === normTitle) ||
      (normArtistTitle.length >= 6 && normQ === normArtistTitle)
    );
  });
}

function buildSyntheticReviewCandidates(
  query: string,
  reason: ReviewReason,
  excludeIds: Set<string> = new Set(),
  batchOffset = 0,
): ReviewCandidate[] {
  const base = stripCommandWords(query) || query.trim() || "Faixa";
  const templates: Array<{ title: string; artist: string; durationSec: number; similarity: number }> =
    reason === "duration_mismatch"
      ? [
          { title: `${base} (Versão Estendida)`, artist: "Arquivo Oficial", durationSec: 382, similarity: 0.89 },
          { title: `${base} (Radio Edit)`, artist: "Estúdio Central", durationSec: 158, similarity: 0.85 },
          { title: `${base} (Ao Vivo)`, artist: "Sessão Live", durationSec: 295, similarity: 0.81 },
        ]
      : reason === "ambiguous"
        ? [
            { title: `${base} (Studio Master)`, artist: "Oficial", durationSec: 242, similarity: 0.86 },
            { title: `${base} (Remaster 2022)`, artist: "Archive Audio", durationSec: 245, similarity: 0.85 },
            { title: `${base} (Album Version)`, artist: "Catálogo Original", durationSec: 241, similarity: 0.84 },
          ]
        : [
            { title: `${base} (Versão Alternativa ${batchOffset + 1})`, artist: "Acervo Musical", durationSec: 234, similarity: 0.48 },
            { title: `${base} (Acústico ${batchOffset + 1})`, artist: "Sessões", durationSec: 221, similarity: 0.44 },
            { title: `${base} (Remix ${batchOffset + 1})`, artist: "Coleção Indie", durationSec: 256, similarity: 0.39 },
          ];

  return templates
    .map((item, idx) =>
      registerMockCandidate({
        id: `cand_${nextMockCandidateId + idx + batchOffset * 3}`,
        title: item.title,
        artist: item.artist,
        durationSec: item.durationSec,
        similarity: item.similarity,
      }),
    )
    .filter((cand) => !excludeIds.has(cand.id))
    .slice(0, 3);
}

interface MockAutoResolveResult {
  matched: boolean;
  reviewReason?: ReviewReason;
  reviewMessage?: string;
  existingTrackId?: string | null;
  candidates: ReviewCandidate[];
  logLine?: string;
}

export function autoResolveMockTrack(
  query: string,
  opts?: {
    expectedDurationSec?: number | null;
    excludeIds?: Set<string>;
    checkLibrary?: boolean;
    attempt?: number;
  },
): MockAutoResolveResult {
  const variants = buildMockQueryVariants(query);
  const norm = normalizeText(variants[0] ?? query);
  const attemptOffset = Math.max(0, (opts?.attempt ?? 1) - 1);

  if (opts?.checkLibrary !== false) {
    const existing = findExistingLibraryTrack(query);
    if (existing || norm.includes("already in library") || norm.includes("ja na biblioteca")) {
      return {
        matched: false,
        reviewReason: "already_in_library",
        reviewMessage: DEFAULT_REVIEW_MESSAGES.already_in_library,
        existingTrackId: existing?.id ?? library[0]?.id ?? "track-dreams",
        candidates: [],
        logLine: `NEEDS_REVIEW: reason=already_in_library query=${query}`,
      };
    }
  }

  if (norm.includes("ambiguous") || norm.includes("ambiguo")) {
    const candidates = buildSyntheticReviewCandidates(query, "ambiguous", opts?.excludeIds, attemptOffset);
    return {
      matched: false,
      reviewReason: "ambiguous",
      reviewMessage: DEFAULT_REVIEW_MESSAGES.ambiguous,
      candidates,
      logLine: `NEEDS_REVIEW: score=0.85 margin=0.01 query=${query}`,
    };
  }

  if (
    norm.includes("power in the blood") ||
    norm.includes("duration mismatch") ||
    norm.includes("duracao")
  ) {
    const candidates = buildSyntheticReviewCandidates(query, "duration_mismatch", opts?.excludeIds, attemptOffset);
    const expected = opts?.expectedDurationSec ?? 240;
    const withinTolerance = candidates.some(
      (c) => c.durationSec != null && Math.abs(c.durationSec - expected) <= 15,
    );
    if (!withinTolerance) {
      return {
        matched: false,
        reviewReason: "duration_mismatch",
        reviewMessage: DEFAULT_REVIEW_MESSAGES.duration_mismatch,
        candidates,
        logLine: `NEEDS_REVIEW: score=0.89 duration_delta>15s query=${query}`,
      };
    }
  }

  if (norm.includes("no confident match") || norm.includes("sem correspondencia")) {
    const candidates = buildSyntheticReviewCandidates(query, "no_confident_match", opts?.excludeIds, attemptOffset);
    return {
      matched: false,
      reviewReason: "no_confident_match",
      reviewMessage: DEFAULT_REVIEW_MESSAGES.no_confident_match,
      candidates,
      logLine: `NEEDS_REVIEW: score=0.44 query=${query}`,
    };
  }

  const chosen = registerMockCandidate({
    title: variants[0] ?? query,
    artist: "Oficial",
    durationSec: opts?.expectedDurationSec ?? 240,
    similarity: 0.96,
  });
  return {
    matched: true,
    candidates: [chosen],
  };
}

function emitReviewEventsForJob(job: DownloadJob) {
  if (!job.chatId || !job.reviewReason) return;
  appendDemoChatEvent({
    chatId: job.chatId,
    type: "review_required",
    actor: "engine",
    refJobId: job.job_id,
    payload: {
      jobId: job.job_id,
      reason: job.reviewReason,
      trackTitle: job.query,
      message: job.reviewMessage ?? DEFAULT_REVIEW_MESSAGES[job.reviewReason],
    },
  });
  if (job.reviewReason === "already_in_library") {
    appendDemoChatEvent({
      chatId: job.chatId,
      type: "already_in_library",
      actor: "engine",
      refJobId: job.job_id,
      payload: { trackTitle: job.query },
    });
  } else if ((job.needs_review_candidates?.length ?? 0) > 0 && !job.staleCandidates) {
    appendDemoChatEvent({
      chatId: job.chatId,
      type: "candidates_shown",
      actor: "engine",
      refJobId: job.job_id,
      payload: {
        candidates: (job.needs_review_candidates ?? []).slice(0, 3).map((c, idx) => ({
          id: c.id,
          title: c.title,
          artist: ("artist" in c && c.artist) || c.channel || "Artista",
          durationSec: ("durationSec" in c ? c.durationSec : undefined) ?? c.duration_sec ?? null,
          similarity:
            "similarity" in c && typeof c.similarity === "number"
              ? c.similarity
              : Math.max(0.4, Number((0.88 - idx * 0.05).toFixed(2))),
        })),
      },
    });
  }
}

function scheduleMockJobCompletion(jobId: string) {
  setTimeout(() => {
    const latestIdx = mockJobs.findIndex((item) => item.job_id === jobId);
    if (latestIdx < 0 || mockJobs[latestIdx].status !== "queued") return;
    const current = mockJobs[latestIdx];
    const doneJob: DownloadJob = {
      ...current,
      status: "done",
      stage: "done",
      progress_pct: 100,
      progress: 100,
      output_path: `Music/${current.query}.${current.format}`,
    };
    mockJobs[latestIdx] = doneJob;
    emitMockJob(doneJob);
    if (doneJob.chatId) {
      appendDemoChatEvent({
        chatId: doneJob.chatId,
        type: "download_completed",
        actor: "engine",
        refJobId: doneJob.job_id,
        payload: { query: doneJob.query, relativePath: doneJob.output_path },
      });
    }
  }, 60);
}

export interface SeedMockNeedsReviewOptions {
  jobId?: string;
  query: string;
  batchId?: string | null;
  chatId?: string | null;
  albumTitle?: string | null;
  albumArtist?: string | null;
  trackNumber?: number | null;
  discNumber?: number | null;
  format?: DownloadFormat;
  reviewReason: ReviewReason;
  reviewMessage?: string;
  existingTrackId?: string | null;
  staleCandidates?: boolean;
  candidates?: Array<{
    id?: string;
    title: string;
    artist?: string;
    channel?: string;
    durationSec?: number | null;
    similarity?: number;
  }>;
  logTail?: string[];
}

/** Seed a deterministic `needs_review` download job for tests and demo inspection. */
export function seedMockNeedsReviewJob(options: SeedMockNeedsReviewOptions): DownloadJob {
  const jobId = options.jobId ?? `mock-job-${nextMockJobId++}`;
  const stale = Boolean(options.staleCandidates);
  const candidates: ReviewCandidate[] = stale
    ? []
    : options.candidates
      ? options.candidates.map((c) => registerMockCandidate(c))
      : options.reviewReason === "already_in_library"
        ? []
        : buildSyntheticReviewCandidates(options.query, options.reviewReason);

  const job: DownloadJob = {
    job_id: jobId,
    query: options.query,
    source_url: "",
    format: options.format ?? "m4a",
    status: "needs_review",
    stage: "needs_review",
    progress_pct: 0,
    progress: null,
    album_batch_id: options.batchId ?? null,
    batchId: options.batchId ?? null,
    chatId: options.chatId ?? null,
    attempt: 1,
    album_title: options.albumTitle ?? null,
    album_artist: options.albumArtist ?? null,
    track_number: options.trackNumber ?? null,
    disc_number: options.discNumber ?? null,
    needs_review_candidates: candidates,
    reviewReason: options.reviewReason,
    reviewMessage: options.reviewMessage ?? DEFAULT_REVIEW_MESSAGES[options.reviewReason],
    existingTrackId:
      options.existingTrackId !== undefined
        ? options.existingTrackId
        : options.reviewReason === "already_in_library"
          ? library[0]?.id ?? "track-dreams"
          : null,
    staleCandidates: stale,
    log_tail: options.logTail ?? [`NEEDS_REVIEW: score=0.42 query=${options.query}`],
    output_path: "",
    error_message: null,
    errorCode: null,
    errorMessage: null,
    created_at: new Date().toISOString(),
  };
  const existingIdx = mockJobs.findIndex((j) => j.job_id === job.job_id);
  if (existingIdx >= 0) mockJobs[existingIdx] = job;
  else mockJobs.unshift(job);
  emitMockJob(job);
  emitReviewEventsForJob(job);
  return job;
}

/** Clear all mock download jobs and candidate metadata (useful in tests). */
export function resetMockDownloads(): void {
  mockJobs.length = 0;
  mockCandidateMetadata.clear();
  rejectedReviewCandidatesByJob.clear();
  nextMockJobId = 1;
  nextMockCandidateId = 1;
}

const activity: ActivityLogEntry[] = [
  { id: "mock-download", action: "download", targets: ["Dreams — Fleetwood Mac"], before_state: {}, created_at: "2026-12-04T14:32:00Z", expires_at: "2027-01-03T14:32:00Z", undone: false },
  { id: "mock-trash", action: "move_to_trash", targets: ["dreams-copy.mp3"], before_state: { path: "Downloads/dreams-copy.mp3" }, created_at: "2026-12-04T13:08:00Z", expires_at: "2027-01-03T13:08:00Z", undone: false },
  { id: "mock-tags", action: "write_tags", targets: ["Dreams", "Under Pressure"], before_state: {}, created_at: "2026-12-04T11:46:00Z", expires_at: "2027-01-03T11:46:00Z", undone: false },
];

let mockIntentMode: IntentEngineMode = "quick";
let mockModelStatus: ModelStatus = {
  installed: false,
  loaded: false,
  model_name: "udeck-intent-0.6b-q4_k_m",
  gguf_size_mb: 378.3,
  ram_guard_multiplier: 2,
  required_free_ram_mb: 757,
  free_ram_mb: 4096,
  can_load: true,
  target_ctx: 1024,
  download_progress_pct: null,
  intent_llm_enabled: false,
  intent_mode: "quick",
  llama_server_available: true,
  server_running: false,
  download_state: "idle",
  download_error: null,
};

function snapshotMockModelStatus(): ModelStatus {
  return {
    ...mockModelStatus,
    intent_mode: mockIntentMode,
    intent_llm_enabled: mockIntentMode !== "quick",
  };
}

const DEMO_CHAT_STORAGE_KEY = "udeck.demo.chat.v1";
const DEMO_CHAT_SESSIONS_STORAGE_KEY = "udeck.demo.chatSessions.v1";
const DEMO_CHAT_EVENTS_STORAGE_KEY = "udeck.demo.chatEvents.v1";
const DEMO_CHAT_CONTEXTS_STORAGE_KEY = "udeck.demo.chatContexts.v1";

let inMemoryEventsFallback: ChatEvent[] = [];
let inMemoryContextsFallback: Record<string, ChatContext> = {};
let nextMockEventId = 1;

function loadDemoChatEvents(): ChatEvent[] {
  if (hasLocalStorage()) {
    try {
      const raw = window.localStorage.getItem(DEMO_CHAT_EVENTS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) return parsed as ChatEvent[];
      }
      return [];
    } catch { /* ignore */ }
  }
  return inMemoryEventsFallback;
}

function saveDemoChatEvents(events: ChatEvent[]): void {
  if (hasLocalStorage()) {
    try {
      window.localStorage.setItem(DEMO_CHAT_EVENTS_STORAGE_KEY, JSON.stringify(events));
      return;
    } catch { /* ignore */ }
  }
  inMemoryEventsFallback = events;
}

function loadDemoChatContexts(): Record<string, ChatContext> {
  if (hasLocalStorage()) {
    try {
      const raw = window.localStorage.getItem(DEMO_CHAT_CONTEXTS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object") return parsed as Record<string, ChatContext>;
      }
      return {};
    } catch { /* ignore */ }
  }
  return inMemoryContextsFallback;
}

function saveDemoChatContexts(contexts: Record<string, ChatContext>): void {
  if (hasLocalStorage()) {
    try {
      window.localStorage.setItem(DEMO_CHAT_CONTEXTS_STORAGE_KEY, JSON.stringify(contexts));
      return;
    } catch { /* ignore */ }
  }
  inMemoryContextsFallback = contexts;
}

function appendDemoChatEvent(event: Omit<ChatEvent, "id" | "ts">): ChatEvent {
  const full = ChatEventSchema.parse({
    ...event,
    id: `ev-${Date.now()}-${nextMockEventId++}`,
    ts: new Date().toISOString(),
  });
  const all = loadDemoChatEvents();
  all.push(full);
  saveDemoChatEvents(all);
  return full;
}

interface StoredMockChatSession {
  session: ChatSession;
  messages: ChatSessionMessage[];
  threadMessages?: PersistedChatMessage[];
}

function makeSeededChatSessions(): StoredMockChatSession[] {
  const seeds: Array<{
    id: string;
    title: string;
    userText: string;
    appSummary: string;
    mode: IntentMode;
    normalizedQuery: string;
    command: string;
    planKind?: PersistedChatMessage["planKind"];
    planTitle?: string;
    createdAt: string;
    updatedAt: string;
  }> = [
    {
      id: "demo-chat-under-pressure",
      title: "Under Pressure Queen",
      userText: "Under Pressure Queen",
      appSummary: "Baixando Under Pressure (Remastered)",
      mode: "track",
      normalizedQuery: "Under Pressure Queen",
      command: "Buscar 3 resultados para “Under Pressure Queen”",
      planKind: "download",
      planTitle: "Under Pressure (Remastered)",
      createdAt: "2026-12-05T02:08:00.000Z",
      updatedAt: "2026-12-05T02:10:00.000Z",
    },
    {
      id: "demo-chat-fear-of-the-dark",
      title: "Álbum Fear of the Dark",
      userText: "Baixar álbum Fear of the Dark de Iron Maiden",
      appSummary: "Baixando Fear of the Dark · 12 faixas",
      mode: "album",
      normalizedQuery: "Fear of the Dark",
      command: "Buscar álbum “Fear of the Dark” (1 candidato)",
      planKind: "album",
      planTitle: "Fear of the Dark",
      createdAt: "2026-12-05T01:40:00.000Z",
      updatedAt: "2026-12-05T01:45:00.000Z",
    },
    {
      id: "demo-chat-polyphia-latest",
      title: "Últimas do Polyphia",
      userText: "Últimas do Polyphia",
      appSummary: "Baixando Remember That You Will Die · 2 faixas",
      mode: "latest",
      normalizedQuery: "Polyphia",
      command: "Últimos lançamentos de “Polyphia”",
      planKind: "latest",
      planTitle: "Remember That You Will Die",
      createdAt: "2026-12-04T22:25:00.000Z",
      updatedAt: "2026-12-04T22:30:00.000Z",
    },
    {
      id: "demo-chat-daft-punk",
      title: "Daft Punk Random Access Memories",
      userText: "Daft Punk Random Access Memories",
      appSummary: "Baixando Random Access Memories · 13 faixas",
      mode: "album",
      normalizedQuery: "Random Access Memories",
      command: "Buscar álbum “Random Access Memories” (1 candidato)",
      planKind: "album",
      planTitle: "Random Access Memories",
      createdAt: "2026-12-04T18:10:00.000Z",
      updatedAt: "2026-12-04T18:15:00.000Z",
    },
    {
      id: "demo-chat-tom-jobim",
      title: "Tom Jobim Águas de Março",
      userText: "Tom Jobim Águas de Março",
      appSummary: "Baixando Águas de Março — Tom Jobim",
      mode: "track",
      normalizedQuery: "Tom Jobim Águas de Março",
      command: "Buscar 3 resultados para “Tom Jobim Águas de Março”",
      planKind: "download",
      planTitle: "Águas de Março — Tom Jobim",
      createdAt: "2026-12-03T14:55:00.000Z",
      updatedAt: "2026-12-03T15:00:00.000Z",
    },
  ];

  return seeds.map((seed) => {
    const userMsgId = `${seed.id}-u1`;
    const appMsgId = `${seed.id}-a1`;
    const messages: ChatSessionMessage[] = [
      { id: userMsgId, chatId: seed.id, role: "user", content: seed.userText, createdAt: seed.createdAt },
      { id: appMsgId, chatId: seed.id, role: "app", content: seed.appSummary, createdAt: seed.updatedAt },
    ];
    const threadMessages: PersistedChatMessage[] = [
      { id: userMsgId, role: "user", text: seed.userText, mode: seed.mode, timestamp: seed.createdAt },
      {
        id: appMsgId,
        role: "app",
        requestId: `${seed.id}-req1`,
        userMessageId: userMsgId,
        text: seed.appSummary,
        mode: seed.mode,
        normalizedQuery: seed.normalizedQuery,
        command: seed.command,
        timestamp: seed.updatedAt,
        status: "confirmed",
        collapsed: true,
        summary: seed.appSummary,
        outcome: seed.appSummary,
        planKind: seed.planKind,
        planTitle: seed.planTitle,
        canReopen: true,
      },
    ];
    return {
      session: {
        id: seed.id,
        title: seed.title,
        createdAt: seed.createdAt,
        updatedAt: seed.updatedAt,
        messageCount: messages.length,
      },
      messages,
      threadMessages,
    };
  });
}

let inMemorySessionFallback: StoredMockChatSession[] | null = null;

function hasLocalStorage(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
  } catch {
    return false;
  }
}

const DEMO_CHAT_SESSIONS_PURGED_SEEDS_KEY = "udeck.demo.chatSessions.purgedSeeds.v1";
const LEGACY_SEEDED_CHAT_IDS = new Set([
  "demo-chat-under-pressure",
  "demo-chat-fear-of-the-dark",
  "demo-chat-polyphia-latest",
  "demo-chat-daft-punk",
  "demo-chat-tom-jobim",
]);

function loadDemoChatSessions(): StoredMockChatSession[] {
  if (hasLocalStorage()) {
    try {
      const raw = window.localStorage.getItem(DEMO_CHAT_SESSIONS_STORAGE_KEY);
      if (raw === null) {
        window.localStorage.setItem(DEMO_CHAT_SESSIONS_PURGED_SEEDS_KEY, "1");
        window.localStorage.setItem(DEMO_CHAT_SESSIONS_STORAGE_KEY, "[]");
        return [];
      }
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const list = parsed as StoredMockChatSession[];
        if (!window.localStorage.getItem(DEMO_CHAT_SESSIONS_PURGED_SEEDS_KEY)) {
          window.localStorage.setItem(DEMO_CHAT_SESSIONS_PURGED_SEEDS_KEY, "1");
          const cleaned = list.filter((entry) => !LEGACY_SEEDED_CHAT_IDS.has(entry?.session?.id));
          if (cleaned.length !== list.length) {
            window.localStorage.setItem(DEMO_CHAT_SESSIONS_STORAGE_KEY, JSON.stringify(cleaned));
            return cleaned;
          }
        }
        return list;
      }
    } catch { /* ignore storage errors */ }
  }
  if (inMemorySessionFallback === null) {
    inMemorySessionFallback = [];
  }
  return inMemorySessionFallback;
}

function saveDemoChatSessions(sessions: StoredMockChatSession[]): void {
  const sorted = [...sessions].sort((a, b) => b.session.updatedAt.localeCompare(a.session.updatedAt));
  const kept = sorted.slice(0, MAX_CHAT_SESSIONS);
  const droppedIds = new Set(sorted.slice(MAX_CHAT_SESSIONS).map((s) => s.session.id));

  if (droppedIds.size > 0) {
    const remainingEvents = loadDemoChatEvents().filter((ev) => !droppedIds.has(ev.chatId));
    saveDemoChatEvents(remainingEvents);
    const contexts = loadDemoChatContexts();
    let ctxChanged = false;
    for (const id of droppedIds) {
      if (id in contexts) {
        delete contexts[id];
        ctxChanged = true;
      }
    }
    if (ctxChanged) saveDemoChatContexts(contexts);
  }

  if (hasLocalStorage()) {
    try {
      window.localStorage.setItem(DEMO_CHAT_SESSIONS_STORAGE_KEY, JSON.stringify(kept));
      return;
    } catch { /* ignore storage errors */ }
  }
  inMemorySessionFallback = kept;
}

/** Reset mock chat sessions store (empty by default; pass seed=true in tests that need fixtures). */
export function resetMockChatSessions(seed = false): void {
  const next = seed ? makeSeededChatSessions() : [];
  if (hasLocalStorage()) {
    try {
      window.localStorage.setItem(DEMO_CHAT_SESSIONS_PURGED_SEEDS_KEY, "1");
      if (seed) {
        window.localStorage.setItem(DEMO_CHAT_SESSIONS_STORAGE_KEY, JSON.stringify(next));
      } else {
        window.localStorage.setItem(DEMO_CHAT_SESSIONS_STORAGE_KEY, "[]");
      }
    } catch { /* ignore storage errors */ }
  }
  inMemorySessionFallback = next;
}

function makeSessionId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function sortStoredSessionsDesc(entries: StoredMockChatSession[]): StoredMockChatSession[] {
  return [...entries].sort((a, b) => {
    const diff = Date.parse(b.session.updatedAt) - Date.parse(a.session.updatedAt);
    if (diff !== 0) return diff;
    return a.session.id.localeCompare(b.session.id);
  });
}

function toSessionMessages(chatId: string, persisted: PersistedChatMessage[]): ChatSessionMessage[] {
  return persisted.map((m) => ({
    id: m.id,
    chatId,
    role: m.role,
    content: m.role === "user" ? m.text : (m.summary || m.outcome || m.text),
    createdAt: m.timestamp,
  }));
}

function loadDemoChatState(): ChatStateResponse {
  try {
    const raw = typeof window !== "undefined" ? window.localStorage?.getItem(DEMO_CHAT_STORAGE_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw) as ChatStateResponse;
      if (parsed && ("active" in parsed) && Array.isArray(parsed.archived)) return parsed;
    }
  } catch { /* ignore storage errors */ }
  return { active: null, archived: [] };
}

function saveDemoChatState(state: ChatStateResponse): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage?.setItem(DEMO_CHAT_STORAGE_KEY, JSON.stringify(state));
    }
  } catch { /* ignore storage errors */ }
}

function isMockGibberish(norm: string): boolean {
  if (!norm) return true;
  if (norm.includes("afokaos") || norm.includes("asdf")) return true;
  return norm.split(" ").some((w) => /[bcdfghjklmnpqrstvwxyz]{4,}/i.test(w) || (w.length >= 10 && !/[aeiou]/.test(w)));
}

const MOCK_LIBRARY_ROOT = "/Music/Udeck";
const MOCK_SAMPLE_REL_PATH = "Fleetwood Mac/Dreams.m4a";

function createInitialPlayerState(): PlayerState {
  return {
    status: "stop",
    trackId: null,
    elapsedSec: 0,
    durationSec: 0,
    volume: 78,
    repeat: false,
    single: false,
    random: false,
    consume: false,
    queueVersion: 0,
    canRestoreOrder: false,
    errorCode: null,
    errorMessage: null,
  };
}

function createInitialMpdSettings(): MpdSettings {
  return {
    socketPath: "~/.config/mpd/socket",
    host: "127.0.0.1",
    port: 6600,
    hasPassword: false,
    musicDirectoryConfigured: true,
    mode: "external",
    managedAvailable: true,
    managedRunning: false,
  };
}

type MockPlayerState = PlayerState & { songId?: string | null };
type MockQueueItem = QueueItem & { songId?: string | null };

let playerState: MockPlayerState = createInitialPlayerState();
let playbackQueue: MockQueueItem[] = [];
let currentQueueIndex = -1;
let nextMockSongId = 1;
let playbackTimer: ReturnType<typeof setInterval> | null = null;
const playerListeners = new Set<(state: PlayerState) => void>();

let mpdSettings: MpdSettings = createInitialMpdSettings();
let mpdMusicDirectory: string | null = MOCK_LIBRARY_ROOT;
let mpdOffline = false;

function emitPlayerState(): void {
  const snapshot = { ...playerState };
  for (const listener of playerListeners) {
    listener({ ...snapshot });
  }
}

function stopMockQueueWhenEmptyOrOffline(): void {
  if (mpdOffline) {
    stopPlaybackTimer();
    currentQueueIndex = -1;
    playerState = {
      ...playerState,
      trackId: null,
      songId: null,
      elapsedSec: 0,
      durationSec: 0,
      queueVersion: playerState.queueVersion + 1,
    };
    emitPlayerState();
    return;
  }
  stopAtQueueEnd(true);
}

function removeTracksFromMockQueue(trackIds: Iterable<string>): void {
  const idSet = new Set(Array.from(trackIds, (id) => id.trim()).filter(Boolean));
  if (idSet.size === 0 || playbackQueue.length === 0) return;

  const hasMatch = playbackQueue.some((item) => item.trackId !== null && idSet.has(item.trackId));
  if (!hasMatch) return;

  const prevQueue = playbackQueue;
  const currentItem =
    currentQueueIndex >= 0 && currentQueueIndex < prevQueue.length ? prevQueue[currentQueueIndex] : null;
  const currentWasDeleted = Boolean(
    currentItem && currentItem.trackId !== null && idSet.has(currentItem.trackId),
  );
  const keptBeforeCurrent =
    currentItem !== null
      ? prevQueue.slice(0, currentQueueIndex).filter((item) => !item.trackId || !idSet.has(item.trackId)).length
      : 0;

  playbackQueue = prevQueue.filter((item) => !item.trackId || !idSet.has(item.trackId));
  recalculateQueuePositions();

  if (playbackQueue.length === 0) {
    stopMockQueueWhenEmptyOrOffline();
    return;
  }

  if (currentItem === null) {
    currentQueueIndex = -1;
    playerState = { ...playerState, queueVersion: playerState.queueVersion + 1 };
    emitPlayerState();
    return;
  }

  if (!currentWasDeleted) {
    currentQueueIndex = keptBeforeCurrent;
    playerState = { ...playerState, queueVersion: playerState.queueVersion + 1 };
    emitPlayerState();
    return;
  }

  if (keptBeforeCurrent >= playbackQueue.length) {
    stopMockQueueWhenEmptyOrOffline();
    return;
  }

  currentQueueIndex = keptBeforeCurrent;
  const nextItem = playbackQueue[keptBeforeCurrent];
  playerState = {
    ...playerState,
    trackId: nextItem.trackId,
    songId: nextItem.songId ?? null,
    elapsedSec: 0,
    durationSec: nextItem.durationSec ?? 0,
    queueVersion: playerState.queueVersion + 1,
  };
  emitPlayerState();
}

function stopPlaybackTimer(): void {
  if (playbackTimer !== null) {
    clearInterval(playbackTimer);
    playbackTimer = null;
  }
}

function recalculateQueuePositions(): void {
  playbackQueue = playbackQueue.map((item, idx) => ({ ...item, position: idx }));
}

function resolveQueueItem(trackId: string, position: number): MockQueueItem {
  const songId = `mock-song-${nextMockSongId++}`;
  const track = library.find((t) => t.id === trackId || t.path === trackId);
  if (track) {
    return {
      position,
      trackId: track.id,
      songId,
      title: track.title,
      artist: track.artist,
      durationSec: track.duration_sec ?? 0,
    };
  }
  return {
    position,
    trackId,
    songId,
    title: trackId,
    artist: "Artista desconhecido",
    durationSec: 180,
  };
}

function fisherYatesShuffleItems(items: QueueItem[]): QueueItem[] {
  const copy = items.map((item) => ({ ...item }));
  if (copy.length <= 1) return copy;
  const beforeIds = copy.map((q) => q.trackId);
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  if (copy.every((q, idx) => q.trackId === beforeIds[idx])) {
    const tmp = copy[0];
    copy[0] = copy[1];
    copy[1] = tmp;
  }
  return copy;
}

let originalPlaybackQueue: QueueItem[] | null = null;

function shuffleRemainingInPlace(): void {
  if (playbackQueue.length <= 1) return;
  if (originalPlaybackQueue === null) {
    originalPlaybackQueue = playbackQueue.map((item) => ({ ...item }));
  }
  const curId = playerState.trackId ?? playbackQueue[currentQueueIndex]?.trackId ?? null;
  const curIdx =
    curId !== null
      ? playbackQueue.findIndex((item) => item.trackId === curId)
      : currentQueueIndex;

  if (curIdx >= 0 && curIdx + 1 < playbackQueue.length) {
    const head = playbackQueue.slice(0, curIdx + 1);
    const tail = fisherYatesShuffleItems(playbackQueue.slice(curIdx + 1));
    playbackQueue = [...head, ...tail];
    currentQueueIndex = curIdx;
  } else if (curIdx >= 0 && curIdx + 1 === playbackQueue.length) {
    const currentItem = playbackQueue[curIdx];
    const others = playbackQueue.filter((_, idx) => idx !== curIdx);
    playbackQueue = [currentItem, ...fisherYatesShuffleItems(others)];
    currentQueueIndex = 0;
  } else {
    playbackQueue = fisherYatesShuffleItems(playbackQueue);
  }
  recalculateQueuePositions();
  playerState = {
    ...playerState,
    canRestoreOrder: true,
    queueVersion: playerState.queueVersion + 1,
  };
}

function stopAtQueueEnd(incrementQueueVersion = false): void {
  stopPlaybackTimer();
  currentQueueIndex = -1;
  playerState = {
    ...playerState,
    status: "stop",
    trackId: null,
    songId: null,
    elapsedSec: 0,
    durationSec: 0,
    ...(incrementQueueVersion ? { queueVersion: playerState.queueVersion + 1 } : {}),
  };
  emitPlayerState();
}

function advancePlaybackOnEnd(): void {
  let queueChanged = false;
  if (playerState.consume && currentQueueIndex >= 0 && currentQueueIndex < playbackQueue.length) {
    const removed = playbackQueue.splice(currentQueueIndex, 1)[0];
    if (originalPlaybackQueue && removed?.trackId) {
      originalPlaybackQueue = originalPlaybackQueue.filter((q) => q.trackId !== removed.trackId);
    }
    recalculateQueuePositions();
    queueChanged = true;
    if (playbackQueue.length === 0) {
      originalPlaybackQueue = null;
      stopAtQueueEnd(true);
      return;
    }
    let nextIdx: number;
    if (currentQueueIndex >= playbackQueue.length) {
      if (!playerState.repeat) {
        stopAtQueueEnd(true);
        return;
      }
      nextIdx = 0;
    } else {
      nextIdx = currentQueueIndex;
    }
    currentQueueIndex = nextIdx;
    const nextItem = playbackQueue[nextIdx];
    playerState = {
      ...playerState,
      status: "play",
      trackId: nextItem.trackId,
      songId: nextItem.songId ?? null,
      elapsedSec: 0,
      durationSec: nextItem.durationSec ?? 0,
      queueVersion: playerState.queueVersion + 1,
    };
    emitPlayerState();
    return;
  }

  if (playbackQueue.length === 0) {
    stopAtQueueEnd(queueChanged);
    return;
  }

  let nextIdx: number;
  const candidate = currentQueueIndex + 1;
  if (candidate >= playbackQueue.length) {
    if (!playerState.repeat) {
      stopAtQueueEnd(false);
      return;
    }
    nextIdx = 0;
  } else {
    nextIdx = candidate;
  }

  currentQueueIndex = nextIdx;
  const nextItem = playbackQueue[nextIdx];
  playerState = {
    ...playerState,
    status: "play",
    trackId: nextItem.trackId,
    songId: nextItem.songId ?? null,
    elapsedSec: 0,
    durationSec: nextItem.durationSec ?? 0,
  };
  emitPlayerState();
}

function startPlaybackTimer(): void {
  stopPlaybackTimer();
  if (playerState.status !== "play") return;
  playbackTimer = setInterval(() => {
    if (playerState.status !== "play") {
      stopPlaybackTimer();
      return;
    }
    const nextElapsed = playerState.elapsedSec + 1;
    if (playerState.durationSec !== null && playerState.durationSec > 0 && nextElapsed >= playerState.durationSec) {
      advancePlaybackOnEnd();
      return;
    }
    playerState = { ...playerState, elapsedSec: nextElapsed };
    emitPlayerState();
  }, 1000);
}

/** Reset mock playback state, queue, and MPD settings (useful for unit tests). */
export function resetMockPlayback(): void {
  stopPlaybackTimer();
  playerState = createInitialPlayerState();
  playbackQueue = [];
  originalPlaybackQueue = null;
  currentQueueIndex = -1;
  nextMockSongId = 1;
  mpdSettings = createInitialMpdSettings();
  mpdMusicDirectory = MOCK_LIBRARY_ROOT;
  mpdOffline = false;
  emitPlayerState();
}

/** Simulate MPD daemon going offline or coming back online in demo/test mode. */
export function setMockMpdOffline(offline: boolean): void {
  mpdOffline = offline;
  if (offline) {
    stopPlaybackTimer();
    playerState = {
      ...playerState,
      status: "offline",
      errorCode: "MPD_OFFLINE",
      errorMessage: "MPD indisponível",
    };
  } else {
    playerState = {
      ...playerState,
      status: "stop",
      errorCode: null,
      errorMessage: null,
    };
  }
  emitPlayerState();
}

function extractMockMultiTrackQueriesWithMeta(
  rawText: string,
  knownArtists: string[] = [],
): { queries: string[]; sharedArtist: string | null; artistInferred: boolean } | null {
  let cleaned = stripCommandWords(rawText).trim();
  const listPrefixRe = /^(?:(?:todas?\s+)?(?:as\s+)?(?:m[uú]sicas|faixas)|essas\s+(?:m[uú]sicas|faixas)|(?:the\s+|these\s+)?(?:songs|tracks))(?:\s*:\s*|\s+)/i;
  while (listPrefixRe.test(cleaned)) {
    cleaned = cleaned.replace(listPrefixRe, "").trim();
  }
  if (!cleaned) return null;
  if (/https?:\/\//i.test(cleaned) && !/[;\n,]/.test(cleaned)) return null;

  const nonMultiTrackTokens = new Set([
    "disco", "cd", "ep", "album", "inteiro", "completo", "discografia",
    "lancou", "lancamento", "lancamentos", "ultimo", "ultima", "ultimos", "ultimas",
    "latest", "newest", "whole", "entire", "exceto", "except", "menos",
    "tirando", "pulando", "pula", "skip", "metade",
  ]);
  const cleanedWords = normalizeText(cleaned).split(/\s+/).filter(Boolean);
  if (cleanedWords.some((w) => nonMultiTrackTokens.has(w))) return null;

  const genericLabels = new Set(["musicas", "faixas", "tracks", "songs", "lista", "list"]);
  let leadingArtist: string | null = null;
  let working = cleaned;
  const colonMatch = working.match(/^([^:;\n,]{2,60}):(?!\/\/)\s*(.+)$/);
  if (colonMatch) {
    const candArtist = colonMatch[1].replace(/^["'\s]+|["'\s]+$/g, "");
    const rest = colonMatch[2].trim();
    if (rest) {
      if (genericLabels.has(normalizeText(candArtist))) {
        working = rest;
      } else if (candArtist.split(/\s+/).length <= 5) {
        leadingArtist = candArtist;
        working = rest;
      }
    }
  }

  const protectedPatterns = [
    "bruce\\s+springsteen\\s+(?:and|&)\\s+the\\s+e\\s+street\\s+band",
    "nick\\s+cave\\s+(?:and|&)\\s+the\\s+bad\\s+seeds",
    "tom\\s+petty\\s+(?:and|&)\\s+the\\s+heartbreakers",
    "bob\\s+marley\\s+(?:and|&)\\s+the\\s+wailers",
    "florence\\s+(?:and|&|\\+)\\s+the\\s+machine",
    "huey\\s+lewis\\s+(?:and|&)\\s+the\\s+news",
    "echo\\s+(?:and|&)\\s+the\\s+bunnymen",
    "zez[eé]\\s+di\\s+camargo\\s+e\\s+luciano",
    "crosby,?\\s+stills,?\\s+nash\\s+(?:and|&)\\s+young",
    "emerson,?\\s+lake\\s+(?:and|&)\\s+palmer",
    "blood,?\\s+sweat\\s+(?:and|&)\\s+tears",
    "peter,?\\s+paul\\s+(?:and|&)\\s+mary",
    "earth,?\\s+wind\\s+(?:and|&)\\s+fire",
    "crosby,?\\s+stills\\s+(?:and|&)\\s+nash",
    "angus\\s+(?:and|&)\\s+julia\\s+stone",
    "milion[aá]rio\\s+e\\s+jos[eé]\\s+rico",
    "chit[aã]ozinho\\s+e\\s+xoror[oó]",
    "ike\\s+(?:and|&)\\s+tina\\s+turner",
    "simon\\s+(?:and|&)\\s+garfunkel",
    "kool\\s+(?:and|&)\\s+the\\s+gang",
    "belle\\s+(?:and|&)\\s+sebastian",
    "claudinho\\s+e\\s+buchecha",
    "fernando\\s+e\\s+sorocaba",
    "henrique\\s+e\\s+juliano",
    "pride\\s+(?:and|&)\\s+prejudice",
    "young\\s+(?:and|&)\\s+beautiful",
    "smoke\\s+(?:and|&)\\s+mirrors",
    "leandro\\s+e\\s+leonardo",
    "maiara\\s+e\\s+mara[ií]sa",
    "eduardo\\s+e\\s+m[oô]nica",
    "mumford\\s+(?:and|&)\\s+sons",
    "fast\\s+(?:and|&)\\s+furious",
    "flesh\\s+(?:and|&)\\s+blood",
    "rhythm\\s+(?:and|&)\\s+blues",
    "salt\\s+(?:and|&)\\s+pepper",
    "bread\\s+(?:and|&)\\s+butter",
    "brooks\\s+(?:and|&)\\s+dunn",
    "matheus\\s+e\\s+kauan",
    "simone\\s+e\\s+simaria",
    "bruno\\s+e\\s+marrone",
    "jorge\\s+e\\s+mateus",
    "tonico\\s+e\\s+tinoco",
    "garota\\s+de\\s+ipanema",
    "aquarela\\s+do\\s+brasil",
    "chega\\s+de\\s+saudade",
    "[aá]guas\\s+de\\s+mar[cç]o",
    "faroeste\\s+caboclo",
    "tempo\\s+e\\s+espa[cç]o",
    "alma\\s+e\\s+cora[cç][aã]o",
    "guns\\s+(?:and|&)\\s+roses",
    "rock\\s+(?:and|&|'n')\\s+roll",
    "hall\\s+(?:and|&)\\s+oates",
    "tegan\\s+(?:and|&)\\s+sara",
    "sonny\\s+(?:and|&)\\s+cher",
    "iron\\s+(?:and|&)\\s+wine",
    "hide\\s+(?:and|&)\\s+seek",
    "black\\s+(?:and|&)\\s+white",
    "day\\s+(?:and|&)\\s+night",
    "life\\s+(?:and|&)\\s+death",
    "fire\\s+(?:and|&)\\s+ice",
    "love\\s+(?:and|&)\\s+hate",
    "back\\s+(?:and|&)\\s+forth",
    "peace\\s+(?:and|&)\\s+love",
    "heart\\s+(?:and|&)\\s+soul",
    "body\\s+(?:and|&)\\s+soul",
    "cat\\s+(?:and|&)\\s+mouse",
    "here\\s+(?:and|&)\\s+there",
    "now\\s+(?:and|&)\\s+then",
    "sandy\\s+e\\s+j[uú]nior",
    "victor\\s+e\\s+l[eé]o",
    "romeu\\s+e\\s+julieta",
    "pais\\s+e\\s+filhos",
    "fogo\\s+e\\s+paix[aã]o",
    "branco\\s+e\\s+preto",
    "preto\\s+e\\s+branco",
    "carne\\s+e\\s+osso",
    "noite\\s+e\\s+dia",
    "vida\\s+e\\s+morte",
    "p[aã]o\\s+e\\s+circo",
    "paz\\s+e\\s+amor",
    "sol\\s+e\\s+chuva",
    "c[eé]u\\s+e\\s+mar",
    "amor\\s+e\\s+f[eé]",
    "sam\\s+(?:and|&)\\s+dave",
    "she\\s+(?:and|&)\\s+him",
    "tom\\s+(?:and|&)\\s+jerry",
    "up\\s+(?:and|&)\\s+down",
    "you\\s+(?:and|&)\\s+i",
    "me\\s+(?:and|&)\\s+you",
    "to\\s+(?:and|&)\\s+fro",
    "in\\s+(?:and|&)\\s+out",
    "up\\s+(?:and|&)\\s+out",
  ];
  const protectedRe = new RegExp(`\\b(?:${protectedPatterns.join("|")})\\b`, "gi");
  const placeholders = new Map<string, string>();
  const masked = working.replace(protectedRe, (match) => {
    const token = `__UDECK_PROT_${placeholders.size}__`;
    placeholders.set(token, match);
    return token;
  });
  const restore = (text: string) => {
    let out = text;
    for (const [token, orig] of placeholders.entries()) out = out.replaceAll(token, orig);
    return out;
  };
  const stopwords = new Set([
    "a", "o", "as", "os", "um", "uma", "uns", "umas", "e", "ou", "de", "da", "do", "das", "dos",
    "em", "na", "no", "nas", "nos", "com", "sem", "por", "para", "pra", "pro", "ao", "aos",
    "the", "an", "and", "or", "of", "in", "on", "at", "to", "for", "by", "with", "from",
    "me", "my", "i", "you", "eu", "tu", "vc", "ele", "ela", "se", "te", "it", "is", "be", "am", "are",
  ]);
  const numericItemRe = /^(?:(?:a|o|as|os|the|faixa|track)\s+)?\d{1,2}$/i;
  const isShortStop = (side: string) => {
    const r = restore(side).replace(/^["'\s.,]+|["'\s.,]+$/g, "");
    if (!r) return true;
    if (numericItemRe.test(r)) return true;
    const words = r.split(/\s+/);
    if (words.length !== 1) return false;
    const norm = normalizeText(words[0]);
    return !norm || stopwords.has(norm);
  };
  const isInvalidInferredArtist = (candidate: string) => {
    const norm = normalizeText(candidate);
    if (!norm) return true;
    if (numericItemRe.test(candidate.trim())) return true;
    const words = norm.split(/\s+/).filter(Boolean);
    if (words.length === 0) return true;
    return words.every((w) => stopwords.has(w) || /^\d+$/.test(w));
  };

  let coarse = masked.split(/[;\n,]+/).map((p) => p.trim()).filter(Boolean);
  if (coarse.length > 1) {
    coarse = coarse
      .map((p, idx) => (idx > 0 ? p.replace(/^(?:and|e|&)\s+/i, "").trim() : p))
      .filter(Boolean);
  }

  const segments: string[] = [];
  for (const piece of coarse) {
    const parts = piece.split(/(\s+(?:and|e|&)\s+)/i);
    if (parts.length === 1) {
      const s = piece.replace(/^["'\s]+|["'\s]+$/g, "");
      if (s) segments.push(s);
      continue;
    }
    let current = parts[0];
    for (let i = 1; i < parts.length; i += 2) {
      const delim = parts[i];
      const nxt = parts[i + 1] ?? "";
      if (isShortStop(current) || isShortStop(nxt)) {
        current = `${current}${delim}${nxt}`;
      } else {
        const s = current.replace(/^["'\s]+|["'\s]+$/g, "");
        if (s) segments.push(s);
        current = nxt;
      }
    }
    const last = current.replace(/^["'\s]+|["'\s]+$/g, "");
    if (last) segments.push(last);
  }

  if (segments.length < 2) return null;

  const resolved: string[] = [];
  let sharedArtistOut: string | null = null;
  let artistInferred = false;
  if (leadingArtist) {
    sharedArtistOut = leadingArtist;
    for (const seg of segments) {
      const item = restore(seg).replace(/^["'\s]+|["'\s]+$/g, "");
      if (!item) continue;
      resolved.push(/\s[-–—]\s/.test(item) ? item : `${leadingArtist} - ${item}`);
    }
  } else {
    const restoredSegments = segments
      .map((s) => restore(s).replace(/^["'\s]+|["'\s]+$/g, ""))
      .filter(Boolean);
    const normKnown = [...new Set(knownArtists.map((a) => normalizeText(a)).filter((a) => a.length >= 2))]
      .sort((a, b) => b.length - a.length);
    const normKnownSet = new Set(normKnown);
    let d1Candidate: { resolved: string[]; artist: string } | null = null;
    if (normKnown.length > 0 && restoredSegments.length >= 2) {
      let prefixMatch: { len: number; artist: string; firstTitle: string } | null = null;
      const first = restoredSegments[0];
      if (!/\s[-–—]\s/.test(first)) {
        const firstWords = first.split(/\s+/);
        const normFirst = normalizeText(first);
        for (const na of normKnown) {
          if (!normFirst.startsWith(`${na} `)) continue;
          for (let idx = 1; idx < firstWords.length; idx++) {
            if (normalizeText(firstWords.slice(0, idx).join(" ")) === na) {
              const candArtist = firstWords.slice(0, idx).join(" ").replace(/^["'\s]+|["'\s]+$/g, "");
              const firstTitle = firstWords.slice(idx).join(" ").replace(/^["'\s]+|["'\s]+$/g, "");
              if (candArtist && firstTitle) {
                prefixMatch = { len: na.length, artist: candArtist, firstTitle };
              }
              break;
            }
          }
          if (prefixMatch) break;
        }
      }
      let suffixMatch: { len: number; artist: string; lastTitle: string } | null = null;
      const last = restoredSegments[restoredSegments.length - 1];
      if (!/\s[-–—]\s/.test(last)) {
        const lastWords = last.split(/\s+/);
        const normLast = normalizeText(last);
        for (const na of normKnown) {
          if (!normLast.endsWith(` ${na}`)) continue;
          for (let idx = 1; idx < lastWords.length; idx++) {
            if (normalizeText(lastWords.slice(idx).join(" ")) === na) {
              const candArtist = lastWords.slice(idx).join(" ").replace(/^["'\s]+|["'\s]+$/g, "");
              const lastTitle = lastWords.slice(0, idx).join(" ").replace(/^["'\s]+|["'\s]+$/g, "");
              if (candArtist && lastTitle) {
                suffixMatch = { len: na.length, artist: candArtist, lastTitle };
              }
              break;
            }
          }
          if (suffixMatch) break;
        }
      }
      if (prefixMatch && (!suffixMatch || prefixMatch.len >= suffixMatch.len)) {
        const list = [`${prefixMatch.artist} - ${prefixMatch.firstTitle}`];
        for (const seg of restoredSegments.slice(1)) {
          list.push(/\s[-–—]\s/.test(seg) ? seg : `${prefixMatch.artist} - ${seg}`);
        }
        d1Candidate = { resolved: list, artist: prefixMatch.artist };
      } else if (suffixMatch) {
        const list: string[] = [];
        for (const seg of restoredSegments.slice(0, -1)) {
          list.push(/\s[-–—]\s/.test(seg) ? seg : `${suffixMatch.artist} - ${seg}`);
        }
        list.push(`${suffixMatch.artist} - ${suffixMatch.lastTitle}`);
        d1Candidate = { resolved: list, artist: suffixMatch.artist };
      }
    }

    const trailingMatch = segments[segments.length - 1].match(
      /^(.+?)\s+(?:do\s+artista|da\s+banda|dos|das|do|da|de|by)\s+(.+)$/i,
    );
    const hasDashEarlier = segments.slice(0, -1).some((s) => /\s[-–—]\s/.test(restore(s)));
    if (trailingMatch && !hasDashEarlier) {
      const lastSong = restore(trailingMatch[1]).replace(/^["'\s]+|["'\s]+$/g, "");
      const sharedArtist = restore(trailingMatch[2]).replace(/^["'\s]+|["'\s]+$/g, "");
      if (lastSong && sharedArtist) {
        if (d1Candidate && !normKnownSet.has(normalizeText(sharedArtist))) {
          sharedArtistOut = d1Candidate.artist;
          resolved.push(...d1Candidate.resolved);
        } else {
          sharedArtistOut = sharedArtist;
          for (const seg of segments.slice(0, -1)) {
            const song = restore(seg).replace(/^["'\s]+|["'\s]+$/g, "");
            if (song) resolved.push(`${sharedArtist} - ${song}`);
          }
          resolved.push(`${sharedArtist} - ${lastSong}`);
        }
      }
    }
    if (resolved.length === 0) {
      const firstRestored = restore(segments[0]).replace(/^["'\s]+|["'\s]+$/g, "");
      const leadDash = firstRestored.match(/^(.+?)\s+[-–—]\s+(.+)$/);
      const otherHasDash = segments.slice(1).some((s) => /\s[-–—]\s/.test(restore(s)));
      if (leadDash && !otherHasDash) {
        const sharedArtist = leadDash[1].replace(/^["'\s]+|["'\s]+$/g, "");
        const firstSong = leadDash[2].replace(/^["'\s]+|["'\s]+$/g, "");
        if (sharedArtist && firstSong) {
          sharedArtistOut = sharedArtist;
          resolved.push(`${sharedArtist} - ${firstSong}`);
          for (const seg of segments.slice(1)) {
            const song = restore(seg).replace(/^["'\s]+|["'\s]+$/g, "");
            if (song) resolved.push(`${sharedArtist} - ${song}`);
          }
        }
      }
    }
    if (resolved.length === 0) {
      if (d1Candidate) {
        sharedArtistOut = d1Candidate.artist;
        resolved.push(...d1Candidate.resolved);
      }

      // Pattern D2: asymmetry heuristic without library
      if (resolved.length === 0 && restoredSegments.length >= 2 && !restoredSegments.some((s) => /\s[-–—]\s/.test(s))) {
        const firstWords = restoredSegments[0].split(/\s+/);
        const restLens = restoredSegments.slice(1).map((s) => s.split(/\s+/).length);
        if (
          restLens.length > 0 &&
          restLens.every((ln) => ln >= 1 && ln <= 2) &&
          (firstWords.length >= 3 || restoredSegments.length >= 3)
        ) {
          const k = Math.max(...restLens);
          const prefixLen = firstWords.length - k;
          if (prefixLen >= 1 && prefixLen <= 4) {
            const sharedArtist = firstWords.slice(0, prefixLen).join(" ").replace(/^["'\s]+|["'\s]+$/g, "");
            const firstTitle = firstWords.slice(prefixLen).join(" ").replace(/^["'\s]+|["'\s]+$/g, "");
            if (sharedArtist && firstTitle && !isInvalidInferredArtist(sharedArtist)) {
              sharedArtistOut = sharedArtist;
              artistInferred = true;
              resolved.push(`${sharedArtist} - ${firstTitle}`);
              for (const seg of restoredSegments.slice(1)) {
                resolved.push(`${sharedArtist} - ${seg}`);
              }
            }
          }
        }
        if (resolved.length === 0) {
          const lastWords = restoredSegments[restoredSegments.length - 1].split(/\s+/);
          const earlierLens = restoredSegments.slice(0, -1).map((s) => s.split(/\s+/).length);
          if (
            earlierLens.length > 0 &&
            earlierLens.every((ln) => ln >= 1 && ln <= 2) &&
            (lastWords.length >= 3 || restoredSegments.length >= 3)
          ) {
            const k = Math.max(...earlierLens);
            const suffixLen = lastWords.length - k;
            if (suffixLen >= 1 && suffixLen <= 4) {
              const sharedArtist = lastWords.slice(k).join(" ").replace(/^["'\s]+|["'\s]+$/g, "");
              const lastTitle = lastWords.slice(0, k).join(" ").replace(/^["'\s]+|["'\s]+$/g, "");
              if (sharedArtist && lastTitle && !isInvalidInferredArtist(sharedArtist)) {
                sharedArtistOut = sharedArtist;
                artistInferred = true;
                for (const seg of restoredSegments.slice(0, -1)) {
                  resolved.push(`${sharedArtist} - ${seg}`);
                }
                resolved.push(`${sharedArtist} - ${lastTitle}`);
              }
            }
          }
        }
      }
    }
    if (resolved.length === 0) {
      for (const seg of segments) {
        const item = restore(seg).replace(/^["'\s]+|["'\s]+$/g, "");
        if (item) resolved.push(item);
      }
    }
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const item of resolved) {
    const key = normalizeText(item);
    if (key && !seen.has(key)) {
      seen.add(key);
      deduped.push(item);
    }
  }
  return deduped.length >= 2
    ? { queries: deduped, sharedArtist: sharedArtistOut, artistInferred }
    : null;
}

let mockYtdlpCookiesStatus: YtdlpCookiesStatus = {
  configured: false,
  entryCount: 0,
  updatedAtMs: null,
};

function countMockNetscapeCookies(content: string): number {
  if (!content.trim()) {
    throw new Error("O arquivo de cookies está vazio.");
  }
  let count = 0;
  let hasYoutube = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const effective = trimmed.startsWith("#HttpOnly_")
      ? trimmed.slice("#HttpOnly_".length)
      : trimmed.startsWith("#")
        ? null
        : trimmed;
    if (!effective) continue;
    const cols = effective.split("\t");
    if (cols.length !== 7 || !cols[0]?.trim() || !cols[5]?.trim()) continue;
    count++;
    const domain = cols[0].trim().replace(/^\./, "").toLowerCase();
    if (
      domain === "youtube.com" ||
      domain.endsWith(".youtube.com") ||
      domain === "youtu.be" ||
      domain.endsWith(".youtu.be") ||
      domain === "google.com" ||
      domain.endsWith(".google.com")
    ) {
      hasYoutube = true;
    }
  }
  if (count === 0) {
    throw new Error(
      "Formato inválido: selecione ou cole um arquivo cookies.txt no formato Netscape (7 colunas separadas por Tab).",
    );
  }
  if (!hasYoutube) {
    throw new Error(
      "Nenhum cookie do YouTube encontrado no arquivo. Exporte os cookies enquanto estiver conectado em youtube.com.",
    );
  }
  return count;
}

export const mockEngine: PrototypePlaybackEngine = {
  async search(query, limit = 3, signal, _refresh = false, chatId = null) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    await Promise.resolve();
    const ctx = chatId ? (loadDemoChatContexts()[chatId] ?? {}) : {};
    const effectiveQuery = applyChatContextToQuery(query, ctx);
    const cleaned = stripCommandWords(effectiveQuery) || effectiveQuery.trim();
    const norm = normalizeText(cleaned);

    const rejectedIds = new Set<string>();
    if (chatId) {
      for (const ev of loadDemoChatEvents()) {
        if (ev.chatId === chatId && ev.type === "none_of_these") {
          for (const id of ev.payload.rejectedIds) rejectedIds.add(id);
        }
      }
    }

    let rawItems: SearchResult[];
    if (isMockGibberish(norm)) {
      rawItems = [
        { id: `unrelated-1-${norm}`, title: "Chill Lofi Beats Audio", channel: "Ambient Hub", duration_sec: 185, url: "mock://unrelated-1", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
        { id: `unrelated-2-${norm}`, title: "Morning Rain Soundscape", channel: "Nature Sounds", duration_sec: 240, url: "mock://unrelated-2", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
        { id: `unrelated-3-${norm}`, title: "Top Instrumental Mix 2025", channel: "Mix Channel", duration_sec: 210, url: "mock://unrelated-3", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
      ];
    } else {
      const baseList: SearchResult[] = [
        ...results,
        { id: "r4", title: "Under Pressure (Acoustic Studio)", channel: ctx.artist?.trim() || "Archive Acoustic", duration_sec: 236, url: "mock://acoustic", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
        { id: "r5", title: "Under Pressure (Vinyl Rip)", channel: ctx.artist?.trim() || "Vinyl Club", duration_sec: 249, url: "mock://vinyl", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
        { id: "r6", title: "Under Pressure (Radio Edit)", channel: ctx.artist?.trim() || "FM Classics", duration_sec: 221, url: "mock://radio", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
        { id: "r7", title: "Under Pressure (BBC Session)", channel: ctx.artist?.trim() || "Session Archive", duration_sec: 244, url: "mock://bbc", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
        { id: "r8", title: "Under Pressure (2011 Remaster)", channel: ctx.artist?.trim() || "Remaster Vault", duration_sec: 247, url: "mock://remaster-2011", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
      ];
      rawItems = baseList.map((result) => ({
        ...result,
        id: result.id,
        channel: ctx.artist?.trim() ? ctx.artist.trim() : result.channel,
        title: result.title.replace("Under Pressure", cleaned || "Under Pressure"),
      }));
    }

    const filtered = filterRejectedCandidates(rawItems, rejectedIds)
      .slice(0, limit)
      .map((item) => {
        const lowerChannel = (item.channel ?? "").trim().toLowerCase();
        return {
          ...item,
          candidate_id: item.candidate_id ?? `mock-cand-${item.id}`,
          is_topic: Boolean(
            item.is_topic || lowerChannel.endsWith("- topic") || lowerChannel.endsWith("- tema"),
          ),
        };
      });
    if (chatId) {
      appendDemoChatEvent({
        chatId,
        type: "search_performed",
        actor: "user",
        payload: { query: effectiveQuery, normalizedQuery: norm, mode: "track" },
      });
      appendDemoChatEvent({
        chatId,
        type: "candidates_shown",
        actor: "engine",
        payload: {
          candidates: filtered.slice(0, 3).map((item, idx) => ({
            id: item.id,
            title: item.title,
            artist: item.channel,
            durationSec: item.duration_sec,
            similarity: Math.max(0.5, Number((0.95 - idx * 0.08).toFixed(2))),
          })),
        },
      });
    }
    return filtered;
  },
  async getCandidateEmbed(_candidateId, signal) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    return { embed_url: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0" };
  },
  async getCandidateAudioPreview(_candidateId, signal) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    return new Blob([new Uint8Array(64)], { type: "audio/mp4" });
  },
  async startDownload(input) {
    await Promise.resolve();
    const createdAt = new Date().toISOString();
    activity.unshift({ id: `mock-download-${activity.length}`, action: "download", targets: [input.title ?? input.query], before_state: {}, created_at: createdAt, expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(), undone: false });
    const replaceTrackId = input.replaceTrackId ?? input.replace_track_id ?? null;
    const shouldDemonstrateFailure = input.query.toLocaleLowerCase("pt-BR").includes("falha simulada");
    const normQuery = normalizeText(input.query);
    const hasReviewTrigger =
      !input.source_url ||
      normQuery.includes("power in the blood") ||
      normQuery.includes("ambiguous") ||
      normQuery.includes("ambiguo") ||
      normQuery.includes("already in library") ||
      normQuery.includes("ja na biblioteca") ||
      normQuery.includes("duration mismatch") ||
      normQuery.includes("duracao") ||
      normQuery.includes("no confident match") ||
      normQuery.includes("sem correspondencia");

    if (!shouldDemonstrateFailure && hasReviewTrigger) {
      const match = autoResolveMockTrack(input.query, {
        checkLibrary:
          !replaceTrackId &&
          (!input.source_url || normQuery.includes("already in library") || normQuery.includes("ja na biblioteca")),
      });
      if (!match.matched && match.reviewReason) {
        const reviewJob: DownloadJob = {
          job_id: `mock-job-${nextMockJobId++}`,
          query: input.query,
          source_url: "",
          format: input.format ?? "m4a",
          status: "needs_review",
          stage: "needs_review",
          progress_pct: 0,
          progress: null,
          album_batch_id: input.batchId ?? null,
          batchId: input.batchId ?? null,
          chatId: input.chatId ?? null,
          replace_track_id: replaceTrackId,
          replaceTrackId,
          attempt: 1,
          needs_review_candidates: match.candidates,
          reviewReason: match.reviewReason,
          reviewMessage: match.reviewMessage ?? DEFAULT_REVIEW_MESSAGES[match.reviewReason],
          existingTrackId: match.existingTrackId ?? null,
          staleCandidates: false,
          log_tail: match.logLine ? [match.logLine] : [],
          output_path: "",
          error_message: null,
          errorCode: null,
          errorMessage: null,
          created_at: createdAt,
        };
        mockJobs.unshift(reviewJob);
        emitMockJob(reviewJob);
        emitReviewEventsForJob(reviewJob);
        return reviewJob;
      }
    }

    const errMsg = shouldDemonstrateFailure ? "Falha simulada para demonstrar a nova tentativa." : null;
    const job: DownloadJob = {
      job_id: `mock-job-${nextMockJobId++}`,
      query: input.query,
      source_url: input.source_url,
      format: input.format ?? "m4a",
      status: shouldDemonstrateFailure ? "error" : "queued",
      progress_pct: 0,
      album_batch_id: input.batchId ?? null,
      batchId: input.batchId ?? null,
      chatId: input.chatId ?? null,
      replace_track_id: replaceTrackId,
      replaceTrackId,
      attempt: 1,
      output_path: `Music/${input.title ?? input.query}`,
      error_message: errMsg,
      errorCode: shouldDemonstrateFailure ? "SIMULATED_ERROR" : null,
      errorMessage: errMsg,
      created_at: createdAt,
    };
    mockJobs.unshift(job);
    emitMockJob(job);
    if (job.chatId) {
      appendDemoChatEvent({
        chatId: job.chatId,
        type: "download_queued",
        actor: "engine",
        refJobId: job.job_id,
        payload: { query: job.query, format: job.format, attempt: job.attempt ?? 1 },
      });
      if (shouldDemonstrateFailure) {
        appendDemoChatEvent({
          chatId: job.chatId,
          type: "download_failed",
          actor: "engine",
          refJobId: job.job_id,
          payload: {
            query: job.query,
            errorCode: "SIMULATED_ERROR",
            errorMessage: errMsg ?? "Falha simulada",
            attempt: job.attempt ?? 1,
          },
        });
      }
    }
    return job;
  },
  async cancelDownload(jobId) {
    const job = mockJobs.find((item) => item.job_id === jobId);
    if (!job) throw new Error("Unknown mock download job");
    const canceled = { ...job, status: "canceled" as const, error_message: "Canceled in demo" };
    mockJobs[mockJobs.indexOf(job)] = canceled;
    emitMockJob(canceled);
    if (canceled.chatId) {
      appendDemoChatEvent({
        chatId: canceled.chatId,
        type: "download_cancelled",
        actor: "user",
        refJobId: canceled.job_id,
        payload: { query: canceled.query },
      });
    }
    return canceled;
  },
  async retryJob(jobId) {
    const idx = mockJobs.findIndex((item) => item.job_id === jobId);
    if (idx < 0) throw new Error("Unknown mock download job");
    const current = mockJobs[idx];
    const retried: DownloadJob = {
      ...current,
      status: "queued",
      stage: "queued",
      progress_pct: 0,
      progress: 0,
      attempt: (current.attempt ?? 1) + 1,
      output_path: "",
      error_message: null,
      errorCode: null,
      errorMessage: null,
    };
    mockJobs[idx] = retried;
    emitMockJob(retried);
    if (retried.chatId) {
      appendDemoChatEvent({
        chatId: retried.chatId,
        type: "download_retried",
        actor: "user",
        refJobId: retried.job_id,
        payload: { query: retried.query, attempt: retried.attempt ?? 2 },
      });
    }
    setTimeout(() => {
      const latestIdx = mockJobs.findIndex((item) => item.job_id === jobId);
      if (latestIdx < 0 || mockJobs[latestIdx].status !== "queued") return;
      const doneJob: DownloadJob = {
        ...mockJobs[latestIdx],
        status: "done",
        stage: "done",
        progress_pct: 100,
        progress: 100,
        output_path: `Music/${mockJobs[latestIdx].query}.${mockJobs[latestIdx].format}`,
      };
      mockJobs[latestIdx] = doneJob;
      const doneReplaceId = doneJob.replaceTrackId ?? doneJob.replace_track_id ?? null;
      if (doneReplaceId) {
        const oldIdx = library.findIndex((t) => t.id === doneReplaceId);
        if (oldIdx >= 0) {
          const [removed] = library.splice(oldIdx, 1);
          activity.unshift({
            id: `mock-trash-${Date.now()}-${nextMockEventId++}`,
            action: "move_to_trash",
            targets: [removed.artist ? `${removed.artist} - ${removed.title}` : removed.title],
            before_state: { tracks: [structuredClone(removed)] },
            created_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
            undone: false,
          });
        }
        removeTracksFromMockQueue([doneReplaceId]);
      }
      emitMockJob(doneJob);
      if (doneJob.chatId) {
        appendDemoChatEvent({
          chatId: doneJob.chatId,
          type: "download_completed",
          actor: "engine",
          refJobId: doneJob.job_id,
          payload: { query: doneJob.query, relativePath: doneJob.output_path },
        });
      }
    }, 60);
    return retried;
  },
  async retryDownload(jobId) {
    return this.retryJob(jobId);
  },
  async retryFailed(batchId) {
    const failed = mockJobs.filter(
      (j) => (j.batchId ?? j.album_batch_id) === batchId && ["error", "failed", "interrupted"].includes(j.status)
    );
    const results: DownloadJob[] = [];
    for (const j of failed) {
      results.push(await this.retryJob(j.job_id));
    }
    return results.length > 0
      ? results
      : mockJobs.filter((j) => (j.batchId ?? j.album_batch_id) === batchId);
  },
  async retryAllFailedDownloads() {
    const targets = mockJobs.filter((j) => ["error", "failed", "interrupted"].includes(j.status));
    const retried: DownloadJob[] = [];
    for (const j of targets) {
      retried.push(await this.retryJob(j.job_id));
    }
    return retried;
  },
  async skipJob(jobId) {
    const idx = mockJobs.findIndex((item) => item.job_id === jobId);
    if (idx < 0) throw new Error("Unknown mock download job");
    const current = mockJobs[idx];
    const skipped: DownloadJob = {
      ...current,
      status: "skipped",
      stage: "skipped",
      reviewReason: null,
      reviewMessage: null,
      needs_review_candidates: null,
      staleCandidates: false,
      error_message: null,
      errorCode: null,
      errorMessage: null,
    };
    mockJobs[idx] = skipped;
    emitMockJob(skipped);
    if (skipped.chatId) {
      appendDemoChatEvent({
        chatId: skipped.chatId,
        type: "download_skipped",
        actor: "user",
        refJobId: skipped.job_id,
        payload: { query: skipped.query },
      });
    }
    return skipped;
  },
  async resolveReview(jobId: string, action: ReviewAction): Promise<DownloadJob> {
    const parsedAction = ReviewActionSchema.parse(action);
    const idx = mockJobs.findIndex((item) => item.job_id === jobId);
    if (idx < 0) throw new Error("Trabalho de download não encontrado.");
    const current = mockJobs[idx];

    if (parsedAction.type === "skip" || parsedAction.type === "keep_existing") {
      const skipped: DownloadJob = {
        ...current,
        status: "skipped",
        stage: "skipped",
        source_url: "",
        reviewReason: null,
        reviewMessage: null,
        needs_review_candidates: null,
        staleCandidates: false,
        error_message: null,
        errorCode: null,
        errorMessage: null,
      };
      mockJobs[idx] = skipped;
      emitMockJob(skipped);
      if (skipped.chatId) {
        appendDemoChatEvent({
          chatId: skipped.chatId,
          type: "download_skipped",
          actor: "user",
          refJobId: skipped.job_id,
          payload: { query: skipped.query },
        });
      }
      return skipped;
    }

    if (parsedAction.type === "download_anyway") {
      const queued: DownloadJob = {
        ...current,
        status: "queued",
        stage: "queued",
        source_url: "",
        progress_pct: 0,
        progress: 0,
        attempt: (current.attempt ?? 1) + 1,
        reviewReason: null,
        reviewMessage: null,
        needs_review_candidates: null,
        staleCandidates: false,
        error_message: null,
        errorCode: null,
        errorMessage: null,
      };
      mockJobs[idx] = queued;
      emitMockJob(queued);
      if (queued.chatId) {
        appendDemoChatEvent({
          chatId: queued.chatId,
          type: "download_queued",
          actor: "user",
          refJobId: queued.job_id,
          payload: { query: queued.query, format: queued.format, attempt: queued.attempt ?? 1 },
        });
      }
      scheduleMockJobCompletion(queued.job_id);
      return queued;
    }

    if (parsedAction.type === "pick") {
      const candidates = current.needs_review_candidates ?? [];
      const chosenPos = candidates.findIndex((c) => c.id === parsedAction.candidateId);
      const hasMetadata = mockCandidateMetadata.has(parsedAction.candidateId);
      if (current.staleCandidates || !hasMetadata || chosenPos < 0) {
        const staleJob: DownloadJob = {
          ...current,
          status: "needs_review",
          stage: "needs_review",
          staleCandidates: true,
          needs_review_candidates: [],
          reviewMessage: "As opções anteriores expiraram.",
        };
        mockJobs[idx] = staleJob;
        emitMockJob(staleJob);
        return staleJob;
      }

      const chosen = candidates[chosenPos];
      const metaRaw = mockCandidateMetadata.get(parsedAction.candidateId);
      const metaTitle = metaRaw ? (JSON.parse(metaRaw) as { title?: string }).title : undefined;
      const resolvedTitle = chosen?.title || metaTitle || current.query;

      if (current.chatId) {
        appendDemoChatEvent({
          chatId: current.chatId,
          type: "candidate_selected",
          actor: "user",
          refJobId: current.job_id,
          payload: {
            chosenId: parsedAction.candidateId,
            position: Math.max(0, chosenPos),
            title: resolvedTitle,
          },
        });
      }

      const queued: DownloadJob = {
        ...current,
        status: "queued",
        stage: "queued",
        source_url: "",
        progress_pct: 0,
        progress: 0,
        attempt: (current.attempt ?? 1) + 1,
        reviewReason: null,
        reviewMessage: null,
        needs_review_candidates: null,
        staleCandidates: false,
        error_message: null,
        errorCode: null,
        errorMessage: null,
      };
      mockJobs[idx] = queued;
      emitMockJob(queued);
      if (queued.chatId) {
        appendDemoChatEvent({
          chatId: queued.chatId,
          type: "download_queued",
          actor: "engine",
          refJobId: queued.job_id,
          payload: { query: queued.query, format: queued.format, attempt: queued.attempt ?? 1 },
        });
      }
      scheduleMockJobCompletion(queued.job_id);
      return queued;
    }

    if (parsedAction.type === "none_of_these") {
      const currentCandidates = current.needs_review_candidates ?? [];
      const rejectedIds = currentCandidates.map((c) => c.id);
      const rejectedSet = rejectedReviewCandidatesByJob.get(current.job_id) ?? new Set<string>();
      for (const id of rejectedIds) rejectedSet.add(id);
      rejectedReviewCandidatesByJob.set(current.job_id, rejectedSet);

      const nextReason: ReviewReason =
        current.reviewReason === "already_in_library"
          ? "ambiguous"
          : (current.reviewReason ?? "no_confident_match");
      const nextAttempt = (current.attempt ?? 1) + 1;
      const nextCandidates = buildSyntheticReviewCandidates(
        current.query,
        nextReason,
        rejectedSet,
        nextAttempt,
      );

      const updated: DownloadJob = {
        ...current,
        status: "needs_review",
        stage: "needs_review",
        source_url: "",
        attempt: nextAttempt,
        reviewReason: nextReason,
        reviewMessage: "Novas opções encontradas. Escolha uma ou refine a busca.",
        needs_review_candidates: nextCandidates,
        staleCandidates: false,
      };
      mockJobs[idx] = updated;
      emitMockJob(updated);
      if (updated.chatId) {
        appendDemoChatEvent({
          chatId: updated.chatId,
          type: "none_of_these",
          actor: "user",
          refJobId: updated.job_id,
          payload: { rejectedIds },
        });
        appendDemoChatEvent({
          chatId: updated.chatId,
          type: "candidates_shown",
          actor: "engine",
          refJobId: updated.job_id,
          payload: {
            candidates: nextCandidates.slice(0, 3).map((c, cIdx) => ({
              id: c.id,
              title: c.title,
              artist: c.artist || c.channel || "Artista",
              durationSec: c.durationSec ?? c.duration_sec ?? null,
              similarity: c.similarity ?? Math.max(0.4, Number((0.86 - cIdx * 0.05).toFixed(2))),
            })),
          },
        });
      }
      return updated;
    }

    if (parsedAction.type === "refine") {
      const refinedQuery = parsedAction.query.trim();
      const rejectedSet = rejectedReviewCandidatesByJob.get(current.job_id) ?? new Set<string>();
      const nextAttempt = (current.attempt ?? 1) + 1;

      if (current.chatId) {
        appendDemoChatEvent({
          chatId: current.chatId,
          type: "search_refined",
          actor: "user",
          refJobId: current.job_id,
          payload: { query: refinedQuery, excludedCount: rejectedSet.size },
        });
      }

      const match = autoResolveMockTrack(refinedQuery, {
        excludeIds: rejectedSet,
        checkLibrary: current.reviewReason !== "already_in_library",
        attempt: nextAttempt,
      });

      if (!match.matched && match.reviewReason) {
        const updatedReview: DownloadJob = {
          ...current,
          query: refinedQuery,
          source_url: "",
          status: "needs_review",
          stage: "needs_review",
          attempt: nextAttempt,
          reviewReason: match.reviewReason,
          reviewMessage: match.reviewMessage ?? DEFAULT_REVIEW_MESSAGES[match.reviewReason],
          needs_review_candidates: match.candidates,
          existingTrackId: match.existingTrackId ?? null,
          staleCandidates: false,
        };
        mockJobs[idx] = updatedReview;
        emitMockJob(updatedReview);
        emitReviewEventsForJob(updatedReview);
        return updatedReview;
      }

      const queued: DownloadJob = {
        ...current,
        query: refinedQuery,
        source_url: "",
        status: "queued",
        stage: "queued",
        progress_pct: 0,
        progress: 0,
        attempt: nextAttempt,
        reviewReason: null,
        reviewMessage: null,
        needs_review_candidates: null,
        staleCandidates: false,
        error_message: null,
        errorCode: null,
        errorMessage: null,
      };
      mockJobs[idx] = queued;
      emitMockJob(queued);
      if (queued.chatId) {
        appendDemoChatEvent({
          chatId: queued.chatId,
          type: "download_queued",
          actor: "engine",
          refJobId: queued.job_id,
          payload: { query: queued.query, format: queued.format, attempt: nextAttempt },
        });
      }
      scheduleMockJobCompletion(queued.job_id);
      return queued;
    }

    // parsedAction.type === "retry"
    const nextAttempt = (current.attempt ?? 1) + 1;
    if (current.chatId) {
      appendDemoChatEvent({
        chatId: current.chatId,
        type: "download_retried",
        actor: "user",
        refJobId: current.job_id,
        payload: { query: current.query, attempt: nextAttempt },
      });
    }

    if (current.staleCandidates && current.reviewReason && current.reviewReason !== "already_in_library") {
      const rejectedSet = rejectedReviewCandidatesByJob.get(current.job_id) ?? new Set<string>();
      const refreshedCandidates = buildSyntheticReviewCandidates(
        current.query,
        current.reviewReason,
        rejectedSet,
        nextAttempt,
      );
      const refreshed: DownloadJob = {
        ...current,
        status: "needs_review",
        stage: "needs_review",
        source_url: "",
        attempt: nextAttempt,
        needs_review_candidates: refreshedCandidates,
        reviewMessage: DEFAULT_REVIEW_MESSAGES[current.reviewReason],
        staleCandidates: false,
      };
      mockJobs[idx] = refreshed;
      emitMockJob(refreshed);
      emitReviewEventsForJob(refreshed);
      return refreshed;
    }

    const queued: DownloadJob = {
      ...current,
      status: "queued",
      stage: "queued",
      source_url: "",
      progress_pct: 0,
      progress: 0,
      attempt: nextAttempt,
      reviewReason: null,
      reviewMessage: null,
      needs_review_candidates: null,
      staleCandidates: false,
      error_message: null,
      errorCode: null,
      errorMessage: null,
    };
    mockJobs[idx] = queued;
    emitMockJob(queued);
    scheduleMockJobCompletion(queued.job_id);
    return queued;
  },
  async listDownloads() {
    return mockJobs.map((j) => structuredClone(j));
  },
  async deleteDownloadJob(jobId) {
    const index = mockJobs.findIndex((item) => item.job_id === jobId && ["done", "error", "failed", "needs_review", "canceled", "skipped", "interrupted"].includes(item.status));
    if (index >= 0) mockJobs.splice(index, 1);
  },
  async clearDownloadLogs() {
    for (let i = mockJobs.length - 1; i >= 0; i -= 1) {
      if (["done", "error", "failed", "needs_review", "canceled", "skipped", "interrupted"].includes(mockJobs[i].status)) mockJobs.splice(i, 1);
    }
  },
  subscribeDownloads(onEvent) {
    downloadListeners.add(onEvent);
    mockJobs.forEach(onEvent);
    return () => { downloadListeners.delete(onEvent); };
  },
  async listLibrary(query = "") {
    return library.filter((track) => `${track.title} ${track.artist} ${track.album}`.toLowerCase().includes(query.toLowerCase()));
  },
  async queryLibrary(
    filters: Partial<LibraryFilters> = {},
    options: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {}
  ): Promise<LibraryQueryResult> {
    if (options.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const dupIds = new Set<string>();
    for (const grp of duplicateGroups) {
      for (const copy of grp.copies) {
        if (copy.track_id) dupIds.add(copy.track_id);
      }
    }
    return filterAndSortLibraryTracks(library, filters, {
      duplicateTrackIds: dupIds,
      cursor: options.cursor,
      limit: options.limit,
    });
  },
  async queryLibraryTrackIds(
    filters: Partial<LibraryFilters> = {},
    options: { signal?: AbortSignal } = {}
  ): Promise<string[]> {
    if (options.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const dupIds = new Set<string>();
    for (const grp of duplicateGroups) {
      for (const copy of grp.copies) {
        if (copy.track_id) dupIds.add(copy.track_id);
      }
    }
    return filterAndSortLibraryTrackIds(library, filters, {
      duplicateTrackIds: dupIds,
    });
  },
  async getIncompleteTagsCount(): Promise<number> {
    return library.filter((t) => t.status !== "missing" && !trackHasCompleteTags(t)).length;
  },
  async getTracksByIds(ids: string[]): Promise<Track[]> {
    if (ids.length === 0) return [];
    const wanted = new Set(ids);
    return library.filter((t) => wanted.has(t.id));
  },
  async refreshLibrary() {
    return [...library];
  },
  async removeTrackFromIndex(trackId) {
    const index = library.findIndex((item) => item.id === trackId);
    if (index >= 0) library.splice(index, 1);
  },
  async planTrashTracks(trackIds: string[]): Promise<PlanCard> {
    const uniqueIds = [...new Set(trackIds.map((id) => id.trim()).filter(Boolean))];
    const found = uniqueIds
      .map((id) => library.find((t) => t.id === id))
      .filter((t): t is Track => Boolean(t));
    if (found.length === 0) {
      throw new Error("Nenhuma faixa encontrada para mover para a lixeira.");
    }
    const items = found.map((t) => (t.artist ? `${t.artist} - ${t.title}` : t.title));
    const plan: PlanCard = {
      plan_id: `mock-trash-plan-${nextMockPlanId++}`,
      kind: "move_to_trash",
      title: "Plano · mover para .trash",
      items,
      expires_at: new Date(Date.now() + 900_000).toISOString(),
    };
    pendingMockTrashPlans.set(plan.plan_id, {
      plan,
      trackIds: found.map((t) => t.id),
    });
    return plan;
  },
  async executeTrashTracks(planId: string): Promise<ActivityLogEntry> {
    const pending = pendingMockTrashPlans.get(planId);
    if (!pending) throw new Error("Plano expirado ou desconhecido.");
    pendingMockTrashPlans.delete(planId);
    const idSet = new Set(pending.trackIds);
    const removedTracks: Track[] = [];
    for (let i = library.length - 1; i >= 0; i -= 1) {
      if (idSet.has(library[i].id)) {
        removedTracks.unshift(structuredClone(library[i]));
        library.splice(i, 1);
      }
    }
    const createdAt = new Date().toISOString();
    const entry: ActivityLogEntry = {
      id: `mock-trash-${Date.now()}-${nextMockEventId++}`,
      action: "move_to_trash",
      targets: removedTracks.map((t) => (t.artist ? `${t.artist} - ${t.title}` : t.title)),
      before_state: { tracks: removedTracks },
      created_at: createdAt,
      expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
      undone: false,
    };
    activity.unshift(entry);
    removeTracksFromMockQueue(removedTracks.map((t) => t.id));
    return entry;
  },
  async getCoverSettings(): Promise<{ square_crop: boolean }> {
    return { square_crop: mockCoverSquareCrop };
  },
  async saveCoverSettings(squareCrop: boolean): Promise<{ square_crop: boolean }> {
    mockCoverSquareCrop = Boolean(squareCrop);
    return { square_crop: mockCoverSquareCrop };
  },
  async getMusicBrainzDebugSettings(): Promise<{ enabled: boolean }> {
    return { enabled: mockMusicBrainzDebugEnabled };
  },
  async saveMusicBrainzDebugSettings(enabled: boolean): Promise<{ enabled: boolean }> {
    mockMusicBrainzDebugEnabled = enabled;
    return { enabled };
  },
  async planCoverBackfill(): Promise<PlanCard> {
    const candidates = library.filter((t) => t.status !== "missing" && !t.has_cover);
    const items = candidates.map((t) => (t.artist ? `${t.artist} - ${t.title}` : t.title));
    const plan: PlanCard = {
      plan_id: `mock-cover-plan-${nextMockPlanId++}`,
      kind: "embed_covers",
      title: "Plano · atualizar capas",
      items,
      expires_at: new Date(Date.now() + 900_000).toISOString(),
    };
    pendingMockCoverPlans.set(plan.plan_id, {
      plan,
      trackIds: candidates.map((t) => t.id),
    });
    return plan;
  },
  async executeCoverBackfill(planId: string): Promise<CoverBackfillResult> {
    const pending = pendingMockCoverPlans.get(planId);
    if (!pending) throw new Error("Plano expirado ou desconhecido.");
    pendingMockCoverPlans.delete(planId);
    const beforeSnapshots: Track[] = [];
    const updatedTargets: string[] = [];
    for (const id of pending.trackIds) {
      const idx = library.findIndex((t) => t.id === id);
      if (idx < 0) continue;
      const current = library[idx];
      if (current.status === "missing" || current.has_cover) continue;
      beforeSnapshots.push(structuredClone(current));
      const nextTrack: Track = {
        ...current,
        has_cover: true,
        coverRef: MOCK_BACKFILL_COVER_URI,
      };
      nextTrack.tagsComplete = deriveTrackTagsComplete(nextTrack);
      library[idx] = nextTrack;
      updatedTargets.push(current.artist ? `${current.artist} - ${current.title}` : current.title);
    }

    let activityId: string | null = null;
    if (beforeSnapshots.length > 0) {
      activityId = `mock-embed-cover-${Date.now()}-${nextMockEventId++}`;
      activity.unshift({
        id: activityId,
        action: "embed_cover",
        targets: updatedTargets,
        before_state: { tracks: beforeSnapshots },
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
        undone: false,
      });
    }
    return {
      activity_id: activityId,
      updated: beforeSnapshots.length,
      skipped_no_source: [],
      failed: [],
      total: pending.trackIds.length,
    };
  },
  async listDuplicates() { return duplicateGroups; },
  async listActivity() { return [...activity]; },
  async clearActivity() {
    const cleared = activity.length;
    activity.splice(0, activity.length);
    return { cleared };
  },
  async undoActivity(activityId) {
    const index = activityId
      ? activity.findIndex((item) => item.id === activityId && !item.undone)
      : activity.findIndex((item) => item.action !== "download" && !item.undone);
    const entry = activity[index];
    if (!entry) throw new Error("Unknown mock activity ID");
    if (
      (entry.action === "write_tags" ||
        entry.action === "embed_cover" ||
        (entry.action as string) === "embed_covers") &&
      Array.isArray(entry.before_state?.tracks)
    ) {
      const beforeTracks = entry.before_state.tracks as Track[];
      for (const prev of beforeTracks) {
        const libIdx = library.findIndex((t) => t.id === prev.id);
        if (libIdx >= 0) {
          library[libIdx] = {
            ...prev,
            has_cover: Boolean(prev.has_cover),
            coverRef: prev.coverRef ?? null,
            tagsComplete: deriveTrackTagsComplete(prev),
          };
        }
      }
    } else if ((entry.action === "move_to_trash" || entry.action === "cleanup") && Array.isArray(entry.before_state?.tracks)) {
      const removedTracks = entry.before_state.tracks as Track[];
      for (const prev of removedTracks) {
        if (!library.some((t) => t.id === prev.id)) {
          library.unshift({ ...prev, tagsComplete: deriveTrackTagsComplete(prev) });
        }
      }
    }
    const undoneEntry = { ...entry, undone: true };
    activity[index] = undoneEntry;
    return undoneEntry;
  },
  async planDuplicatesApply(groupId, actions: DuplicateAction[]): Promise<PlanCard> {
    const paths = duplicatePaths[groupId];
    if (!paths) throw new Error(`Unknown mock duplicate group: ${groupId}`);
    const items = actions.map((action) => {
      const path = paths[action.target_index];
      if (!path) throw new Error(`Unknown mock duplicate index: ${action.target_index}`);
      return path;
    });
    const plan: PlanCard = { plan_id: `mock-plan-${groupId}-${nextMockPlanId++}`, kind: "duplicates_apply", title: "Mover para .trash", items, expires_at: "2026-12-04T15:00:00Z" };
    pendingDuplicatePlans.set(plan.plan_id, plan);
    const grp = duplicateGroups.find((g) => g.group_id === groupId);
    const trashTrackIds = actions
      .filter((action) => action.type === "move_to_trash")
      .map((action) => grp?.copies.find((c) => c.index === action.target_index)?.track_id ?? null)
      .filter((tid): tid is string => Boolean(tid));
    if (trashTrackIds.length > 0) {
      pendingDuplicateTrashIds.set(plan.plan_id, trashTrackIds);
    }
    return plan;
  },
  async applyDuplicatesPlan(planId): Promise<ActivityLogEntry> {
    const plan = pendingDuplicatePlans.get(planId);
    if (!plan || plan.kind !== "duplicates_apply") throw new Error("Unknown mock duplicate plan");
    const trashTrackIds = pendingDuplicateTrashIds.get(planId) ?? [];
    pendingDuplicateTrashIds.delete(planId);
    if (trashTrackIds.length > 0) {
      const idSet = new Set(trashTrackIds);
      for (let i = library.length - 1; i >= 0; i -= 1) {
        if (idSet.has(library[i].id)) {
          library.splice(i, 1);
        }
      }
      removeTracksFromMockQueue(trashTrackIds);
    }
    const createdAt = new Date().toISOString();
    const entry: ActivityLogEntry = { id: `mock-trash-${activity.length}`, action: "move_to_trash", targets: plan.items, before_state: { paths: plan.items }, created_at: createdAt, expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(), undone: false };
    activity.unshift(entry);
    pendingDuplicatePlans.delete(planId);
    return entry;
  },
  async getModelStatus() {
    return snapshotMockModelStatus();
  },
  async setIntentMode(mode: IntentEngineMode) {
    mockIntentMode = mode;
    return snapshotMockModelStatus();
  },
  async setLlmIntentEnabled(enabled: boolean) {
    mockIntentMode = enabled ? "hybrid" : "quick";
    return snapshotMockModelStatus();
  },
  async startModelDownload() {
    mockModelStatus = {
      ...mockModelStatus,
      installed: true,
      download_state: "idle",
      download_progress_pct: 100,
      download_error: null,
    };
    return snapshotMockModelStatus();
  },
  async cancelModelDownload() {
    mockModelStatus = {
      ...mockModelStatus,
      download_state: "idle",
      download_progress_pct: null,
      download_error: null,
    };
    return snapshotMockModelStatus();
  },
  async deleteModel() {
    mockModelStatus = {
      ...mockModelStatus,
      installed: false,
      loaded: false,
      server_running: false,
      download_state: "idle",
      download_progress_pct: null,
      download_error: null,
    };
    return snapshotMockModelStatus();
  },
  async unloadModel() {
    mockModelStatus = {
      ...mockModelStatus,
      loaded: false,
      server_running: false,
    };
  },
  async updateYtdlp() { return { command: "yt-dlp --update", output_lines: ["Atualização simulada."], exit_code: 0 }; },
  async getYtdlpVersion() { return "2026.01.01-mock"; },
  async getYtdlpCookiesStatus() { return { ...mockYtdlpCookiesStatus }; },
  async saveYtdlpCookies(content: string) {
    const entryCount = countMockNetscapeCookies(content);
    mockYtdlpCookiesStatus = { configured: true, entryCount, updatedAtMs: Date.now() };
    return { ...mockYtdlpCookiesStatus };
  },
  async clearYtdlpCookies() {
    mockYtdlpCookiesStatus = { configured: false, entryCount: 0, updatedAtMs: null };
    return { ...mockYtdlpCookiesStatus };
  },
  async pickYtdlpCookiesFile() {
    return { ...mockYtdlpCookiesStatus, cancelled: true };
  },
  async connectYoutubeCookies(_browser?: string) {
    mockYtdlpCookiesStatus = { configured: true, entryCount: 4, updatedAtMs: Date.now(), cancelled: false, hasAuthCookies: true };
    return { ...mockYtdlpCookiesStatus };
  },
  async testYtdlpCookies() {
    mockYtdlpCookiesStatus = {
      ...mockYtdlpCookiesStatus,
      sessionCheckStatus: mockYtdlpCookiesStatus.configured ? "working" : "untestable",
      sessionCheckMessage: null,
    };
    return { ...mockYtdlpCookiesStatus };
  },
  async parseIntent(input) {
    const raw = input.text.trim();
    const excludeMatch = raw.match(/^(?:tira|remove|sem)\s+(.+)$/i);
    const mode = input.mode ?? null;
    if (excludeMatch) {
      const nums = (excludeMatch[1].match(/\d+/g) ?? []).map(Number).filter((n) => n > 0);
      if (nums.length) return { intent: "edit_selection", slots: { exclude: nums }, source: "rules", mode, inferred_slots: [], needs_choice: [], clarification_options: [] };
    }
    const rangeMatch = raw.match(/(\d+)\s+primeiras?/i);
    if (rangeMatch) {
      return { intent: "edit_selection", slots: { range: [1, Number(rangeMatch[1])] }, source: "rules", mode, inferred_slots: [], needs_choice: [], clarification_options: [] };
    }
    const knownArtists = library.map((t) => t.artist).filter(Boolean);
    if (mode === "track") {
      const multi = extractMockMultiTrackQueriesWithMeta(raw, knownArtists);
      if (multi) {
        return {
          intent: "download_tracks",
          slots: { tracks: multi.queries, artist: multi.sharedArtist ?? null },
          source: "mode",
          mode,
          inferred_slots: multi.artistInferred ? ["artist"] : [],
          needs_choice: [],
          clarification_options: [],
        };
      }
      const cleaned = stripCommandWords(raw);
      if (!cleaned) {
        return { intent: "other", slots: { track: null }, source: "mode", mode, inferred_slots: [], needs_choice: ["query"], clarification_options: [] };
      }
      return { intent: "search_track", slots: { track: cleaned }, source: "mode", mode, inferred_slots: [], needs_choice: [], clarification_options: [] };
    }
    const latestAlbumsMatch = raw.match(
      /^(?:(?:quero\s+(?:baixar|ver|ouvir)|me\s+mostra|mostra(?:r)?|baixa|baixar|baixe|download|buscar|busca|procurar|procura)\s+)?(?:os?\s+)?(?:[uú]ltimos|latest|last)\s+(?:(\d+)\s+)?(?:[aá]lbuns|albums|discos?|eps?)\s+(?:de|da|do|dos|das|by)\s+(.+)$/i,
    );
    if (latestAlbumsMatch && mode !== "album") {
      const count = latestAlbumsMatch[1] ? Math.max(1, Number(latestAlbumsMatch[1])) : 5;
      const artist = latestAlbumsMatch[2].replace(/^["']|["']$/g, "").trim() || "Polyphia";
      return {
        intent: "download_latest",
        slots: { artist, count, kind: "albums" },
        source: mode === "latest" ? "mode" : "rules",
        mode,
        inferred_slots: [],
        needs_choice: [],
        clarification_options: [],
      };
    }
    if (mode === "latest" || (mode !== "album" && /[uú]ltim[ao]s?|novas?/i.test(raw))) {
      const numMatch = raw.match(/(\d+)/);
      const isAlbums = /\b(?:[aá]lbum|[aá]lbuns|album|albuns|discos?|discs?|eps?)\b/i.test(raw);
      const isTracks = /\b(?:m[uú]sica|m[uú]sicas|faixa|faixas|track|tracks|song|songs)\b/i.test(raw);
      if (isAlbums) {
        const count = numMatch ? Math.max(1, Number(numMatch[1])) : 5;
        const artist =
          raw
            .replace(/^(?:os?\s+)?(?:[uú]ltimos?\s+)?(?:\d+\s+)?\b(?:[aá]lbum|[aá]lbuns|album|albuns|discos?|eps?)\b\s*(?:(?:de|da|do|dos|das|by)\s+)?/i, "")
            .replace(/\s+\b(?:[aá]lbum|[aá]lbuns|album|albuns|discos?|eps?)\b$/i, "")
            .replace(/\d+/g, "")
            .trim() || "Polyphia";
        return {
          intent: "download_latest",
          slots: { artist, count, kind: "albums" },
          source: mode === "latest" ? "mode" : "rules",
          mode,
          inferred_slots: [],
          needs_choice: [],
          clarification_options: [],
        };
      }
      const count = numMatch ? Number(numMatch[1]) : 5;
      const artist = raw
        .replace(/^(?:(?:[uú]ltimas?|latest|newest|last|recent)\s+)?(?:\d+\s+)?(?:m[uú]sicas?|faixas?|tracks?|songs?|releases?|lan[cç]amentos?|novidades)?\s*(?:(?:de|da|do|dos|das|from|by)\s+)?/i, "")
        .replace(/\b(?:m[uú]sicas?|faixas?|tracks?|songs?|releases?|lan[cç]amentos?|novidades)\b/ig, "")
        .replace(/\d+/g, "")
        .trim() || input.artist_context?.trim() || "Polyphia";
      const kind = isTracks ? "tracks" : null;
      return {
        intent: "download_latest",
        slots: { artist, count, kind },
        source: mode === "latest" ? "mode" : "rules",
        mode,
        inferred_slots: [],
        needs_choice: kind ? [] : ["kind"],
        clarification_options: [],
      };
    }
    if (mode === "album" || /[aá]lbum/i.test(raw)) {
      const cleaned = raw
        .replace(/^(?:baixe|baixar|quero baixar)\s+/i, "")
        .replace(/^(?:o\s+)?(?:[aá]lbum|disco|ep|single)\s+/i, "")
        .trim();
      const parts = cleaned.split(/\s+(?:de|da|do|by|[-–—])\s+/i);
      const albumPart = (parts[0] || cleaned).replace(/^(?:o\s+)?(?:[aá]lbum|disco|ep|single)\s+/i, "").trim();
      const artistPart = parts.slice(1).join(" ").trim() || null;
      return {
        intent: "download_album",
        slots: { album: albumPart || "Fear of the Dark", artist: artistPart },
        source: mode === "album" ? "mode" : "rules",
        mode,
        inferred_slots: [],
        needs_choice: artistPart ? [] : ["artist"],
        clarification_options: [],
      };
    }
    const multi = extractMockMultiTrackQueriesWithMeta(raw, knownArtists);
    if (multi) {
      return {
        intent: "download_tracks",
        slots: { tracks: multi.queries, artist: multi.sharedArtist ?? null },
        source: "rules",
        mode,
        inferred_slots: multi.artistInferred ? ["artist"] : [],
        needs_choice: [],
        clarification_options: [],
      };
    }
    const cleanedDefault = stripCommandWords(raw);
    if (!cleanedDefault) {
      return { intent: "other", slots: { track: null }, source: "default", mode, inferred_slots: [], needs_choice: ["query"], clarification_options: [] };
    }
    return { intent: "search_track", slots: { track: cleanedDefault }, source: "default", mode, inferred_slots: [], needs_choice: [], clarification_options: [] };
  },
  async recordIntentDiagnostic() { return undefined; },
  async searchAlbums(album, artist, _refresh = false, includeOtherTypes = false, limit = 5) {
    const primary = [
      { id: "mock-rg-poly", title: "BE NOT AFRAID", artist: "Polyphia", year: 2026, first_release_date: "2026-10-23", primary_type: "Album", secondary_types: [], score: 100, title_similarity: 100 },
      { id: "mock-rg-1", title: "Fear of the Dark", artist: "Iron Maiden", year: 1992, first_release_date: "1992-05-11", primary_type: "Album", secondary_types: [], score: 100, title_similarity: 100 },
    ].filter((c) => {
      const titleOk = !album || c.title.toLowerCase().includes(album.toLowerCase()) || album.toLowerCase().includes(c.title.toLowerCase());
      const artistOk = !artist || c.artist.toLowerCase().includes(artist.toLowerCase());
      return titleOk && artistOk;
    }).slice(0, limit);
    const other = [
      { id: "mock-rg-2", title: album || "Fear of the Dark", artist: "Outro Artista", year: 2004, first_release_date: "2004-01-01", primary_type: "Album", secondary_types: ["Live"], score: 78, title_similarity: 90 },
    ].filter((c) => !artist || c.artist.toLowerCase().includes(artist.toLowerCase()));
    const candidates = includeOtherTypes ? [...primary, ...other].slice(0, limit) : primary;
    const otherCandidates = includeOtherTypes ? [] : other;
    return {
      query: { album, artist: artist ?? null },
      candidates,
      other_candidates: otherCandidates,
      artists: [...new Set(candidates.map((c) => c.artist))],
      can_auto_pick: candidates.length === 1 && otherCandidates.length === 0,
      cached: false,
    };
  },
  async getAlbumTracks(releaseGroupId, releaseId) {
    const tracks: AlbumTrackItem[] = [
      { position: 1, track_number: 1, disc: 1, title: "Be Quick or Be Dead", artist: "Iron Maiden", duration_ms: 204000, is_bonus: false, is_extra: false },
      { position: 2, track_number: 2, disc: 1, title: "Fear of the Dark", artist: "Iron Maiden", duration_ms: 438000, is_bonus: false, is_extra: false },
      { position: 3, track_number: 3, disc: 1, title: "Wasting Love", artist: "Iron Maiden", duration_ms: 350000, is_bonus: false, is_extra: false },
      ...(releaseId === "mock-rel-deluxe"
        ? [{ position: 4, track_number: 4, disc: 1, title: "Nodding Donkey Blues (Bonus Track)", artist: "Iron Maiden", duration_ms: 197000, is_bonus: true, is_extra: true }]
        : []),
    ];
    return {
      release_group_id: releaseGroupId,
      release_id: releaseId || "mock-rel-std",
      title: "Fear of the Dark",
      artist: "Iron Maiden",
      year: 1992,
      primary_type: "Album",
      secondary_types: [],
      editions: [
        { release_id: "mock-rel-std", title: "Fear of the Dark", status: "Official", date: "1992-05-11", year: 1992, country: "GB", disambiguation: "", edition_label: "Padrão", is_standard: true },
        { release_id: "mock-rel-deluxe", title: "Fear of the Dark (Deluxe)", status: "Official", date: "2015", year: 2015, country: "GB", disambiguation: "Deluxe Remaster", edition_label: "Deluxe Remaster", is_standard: false },
      ],
      tracks,
      total_duration_ms: tracks.reduce((s, t) => s + (t.duration_ms ?? 0), 0),
      cached: false,
    };
  },
  async searchArtists(q) {
    return {
      query: q,
      artists: [
        { id: "mock-art-1", name: q || "Polyphia", country: "US", begin_year: 2010, disambiguation: "math rock", score: 100 },
      ],
      fuzzy_fallback: false,
      cached: false,
    };
  },
  async getArtistLatest(artistId, count = 5, kind = "release") {
    if (kind === "albums") {
      const albums: AlbumCandidate[] = [
        { id: "mock-rg-poly", title: "BE NOT AFRAID", artist: "Polyphia", year: 2026, first_release_date: "2026-10-23", primary_type: "Album", secondary_types: [], score: 100 },
        { id: "mock-rg-ryd", title: "Remember That You Will Die", artist: "Polyphia", year: 2022, first_release_date: "2022-10-28", primary_type: "Album", secondary_types: [], score: 100 },
        { id: "mock-rg-nlnd", title: "New Levels New Devils", artist: "Polyphia", year: 2018, first_release_date: "2018-10-12", primary_type: "Album", secondary_types: [], score: 100 },
      ].slice(0, count);
      return {
        artist: { id: artistId, name: "Polyphia", country: "US", begin_year: 2010, disambiguation: "math rock" },
        kind: "albums",
        count: albums.length,
        title: "Últimos álbuns de Polyphia",
        releases_considered: albums.map((a) => ({
          release_group_id: a.id,
          release_id: `mock-rel-${a.id}`,
          title: a.title,
          release_date: a.first_release_date ?? null,
          date_precision: a.first_release_date && a.first_release_date.length === 10 ? "day" : "year",
          year_only: !(a.first_release_date && a.first_release_date.length === 10),
        })),
        tracks: [],
        albums,
        total_duration_ms: 0,
        catalog_note: "Lançamentos muito recentes podem ainda não estar catalogados no MusicBrainz.",
        youtube_fallback_query: "Polyphia official audio",
        cached: false,
      };
    }
    const tracks: AlbumTrackItem[] = [
      { position: 1, track_number: 1, disc: 1, title: "Playing God", artist: "Polyphia", duration_ms: 205000, is_bonus: false, is_extra: false, album_title: "Remember That You Will Die", year: 2022, release_date: "2022", date_precision: "year" },
      { position: 2, track_number: 2, disc: 1, title: "Ego Death", artist: "Polyphia", duration_ms: 348000, is_bonus: false, is_extra: false, album_title: "Remember That You Will Die", year: 2022, release_date: "2022", date_precision: "year" },
    ].slice(0, kind === "release" ? 2 : count);
    return {
      artist: { id: artistId, name: "Polyphia", country: "US", begin_year: 2010, disambiguation: "math rock" },
      kind,
      count: tracks.length,
      title: kind === "release" ? "Remember That You Will Die" : "Últimas de Polyphia",
      releases_considered: [{ release_group_id: "mock-rg-poly", release_id: "mock-rel-poly", title: "Remember That You Will Die", release_date: "2022", date_precision: "year", year_only: true }],
      tracks,
      total_duration_ms: tracks.reduce((s, t) => s + (t.duration_ms ?? 0), 0),
      catalog_note: "Lançamentos muito recentes podem ainda não estar catalogados no MusicBrainz.",
      youtube_fallback_query: "Polyphia official audio",
      cached: false,
    };
  },
  async planAlbum(input) {
    const rawTracks = (input.tracks as AlbumTrackItem[] | undefined) ?? (await this.getAlbumTracks(String(input.release_group_id || "mock-rg-1"), input.release_id as string | undefined)).tracks;
    const tracks = rawTracks.map((t, i) => ({
      ...t,
      in_library: i === 0,
      selected: i !== 0 && !t.is_bonus,
      found: true,
      selected_source: { source_id: `mock-source-${i}`, title: t.title, artist: t.artist, score: 1 },
      alternatives: [],
    }));
    const selected = tracks.filter((t) => t.selected);
    const plan: AlbumPlanResponse = {
      plan_id: `mock-album-plan-${nextMockPlanId++}`,
      expires_at: new Date(Date.now() + 900_000).toISOString(),
      release_group_id: (input.release_group_id as string | undefined) ?? null,
      release_id: (input.release_id as string | undefined) ?? "mock-rel-std",
      title: String(input.title || "Fear of the Dark"),
      artist: String(input.artist || "Iron Maiden"),
      year: (input.year as number | undefined) ?? 1992,
      allow_live: Boolean(input.allow_live),
      audio_format: (input.audio_format as DownloadFormat | undefined) ?? "m4a",
      tracks,
      selected_count: selected.length,
      total_count: tracks.length,
      selected_duration_ms: selected.reduce((s, t) => s + (t.duration_ms ?? 0), 0),
    };
    pendingMockAlbumPlans.set(plan.plan_id, plan);
    return plan;
  },
  async confirmAlbum(input) {
    const plan = pendingMockAlbumPlans.get(input.plan_id);
    if (!plan) throw new Error("Plano expirado ou desconhecido.");
    pendingMockAlbumPlans.delete(input.plan_id);
    const posSet = input.selected_positions ? new Set(input.selected_positions) : null;
    const chosen = plan.tracks.filter((t) => (posSet ? posSet.has(t.position) : t.selected));
    const batchId = `mock-batch-${nextMockPlanId++}`;
    const created: DownloadJob[] = chosen.map((t, idx) => {
      const job: DownloadJob = {
        job_id: `mock-job-${nextMockJobId++}`,
        query: `${t.artist} - ${t.title}`,
        source_url: `mock://album/${batchId}/${idx}`,
        format: input.audio_format ?? plan.audio_format,
        status: idx === 0 ? "done" : "downloading",
        stage: idx === 0 ? "done" : "downloading",
        progress_pct: idx === 0 ? 100 : 45,
        progress: idx === 0 ? 100 : 45,
        album_batch_id: batchId,
        batchId,
        chatId: input.chat_id ?? null,
        attempt: 1,
        album_title: plan.title,
        album_artist: plan.artist,
        track_number: t.track_number,
        disc_number: t.disc,
        year: plan.year,
        output_path: `Music/${t.title}.m4a`,
        error_message: null,
        created_at: new Date().toISOString(),
      };
      mockJobs.unshift(job);
      emitMockJob(job);
      return job;
    });
    return { album_batch_id: batchId, album_title: plan.title, artist: plan.artist, total_tracks: created.length, jobs: created };
  },
  async planTrackBatch(input) {
    const queries = input.queries.map((q) => q.trim()).filter(Boolean);
    const items: TrackBatchPlanItem[] = queries.map((q, idx) => {
      const dash = q.match(/^(.+?)\s+[-–—]\s+(.+)$/);
      const artist = dash ? dash[1].trim() : "";
      const title = dash ? dash[2].trim() : q;
      const existing = findExistingLibraryTrack(q) ?? (artist ? findExistingLibraryTrack(`${artist} ${title}`) : undefined);
      return {
        position: idx + 1,
        title,
        artist,
        query: q,
        selected: true,
        already_in_library: Boolean(existing),
      };
    });
    const title = input.title?.trim() || `${items.length} faixas selecionadas`;
    const plan: TrackBatchPlanResponse = {
      plan_id: `mock-track-batch-plan-${nextMockPlanId++}`,
      kind: "track_batch",
      title,
      expires_at: new Date(Date.now() + 900_000).toISOString(),
      items,
    };
    pendingMockTrackBatchPlans.set(plan.plan_id, plan);
    return plan;
  },
  async confirmTrackBatch(input) {
    const plan = pendingMockTrackBatchPlans.get(input.plan_id);
    if (!plan) throw new Error("Plano expirado ou desconhecido.");
    pendingMockTrackBatchPlans.delete(input.plan_id);
    const posSet = new Set(input.selected_positions);
    const chosen = plan.items.filter((it) => posSet.has(it.position));
    if (chosen.length === 0) throw new Error("Selecione pelo menos uma faixa para baixar.");
    const batchId = `mock-batch-${nextMockPlanId++}`;
    const fmt = input.format ?? "m4a";
    const created: DownloadJob[] = chosen.map((it) => {
      const job: DownloadJob = {
        job_id: `mock-job-${nextMockJobId++}`,
        query: it.query,
        source_url: `mock://track-batch/${batchId}/${it.position}`,
        format: fmt,
        status: "queued",
        stage: "queued",
        progress_pct: 0,
        progress: 0,
        album_batch_id: batchId,
        batchId,
        chatId: input.chat_id ?? null,
        attempt: 1,
        album_title: plan.title,
        album_artist: "",
        track_number: it.position,
        disc_number: 1,
        output_path: `Music/${it.title}.${fmt}`,
        error_message: null,
        created_at: new Date().toISOString(),
      };
      mockJobs.unshift(job);
      emitMockJob(job);
      scheduleMockJobCompletion(job.job_id);
      return job;
    });
    return {
      batch_id: batchId,
      album_batch_id: batchId,
      title: plan.title,
      total_tracks: created.length,
      jobs: created,
    };
  },
  async cancelBatch(batchId) {
    const updated: DownloadJob[] = [];
    for (let i = 0; i < mockJobs.length; i += 1) {
      if (mockJobs[i].album_batch_id === batchId && !["done", "error", "canceled"].includes(mockJobs[i].status)) {
        mockJobs[i] = { ...mockJobs[i], status: "canceled", stage: "canceled" };
        emitMockJob(mockJobs[i]);
        updated.push(mockJobs[i]);
      }
    }
    return updated;
  },
  async getChatState() {
    return loadDemoChatState();
  },
  async saveActiveThread(input) {
    const state = loadDemoChatState();
    const now = new Date().toISOString();
    const active: ChatThread = {
      id: input.id,
      title: input.title || "Conversa",
      archived: false,
      created_at: state.active?.created_at ?? now,
      updated_at: now,
      messages: input.messages.slice(-200),
    };
    saveDemoChatState({ active, archived: state.archived });
    return active;
  },
  async archiveActiveThread() {
    const state = loadDemoChatState();
    if (!state.active || state.active.messages.length === 0) {
      saveDemoChatState({ active: null, archived: state.archived });
      return null;
    }
    const archivedThread: ChatThread = {
      ...state.active,
      archived: true,
      updated_at: new Date().toISOString(),
    };
    saveDemoChatState({ active: null, archived: [archivedThread, ...state.archived].slice(0, 50) });
    return archivedThread;
  },
  async clearActiveThread() {
    const state = loadDemoChatState();
    saveDemoChatState({ active: null, archived: state.archived });
  },
  async listChats(params = {}): Promise<ChatListResponse> {
    const sorted = sortStoredSessionsDesc(loadDemoChatSessions());
    const total = sorted.length;
    const limit = Math.max(1, Math.min(200, params.limit ?? 50));
    let startIndex = 0;
    if (params.cursor) {
      if (params.cursor.startsWith("offset:")) {
        const parsedOffset = Number(params.cursor.slice("offset:".length));
        if (Number.isFinite(parsedOffset) && parsedOffset >= 0) {
          startIndex = parsedOffset;
        }
      } else {
        const idx = sorted.findIndex((entry) => entry.session.id === params.cursor);
        if (idx >= 0) startIndex = idx + 1;
      }
    }
    const endIndex = Math.min(total, startIndex + limit);
    const items = sorted.slice(startIndex, endIndex).map((entry) => ({ ...entry.session }));
    const nextCursor = endIndex < total ? `offset:${endIndex}` : null;
    return { items, nextCursor, total };
  },
  async createChat(input = {}): Promise<ChatSession> {
    const existing = loadDemoChatSessions();
    const now = new Date().toISOString();
    const id = makeSessionId("chat");
    const firstMsgText = input.firstMessage?.trim() ?? "";
    const resolvedTitle =
      input.title?.trim() || (firstMsgText ? generateChatTitle(firstMsgText) : DEFAULT_CHAT_TITLE);

    const messages: ChatSessionMessage[] = [];
    const threadMessages: PersistedChatMessage[] = [];
    if (firstMsgText) {
      const msgId = makeSessionId("usr");
      messages.push({ id: msgId, chatId: id, role: "user", content: firstMsgText, createdAt: now });
      threadMessages.push({ id: msgId, role: "user", text: firstMsgText, mode: null, timestamp: now });
    }

    const session: ChatSession = {
      id,
      title: resolvedTitle,
      createdAt: now,
      updatedAt: now,
      messageCount: messages.length,
    };
    saveDemoChatSessions([{ session, messages, threadMessages }, ...existing]);
    return { ...session };
  },
  async getChat(id: string): Promise<ChatDetail | null> {
    const entry = loadDemoChatSessions().find((item) => item.session.id === id);
    if (!entry) return null;
    return {
      session: { ...entry.session },
      messages: entry.messages.map((m) => ({ ...m })),
      threadMessages: entry.threadMessages ? entry.threadMessages.map((m) => ({ ...m })) : undefined,
    };
  },
  async renameChat(id: string, title: string): Promise<ChatSession> {
    const trimmed = title.trim();
    if (!trimmed) throw new Error("O título da conversa não pode ficar vazio.");
    const entries = loadDemoChatSessions();
    const idx = entries.findIndex((item) => item.session.id === id);
    if (idx < 0) throw new Error("Conversa não encontrada.");
    const updatedSession: ChatSession = {
      ...entries[idx].session,
      title: trimmed,
    };
    const next = [...entries];
    next[idx] = { ...entries[idx], session: updatedSession };
    saveDemoChatSessions(next);
    return { ...updatedSession };
  },
  async deleteChat(id: string): Promise<void> {
    const entries = loadDemoChatSessions();
    const next = entries.filter((item) => item.session.id !== id);
    saveDemoChatSessions(next);
  },
  async saveChatMessages(chatId: string, persisted: PersistedChatMessage[], title?: string): Promise<ChatSession | null> {
    const entries = loadDemoChatSessions();
    const idx = entries.findIndex((item) => item.session.id === chatId);
    if (idx < 0) return null;
    const capped = persisted.slice(-200);
    const now = new Date().toISOString();
    const current = entries[idx];
    const nextTitle =
      title?.trim() && current.session.title === DEFAULT_CHAT_TITLE
        ? title.trim()
        : current.session.title;
    const updatedSession: ChatSession = {
      ...current.session,
      title: nextTitle,
      updatedAt: now,
      messageCount: capped.length,
    };
    const next = [...entries];
    next[idx] = {
      session: updatedSession,
      messages: toSessionMessages(chatId, capped),
      threadMessages: capped,
    };
    saveDemoChatSessions(next);
    return { ...updatedSession };
  },
  async retryBatch(batchId) {
    return this.retryFailed(batchId);
  },
  async listChatEvents(chatId: string, cursor?: string | null): Promise<ChatEventsResponse> {
    const all = loadDemoChatEvents()
      .filter((ev) => ev.chatId === chatId)
      .sort((a, b) => a.ts.localeCompare(b.ts));
    const offset = cursor ? Math.max(0, Number.parseInt(cursor, 10) || 0) : 0;
    const limit = 200;
    const items = all.slice(offset, offset + limit);
    const nextCursor = offset + items.length < all.length ? String(offset + items.length) : null;
    const context = loadDemoChatContexts()[chatId] ?? {};
    return { items, nextCursor, context };
  },
  async setChatContext(chatId: string, ctx: ChatContext): Promise<ChatContext> {
    const contexts = loadDemoChatContexts();
    const before = contexts[chatId] ?? {};
    const after: ChatContext = {
      ...(ctx.artist?.trim() ? { artist: ctx.artist.trim() } : {}),
      ...(ctx.album?.trim() ? { album: ctx.album.trim() } : {}),
      ...(ctx.year ? { year: ctx.year } : {}),
      ...(ctx.preferLive !== undefined && ctx.preferLive !== null ? { preferLive: ctx.preferLive } : {}),
    };
    contexts[chatId] = after;
    saveDemoChatContexts(contexts);
    appendDemoChatEvent({
      chatId,
      type: "context_changed",
      actor: "user",
      payload: { before, after },
    });
    return after;
  },
  async recordCandidateSelected(chatId: string, candidate: SearchResult, position: number, refMessageId?: string) {
    return appendDemoChatEvent({
      chatId,
      type: "candidate_selected",
      actor: "user",
      refMessageId,
      payload: { chosenId: candidate.id, position, title: candidate.title },
    });
  },
  async rejectCandidates(chatId: string, rejectedIds: string[], refMessageId?: string, query?: string) {
    const ev = appendDemoChatEvent({
      chatId,
      type: "none_of_these",
      actor: "user",
      refMessageId,
      payload: { rejectedIds },
    });
    if (query) {
      appendDemoChatEvent({
        chatId,
        type: "search_refined",
        actor: "engine",
        refMessageId,
        payload: { query, excludedCount: rejectedIds.length },
      });
    }
    return ev;
  },
  async updateTrackTags(id: string, patch: TrackTagsPatch): Promise<Track> {
    const validation = validateTrackTagsPatch(patch);
    if (!validation.valid) {
      const firstErr = Object.values(validation.errors)[0] ?? "Dados inválidos.";
      throw new Error(firstErr);
    }
    const idx = library.findIndex((t) => t.id === id);
    if (idx < 0) throw new Error("Faixa não encontrada.");
    const before = structuredClone(library[idx]);
    const updated = applyTrackTagsPatch(before, patch);
    library[idx] = updated;

    const now = new Date().toISOString();
    const actId = `mock-tags-${Date.now()}-${nextMockEventId++}`;
    activity.unshift({
      id: actId,
      action: "write_tags",
      targets: [updated.title],
      before_state: { tracks: [before] },
      created_at: now,
      expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
      undone: false,
    });
    return { ...updated };
  },
  async suggestMusicBrainzMetadata(
    _id: string,
    _overrides?: { title?: string; artist?: string; album?: string; forceRefresh?: boolean },
  ): Promise<MusicBrainzMetadataSuggestion> {
    return { matched: false };
  },
  async bulkUpdateTags(plan: BulkEditPlan): Promise<{
    updated: Track[];
    activityId: string;
    failed_files?: Array<{ trackId: string; title?: string; path?: string; error: string }>;
  }> {
    const validation = validateTrackTagsPatch(plan.patch);
    if (!validation.valid) {
      const firstErr = Object.values(validation.errors)[0] ?? "Dados inválidos.";
      throw new Error(firstErr);
    }
    const beforeSnapshots: Track[] = [];
    const updatedTracks: Track[] = [];
    for (const id of plan.trackIds) {
      const idx = library.findIndex((t) => t.id === id);
      if (idx < 0) continue;
      const before = structuredClone(library[idx]);
      beforeSnapshots.push(before);
      const updated = applyTrackTagsPatch(before, plan.patch, {
        addLabels: plan.addLabels,
        removeLabels: plan.removeLabels,
      });
      library[idx] = updated;
      updatedTracks.push({ ...updated });
    }
    const now = new Date().toISOString();
    const activityId = `mock-bulk-tags-${Date.now()}-${nextMockEventId++}`;
    activity.unshift({
      id: activityId,
      action: "write_tags",
      targets: updatedTracks.map((t) => t.title),
      before_state: { tracks: beforeSnapshots },
      created_at: now,
      expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
      undone: false,
    });
    return { updated: updatedTracks, activityId };
  },
  async listLabels(): Promise<string[]> {
    const set = new Set<string>();
    for (const t of library) {
      for (const lbl of t.labels ?? []) {
        if (lbl.trim()) set.add(lbl.trim());
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  },
  async suggestMetadata(field: MetadataSuggestField, query: string): Promise<string[]> {
    const pool = new Set<string>();
    for (const t of library) {
      if (field === "artist" && t.artist) pool.add(t.artist);
      if (field === "album" && t.album) pool.add(t.album);
      if (field === "genre" && t.genre) pool.add(t.genre);
      if (field === "label") {
        for (const l of t.labels ?? []) pool.add(l);
      }
    }
    if (field === "genre") {
      for (const g of ["Rock", "Pop", "Jazz", "MPB", "Eletrônica", "Math Rock", "Soft Rock"]) pool.add(g);
    }
    if (field === "label") {
      for (const l of ["Favoritas", "Clássicos", "Ao vivo", "Estudo"]) pool.add(l);
    }
    const normQ = normalizeText(query);
    return [...pool]
      .filter((item) => !normQ || normalizeText(item).includes(normQ))
      .sort((a, b) => a.localeCompare(b))
      .slice(0, 10);
  },
  async getPlayerState(): Promise<PlayerState> {
    return { ...playerState };
  },
  subscribePlayer(onEvent: (state: PlayerState) => void): () => void {
    playerListeners.add(onEvent);
    onEvent({ ...playerState });
    return () => {
      playerListeners.delete(onEvent);
    };
  },
  async play(
    trackIds: string[],
    startIndex = 0,
    options?: { chatId?: string | null }
  ): Promise<PlayerState> {
    if (mpdOffline) {
      stopPlaybackTimer();
      playerState = {
        ...playerState,
        status: "offline",
        errorCode: "MPD_OFFLINE",
        errorMessage: "MPD indisponível",
      };
      emitPlayerState();
      return { ...playerState };
    }
    const validIds = trackIds.map((id) => id.trim()).filter((id) => id.length > 0);
    if (validIds.length === 0) {
      playbackQueue = [];
      stopAtQueueEnd(true);
      return { ...playerState };
    }
    playbackQueue = validIds.map((id, idx) => resolveQueueItem(id, idx));
    originalPlaybackQueue = null;
    const idx = Math.max(0, Math.min(playbackQueue.length - 1, Math.trunc(startIndex)));
    currentQueueIndex = idx;
    const current = playbackQueue[idx];
    playerState = {
      ...playerState,
      status: "play",
      trackId: current.trackId,
      songId: current.songId ?? null,
      elapsedSec: 0,
      durationSec: current.durationSec ?? 0,
      canRestoreOrder: false,
      queueVersion: playerState.queueVersion + 1,
      errorCode: null,
      errorMessage: null,
    };
    startPlaybackTimer();
    emitPlayerState();
    const chatId = options?.chatId?.trim();
    if (chatId) {
      appendDemoChatEvent({
        chatId,
        type: "playback_started",
        actor: "engine",
        payload: {
          trackIds: validIds,
          count: validIds.length,
          title: current.title,
        },
      });
    }
    return { ...playerState };
  },
  async enqueue(
    trackIds: string[],
    mode: EnqueueMode,
    options?: { chatId?: string | null }
  ): Promise<QueueItem[]> {
    const validIds = trackIds.map((id) => id.trim()).filter((id) => id.length > 0);
    if (validIds.length === 0) {
      return playbackQueue.map((item) => ({ ...item }));
    }
    const newItems = validIds.map((id, idx) => resolveQueueItem(id, idx));
    if (mode === "next") {
      const insertAt = currentQueueIndex >= 0 ? currentQueueIndex + 1 : 0;
      playbackQueue.splice(insertAt, 0, ...newItems);
    } else {
      playbackQueue.push(...newItems);
    }
    recalculateQueuePositions();
    playerState = {
      ...playerState,
      queueVersion: playerState.queueVersion + 1,
    };
    emitPlayerState();
    const chatId = options?.chatId?.trim();
    if (chatId) {
      appendDemoChatEvent({
        chatId,
        type: "playback_enqueued",
        actor: "user",
        payload: {
          trackIds: validIds,
          count: validIds.length,
          mode,
        },
      });
    }
    return playbackQueue.map((item) => ({ ...item }));
  },
  async pause(): Promise<PlayerState> {
    if (playerState.status === "play") {
      stopPlaybackTimer();
      playerState = { ...playerState, status: "pause" };
      emitPlayerState();
    }
    return { ...playerState };
  },
  async resume(): Promise<PlayerState> {
    if (mpdOffline) {
      return { ...playerState };
    }
    if (playerState.status === "pause" && currentQueueIndex >= 0 && currentQueueIndex < playbackQueue.length) {
      playerState = { ...playerState, status: "play" };
      startPlaybackTimer();
      emitPlayerState();
    } else if (playerState.status === "stop" && playbackQueue.length > 0) {
      const idx = currentQueueIndex >= 0 && currentQueueIndex < playbackQueue.length ? currentQueueIndex : 0;
      currentQueueIndex = idx;
      const item = playbackQueue[idx];
      playerState = {
        ...playerState,
        status: "play",
        trackId: item.trackId,
        songId: item.songId ?? null,
        elapsedSec: 0,
        durationSec: item.durationSec ?? 0,
      };
      startPlaybackTimer();
      emitPlayerState();
    }
    return { ...playerState };
  },
  async next(): Promise<PlayerState> {
    if (mpdOffline || playbackQueue.length === 0) {
      if (!mpdOffline && playbackQueue.length === 0) {
        stopAtQueueEnd(false);
      }
      return { ...playerState };
    }
    let nextIdx: number;
    const candidate = currentQueueIndex < 0 ? 0 : currentQueueIndex + 1;
    if (candidate >= playbackQueue.length) {
      if (!playerState.repeat) {
        stopAtQueueEnd(false);
        return { ...playerState };
      }
      nextIdx = 0;
    } else {
      nextIdx = candidate;
    }
    currentQueueIndex = nextIdx;
    const item = playbackQueue[nextIdx];
    playerState = {
      ...playerState,
      status: "play",
      trackId: item.trackId,
      songId: item.songId ?? null,
      elapsedSec: 0,
      durationSec: item.durationSec ?? 0,
    };
    startPlaybackTimer();
    emitPlayerState();
    return { ...playerState };
  },
  async prev(): Promise<PlayerState> {
    if (mpdOffline || playbackQueue.length === 0) {
      return { ...playerState };
    }
    const prevIdx =
      currentQueueIndex > 0
        ? currentQueueIndex - 1
        : playerState.repeat
          ? playbackQueue.length - 1
          : 0;
    currentQueueIndex = prevIdx;
    const item = playbackQueue[prevIdx];
    playerState = {
      ...playerState,
      status: "play",
      trackId: item.trackId,
      songId: item.songId ?? null,
      elapsedSec: 0,
      durationSec: item.durationSec ?? 0,
    };
    startPlaybackTimer();
    emitPlayerState();
    return { ...playerState };
  },
  async seek(elapsedSec: number): Promise<PlayerState> {
    const maxDuration = playerState.durationSec ?? 0;
    const clamped = Math.max(0, Math.min(maxDuration, elapsedSec));
    playerState = { ...playerState, elapsedSec: clamped };
    emitPlayerState();
    return { ...playerState };
  },
  async setVolume(volume: number): Promise<PlayerState> {
    const clamped = Math.round(Math.max(0, Math.min(100, volume)));
    playerState = { ...playerState, volume: clamped };
    emitPlayerState();
    return { ...playerState };
  },
  async setOptions(options: PlayerOptionsPatch): Promise<PlayerState> {
    playerState = {
      ...playerState,
      ...(options.repeat !== undefined ? { repeat: Boolean(options.repeat) } : {}),
      ...(options.single !== undefined ? { single: Boolean(options.single) } : {}),
      ...(options.random !== undefined ? { random: Boolean(options.random) } : {}),
      ...(options.consume !== undefined ? { consume: Boolean(options.consume) } : {}),
    };
    if (options.random === true) {
      shuffleRemainingInPlace();
    }
    emitPlayerState();
    return { ...playerState };
  },
  async restoreQueueOrder(): Promise<PlayerState> {
    if (originalPlaybackQueue !== null) {
      const curId = playerState.trackId ?? playbackQueue[currentQueueIndex]?.trackId ?? null;
      const liveIds = new Set(playbackQueue.map((item) => item.trackId));
      playbackQueue = originalPlaybackQueue
        .filter((item) => liveIds.has(item.trackId))
        .map((item) => ({ ...item }));
      recalculateQueuePositions();
      currentQueueIndex = curId
        ? playbackQueue.findIndex((item) => item.trackId === curId)
        : currentQueueIndex;
      originalPlaybackQueue = null;
      playerState = {
        ...playerState,
        random: false,
        canRestoreOrder: false,
        queueVersion: playerState.queueVersion + 1,
      };
      emitPlayerState();
    }
    return { ...playerState };
  },
  async getQueue(): Promise<QueueItem[]> {
    return playbackQueue.map((item) => ({ ...item }));
  },
  async moveQueueItem(fromPosition: number, toPosition: number): Promise<QueueItem[]> {
    if (
      fromPosition >= 0 &&
      fromPosition < playbackQueue.length &&
      toPosition >= 0 &&
      toPosition < playbackQueue.length &&
      fromPosition !== toPosition
    ) {
      const [moved] = playbackQueue.splice(fromPosition, 1);
      playbackQueue.splice(toPosition, 0, moved);
      recalculateQueuePositions();
      if (currentQueueIndex === fromPosition) {
        currentQueueIndex = toPosition;
      } else if (fromPosition < currentQueueIndex && toPosition >= currentQueueIndex) {
        currentQueueIndex -= 1;
      } else if (fromPosition > currentQueueIndex && toPosition <= currentQueueIndex) {
        currentQueueIndex += 1;
      }
      playerState = { ...playerState, queueVersion: playerState.queueVersion + 1 };
      emitPlayerState();
    }
    return playbackQueue.map((item) => ({ ...item }));
  },
  async removeQueueItem(position: number): Promise<QueueItem[]> {
    if (position < 0 || position >= playbackQueue.length) {
      return playbackQueue.map((item) => ({ ...item }));
    }
    playbackQueue.splice(position, 1);
    recalculateQueuePositions();
    if (playbackQueue.length === 0) {
      stopAtQueueEnd(true);
      return [];
    }
    if (position === currentQueueIndex) {
      if (currentQueueIndex >= playbackQueue.length) {
        stopAtQueueEnd(true);
        return playbackQueue.map((item) => ({ ...item }));
      }
      const nextItem = playbackQueue[currentQueueIndex];
      playerState = {
        ...playerState,
        trackId: nextItem.trackId,
        songId: nextItem.songId ?? null,
        elapsedSec: 0,
        durationSec: nextItem.durationSec ?? 0,
        queueVersion: playerState.queueVersion + 1,
      };
    } else {
      if (position < currentQueueIndex) {
        currentQueueIndex -= 1;
      }
      playerState = {
        ...playerState,
        queueVersion: playerState.queueVersion + 1,
      };
    }
    emitPlayerState();
    return playbackQueue.map((item) => ({ ...item }));
  },
  async clearQueue(): Promise<QueueItem[]> {
    playbackQueue = [];
    originalPlaybackQueue = null;
    playerState = { ...playerState, canRestoreOrder: false };
    stopAtQueueEnd(true);
    return [];
  },
  async getMpdSettings(): Promise<MpdSettings> {
    return { ...mpdSettings };
  },
  async saveMpdSettings(patch: MpdSettingsPatch): Promise<MpdSettings> {
    const parsed = MpdSettingsPatchSchema.parse(patch);
    if (parsed.host !== undefined && !isLoopbackHost(parsed.host)) {
      throw new Error("Host do MPD deve usar apenas loopback");
    }
    const nextMusicDir =
      parsed.musicDirectory !== undefined
        ? parsed.musicDirectory?.trim() || null
        : mpdMusicDirectory;
    mpdMusicDirectory = nextMusicDir;
    const nextMode = parsed.mode ?? mpdSettings.mode ?? "external";
    mpdSettings = {
      socketPath:
        parsed.socketPath !== undefined
          ? parsed.socketPath?.trim() || null
          : mpdSettings.socketPath,
      host: parsed.host !== undefined ? parsed.host.trim() : mpdSettings.host,
      port: parsed.port !== undefined ? parsed.port : mpdSettings.port,
      hasPassword:
        parsed.password !== undefined
          ? Boolean(parsed.password && parsed.password.length > 0)
          : mpdSettings.hasPassword,
      musicDirectoryConfigured: mpdMusicDirectory !== null,
      mode: nextMode,
      managedAvailable: mpdSettings.managedAvailable ?? true,
      managedRunning: nextMode === "managed" ? !mpdOffline : false,
    };
    return { ...mpdSettings };
  },
  async testMpdConnection(): Promise<MpdConnectionTestResult> {
    const endpointLabel = mpdSettings.socketPath?.trim()
      ? mpdSettings.socketPath.trim()
      : `${mpdSettings.host}:${mpdSettings.port}`;
    if (mpdOffline) {
      stopPlaybackTimer();
      playerState = {
        ...playerState,
        status: "offline",
        errorCode: "MPD_OFFLINE",
        errorMessage: "MPD indisponível",
      };
      emitPlayerState();
      return {
        ok: false,
        banner: null,
        endpointLabel,
        libraryInsideMusicDir: null,
        errorCode: "MPD_OFFLINE",
        errorMessage: "MPD indisponível",
      };
    }
    if (!isLoopbackHost(mpdSettings.host)) {
      const msg = "Host do MPD deve usar apenas loopback";
      playerState = {
        ...playerState,
        errorCode: "INVALID_HOST",
        errorMessage: msg,
      };
      emitPlayerState();
      return {
        ok: false,
        banner: null,
        endpointLabel,
        libraryInsideMusicDir: null,
        errorCode: "INVALID_HOST",
        errorMessage: msg,
      };
    }
    try {
      mapLibraryRelToMpdUri(MOCK_LIBRARY_ROOT, mpdMusicDirectory ?? "", MOCK_SAMPLE_REL_PATH);
    } catch {
      const msg = "Biblioteca fora do music_directory do MPD";
      playerState = {
        ...playerState,
        errorCode: "LIBRARY_OUTSIDE_MPD",
        errorMessage: msg,
      };
      emitPlayerState();
      return {
        ok: false,
        banner: "OK MPD 0.24.0",
        endpointLabel,
        libraryInsideMusicDir: false,
        errorCode: "LIBRARY_OUTSIDE_MPD",
        errorMessage: msg,
      };
    }
    if (playerState.errorCode !== null || playerState.errorMessage !== null) {
      playerState = {
        ...playerState,
        errorCode: null,
        errorMessage: null,
      };
      emitPlayerState();
    }
    return {
      ok: true,
      banner: "OK MPD 0.24.0",
      endpointLabel,
      libraryInsideMusicDir: true,
      errorCode: null,
      errorMessage: null,
    };
  },

  async getAppUpdateSettings(): Promise<AppUpdateSettings> {
    return {
      currentVersion: getInstalledAppVersionFallback(),
      includePrereleases: mockIncludePrereleases,
      lastCheckedAt: mockLastCheckedAt,
      shouldAutoCheck: false,
      cachedReleases: mergeOfflineReleaseNotes([]),
      platformInstallMode: "tauri_updater",
    };
  },

  async setAppUpdateIncludePrereleases(include: boolean): Promise<AppUpdateSettings> {
    mockIncludePrereleases = Boolean(include);
    return {
      currentVersion: getInstalledAppVersionFallback(),
      includePrereleases: mockIncludePrereleases,
      lastCheckedAt: mockLastCheckedAt,
      shouldAutoCheck: false,
      cachedReleases: mergeOfflineReleaseNotes([]),
      platformInstallMode: "tauri_updater",
    };
  },

  async checkAppUpdates(options): Promise<AppUpdateCheckResult> {
    const usePre = options?.includePrereleases ?? mockIncludePrereleases;
    mockLastCheckedAt = Math.floor(Date.now() / 1000);
    return {
      currentVersion: getInstalledAppVersionFallback(),
      channel: usePre ? "prerelease" : "stable",
      update: null,
      checkedAt: mockLastCheckedAt,
      cachedReleases: mergeOfflineReleaseNotes([]),
      error: null,
    };
  },

  async installAppUpdate(update): Promise<AppUpdateInstallResult> {
    return {
      status: "installed",
      message: "Atualização simulada concluída.",
      releasePageUrl: update.releasePageUrl,
    };
  },

  async cancelAppUpdate(): Promise<void> {},

  async previewNormalizeTitle(rawTitle: string, knownArtist?: string | null): Promise<ParsedTrackTitle> {
    const trimmed = rawTitle.trim();
    return {
      raw: rawTitle,
      coreTitle: trimmed,
      displayTitle: trimmed,
      detectedArtist: knownArtist?.trim() || null,
      suggestedArtist: null,
      suggestedTitle: null,
      featuredArtists: [],
      producers: [],
      versions: [],
      noiseRemoved: [],
      trackNumber: null,
      discNumber: null,
    };
  },

  subscribeAppUpdateProgress(): () => void {
    return () => {};
  },
};

export function seedMockPreviewLibrary(targetCount = 768): void {
  if (library.length >= targetCount) return;
  const artists = [
    "Polyphia",
    "Fleetwood Mac",
    "Queen",
    "Tame Impala",
    "Daft Punk",
    "Pink Floyd",
    "Radiohead",
    "Chon",
    "Intervals",
    "Plini",
  ];
  const albums = [
    "Remember That You Will Die",
    "Rumours",
    "Hot Space",
    "Currents",
    "Discovery",
    "Animals",
    "In Rainbows",
    "Homey",
    "Circadian",
    "Impulse Voices",
  ];
  const codecs = ["AAC", "Opus", "MP3"] as const;
  const baseTs = Date.UTC(2026, 11, 1, 12, 0, 0);
  while (library.length < targetCount) {
    const idx = library.length;
    const artist = artists[idx % artists.length];
    const album = albums[idx % albums.length];
    const codec = codecs[idx % codecs.length];
    const ext = codec === "Opus" ? "opus" : codec === "MP3" ? "mp3" : "m4a";
    const incomplete = idx < 16 && idx >= 2;
    const createdAt = new Date(baseTs - idx * 60_000).toISOString();
    library.push({
      id: `preview-track-${idx + 1}`,
      path: `Music/${artist}/${album}/Track ${idx + 1}.${ext}`,
      title: `Faixa ${idx + 1} (${album})`,
      artist,
      album: incomplete ? "" : album,
      album_artist: artist,
      albumArtist: artist,
      track_number: (idx % 12) + 1,
      trackNumber: (idx % 12) + 1,
      year: incomplete ? null : 2015 + (idx % 11),
      genre: incomplete ? "" : "Instrumental",
      labels: idx % 5 === 0 ? ["Favoritas"] : [],
      tagsComplete: !incomplete,
      duration_sec: 145 + ((idx * 17) % 190),
      bitrate_kbps: codec === "Opus" ? 160 : 256,
      codec,
      file_size_bytes: 5_000_000 + (idx % 5) * 800_000,
      has_cover: false,
      fingerprint: `mock-fp-${idx + 1}`,
      is_live: false,
      created_at: createdAt,
    });
  }
}
