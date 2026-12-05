import type {
  Track,
  DownloadJob,
  SearchResult,
  DownloadFormat,
  DuplicateAction,
  LlmDuplicateVerdict,
  DuplicateGroup,
  ChatFilter,
  PlanCard,
  ActivityLogEntry,
  CommandStepLog,
  ModelStatus,
  AskRouteResult,
} from "./schemas.js";
import type { LibraryFilters, LibraryQueryResult } from "./libraryFilter.js";
import type {
  ChatDetail,
  ChatListResponse,
  ChatSession,
} from "./chatSessions.js";

export interface UdeckEngine {
  search(query: string, limit?: number): Promise<SearchResult[]>;
  startDownload(input: {
    query: string;
    source_url: string;
    title?: string;
    artist?: string;
    format?: DownloadFormat;
  }): Promise<DownloadJob>;
  cancelDownload(jobId: string): Promise<DownloadJob>;
  retryDownload(jobId: string): Promise<DownloadJob>;
  subscribeDownloads(onEvent: (job: DownloadJob) => void): () => void;
  listLibrary(query?: string): Promise<Track[]>;
  queryLibrary(
    filters?: Partial<LibraryFilters>,
    options?: { cursor?: string | null; limit?: number; signal?: AbortSignal }
  ): Promise<LibraryQueryResult>;
  scanLibrary(): Promise<{ scanned: number; added: number; removed: number }>;
  listDuplicates(): Promise<DuplicateGroup[]>;
  requestDuplicateVerdict(groupId: string): Promise<LlmDuplicateVerdict | null>;
  planDuplicatesApply(
    groupId: string,
    actions: DuplicateAction[]
  ): Promise<PlanCard>;
  applyDuplicatesPlan(planId: string): Promise<ActivityLogEntry>;
  planCleanup(filter: ChatFilter): Promise<PlanCard>;
  executeCleanup(planId: string): Promise<ActivityLogEntry>;
  listActivity(): Promise<ActivityLogEntry[]>;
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
  unloadModel(): Promise<void>;
  updateYtdlp(): Promise<CommandStepLog>;
  listChats(params?: { limit?: number; cursor?: string | null }): Promise<ChatListResponse>;
  createChat(input?: { title?: string; firstMessage?: string }): Promise<ChatSession>;
  getChat(id: string): Promise<ChatDetail | null>;
  renameChat(id: string, title: string): Promise<ChatSession>;
  deleteChat(id: string): Promise<void>;
}
