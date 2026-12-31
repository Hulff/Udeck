import type {
  Track,
  DownloadJob,
  SearchResult,
  DownloadFormat,
  DuplicateAction,
  DuplicateGroup,
  ChatFilter,
  PlanCard,
  ActivityLogEntry,
  CommandStepLog,
  ModelStatus,
  AskRouteResult,
  ArtistLatestResponse,
  ReviewAction,
  TrackBatchPlanResponse,
  TrackBatchConfirmResponse,
} from "./schemas.js";
import type { LibraryFilters, LibraryQueryResult } from "./libraryFilter.js";
import type { ChatContext, ChatEventsResponse } from "./chatEvents.js";
import type { BulkEditPlan, MetadataSuggestField, MusicBrainzMetadataSuggestion, TrackTagsPatch } from "./libraryMetadata.js";
import type {
  ChatDetail,
  ChatListResponse,
  ChatSession,
} from "./chatSessions.js";

export type { PlaybackEngine } from "./playback.js";
export type { RuntimeCapabilities } from "./capabilities.js";
import type { RuntimeCapabilities } from "./capabilities.js";

export interface UdeckEngine {
  getCapabilities?(): Promise<RuntimeCapabilities>;
  search(query: string, limit?: number): Promise<SearchResult[]>;
  getCandidateEmbed?(candidateId: string, signal?: AbortSignal): Promise<{ embed_url: string }>;
  getCandidateAudioPreview?(candidateId: string, signal?: AbortSignal): Promise<Blob>;
  startDownload(input: {
    query: string;
    source_url: string;
    title?: string;
    artist?: string;
    format?: DownloadFormat;
    chatId?: string | null;
    batchId?: string | null;
    replaceTrackId?: string | null;
    replace_track_id?: string | null;
  }): Promise<DownloadJob>;
  cancelDownload(jobId: string): Promise<DownloadJob>;
  retryDownload(jobId: string): Promise<DownloadJob>;
  retryJob(jobId: string): Promise<DownloadJob>;
  retryFailed(batchId: string): Promise<DownloadJob[]>;
  skipJob(jobId: string): Promise<DownloadJob>;
  resolveReview(jobId: string, action: ReviewAction): Promise<DownloadJob>;
  subscribeDownloads(onEvent: (job: DownloadJob) => void): () => void;
  listLibrary(query?: string): Promise<Track[]>;
  queryLibrary(
    filters?: Partial<LibraryFilters>,
    options?: { cursor?: string | null; limit?: number; signal?: AbortSignal }
  ): Promise<LibraryQueryResult>;
  queryLibraryTrackIds?(
    filters?: Partial<LibraryFilters>,
    options?: { signal?: AbortSignal }
  ): Promise<string[]>;
  getIncompleteTagsCount?(): Promise<number>;
  getTracksByIds?(ids: string[]): Promise<Track[]>;
  scanLibrary(): Promise<{ scanned: number; added: number; removed: number }>;
  listDuplicates(): Promise<DuplicateGroup[]>;
  planDuplicatesApply(
    groupId: string,
    actions: DuplicateAction[]
  ): Promise<PlanCard>;
  applyDuplicatesPlan(planId: string): Promise<ActivityLogEntry>;
  planCleanup(filter: ChatFilter): Promise<PlanCard>;
  executeCleanup(planId: string): Promise<ActivityLogEntry>;
  listActivity(): Promise<ActivityLogEntry[]>;
  clearActivity?(): Promise<{ cleared: number }>;
  undoActivity(activityId?: string): Promise<ActivityLogEntry>;
  purgeExpiredTrash(): Promise<{ purged: number }>;
  parseQuery(
    text: string
  ): Promise<{ artist: string; title: string; used_llm: boolean }>;
  routeAsk(
    text: string,
    context: {
      has_result_set: boolean;
      result_count?: number;
      active_job?: boolean;
      failed_job?: boolean;
      recent_turns?: string[];
    }
  ): Promise<AskRouteResult>;
  getModelStatus(): Promise<ModelStatus>;
  startModelDownload(): Promise<ModelStatus>;
  cancelModelDownload(): Promise<ModelStatus>;
  deleteModel(): Promise<ModelStatus>;
  unloadModel(): Promise<void>;
  updateYtdlp(): Promise<CommandStepLog>;
  getYtdlpVersion?(): Promise<string>;
  getYtdlpCookiesStatus?(): Promise<YtdlpCookiesStatus>;
  saveYtdlpCookies?(content: string): Promise<YtdlpCookiesStatus>;
  clearYtdlpCookies?(): Promise<YtdlpCookiesStatus>;
  pickYtdlpCookiesFile?(): Promise<YtdlpCookiesStatus>;
  connectYoutubeCookies?(browser?: string): Promise<YtdlpCookiesStatus>;
  testYtdlpCookies?(): Promise<YtdlpCookiesStatus>;
  listChats(params?: { limit?: number; cursor?: string | null }): Promise<ChatListResponse>;
  createChat(input?: { title?: string; firstMessage?: string }): Promise<ChatSession>;
  getChat(id: string): Promise<ChatDetail | null>;
  renameChat(id: string, title: string): Promise<ChatSession>;
  deleteChat(id: string): Promise<void>;
  listChatEvents(chatId: string, cursor?: string | null): Promise<ChatEventsResponse>;
  setChatContext(chatId: string, ctx: ChatContext): Promise<ChatContext>;
  updateTrackTags(id: string, patch: TrackTagsPatch): Promise<Track>;
  suggestMusicBrainzMetadata(
    id: string,
    overrides?: { title?: string; artist?: string; album?: string; forceRefresh?: boolean },
  ): Promise<MusicBrainzMetadataSuggestion>;
  bulkUpdateTags(plan: BulkEditPlan): Promise<{
    updated: Track[];
    activityId: string;
    failed_files?: Array<{ trackId: string; title?: string; path?: string; error: string }>;
  }>;
  listLabels(): Promise<string[]>;
  suggestMetadata(field: MetadataSuggestField, query: string): Promise<string[]>;
  planTrackBatch(input: {
    queries: string[];
    title?: string;
    audio_format?: DownloadFormat;
  }): Promise<TrackBatchPlanResponse>;
  confirmTrackBatch(input: {
    plan_id: string;
    selected_positions: number[];
    format?: DownloadFormat;
    chat_id?: string | null;
  }): Promise<TrackBatchConfirmResponse>;
  getArtistLatest(
    artistId: string,
    count?: number,
    kind?: "release" | "tracks" | "albums",
    includeLive?: boolean,
    refresh?: boolean,
    signal?: AbortSignal
  ): Promise<ArtistLatestResponse>;
  getBatteryOptimizationStatus?(): Promise<boolean>;
  openBatterySettings?(): Promise<boolean>;
}

export type YtdlpCookiesSessionCheckStatus = "working" | "rejected" | "ytdlp_error" | "untestable";

export interface YtdlpCookiesStatus {
  configured: boolean;
  entryCount: number;
  updatedAtMs: number | null;
  cancelled?: boolean;
  hasAuthCookies?: boolean;
  sessionCheckStatus?: YtdlpCookiesSessionCheckStatus | null;
  sessionCheckMessage?: string | null;
}

export type CoverSource = "coverartarchive" | "itunes" | "deezer" | "youtube_topic";

export interface CoverCandidate {
  id: string;
  source: CoverSource;
  preview_url: string;
  full_url: string;
  width: number;
  height: number;
  album_title: string;
  artist_name: string;
  score: number;
  year?: number | null;
  release_type?: string | null;
  is_compilation?: boolean;
  is_topic?: boolean;
  needs_square_crop?: boolean;
}

export function isTopicChannel(channel: string): boolean {
  const lower = channel.trim().toLowerCase();
  return lower.endsWith("- topic") || lower.endsWith("- tema");
}

export function isTopicTrack(channel: string, description?: string | null): boolean {
  if (isTopicChannel(channel)) return true;
  return Boolean(description?.toLowerCase().includes("provided to youtube by"));
}
