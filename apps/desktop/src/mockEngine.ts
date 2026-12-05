import {
  DEFAULT_CHAT_TITLE,
  filterAndSortLibraryTracks,
  generateChatTitle,
  normalizeText,
  stripCommandWords,
  type ActivityLogEntry,
  type AlbumConfirmResponse,
  type AlbumPlanResponse,
  type AlbumSearchResponse,
  type AlbumTrackItem,
  type AlbumTracksResponse,
  type ArtistLatestResponse,
  type ArtistSearchResponse,
  type ChatDetail,
  type ChatListResponse,
  type ChatSession,
  type ChatSessionMessage,
  type ChatStateResponse,
  type ChatThread,
  type DownloadFormat,
  type DownloadJob,
  type DuplicateAction,
  type DuplicateGroup,
  type IntentMode,
  type IntentProposal,
  type LibraryFilters,
  type LibraryQueryResult,
  type ModelStatus,
  type PersistedChatMessage,
  type PlanCard,
  type SearchResult,
  type Track,
  type UdeckEngine,
} from "@udeck/contracts";

/** Contract-shaped mock implementation for the desktop prototype flows. */
export type PrototypeEngine = Pick<UdeckEngine,
  "startDownload" | "cancelDownload" | "retryDownload" | "subscribeDownloads" | "listLibrary" | "queryLibrary" | "listDuplicates" | "listActivity" |
  "undoActivity" | "planDuplicatesApply" | "applyDuplicatesPlan" | "getModelStatus" | "updateYtdlp" |
  "listChats" | "createChat" | "getChat" | "renameChat" | "deleteChat"
> & {
  search(query: string, limit?: number, signal?: AbortSignal, refresh?: boolean): Promise<SearchResult[]>;
  deleteDownloadJob(jobId: string): Promise<void>;
  clearDownloadLogs(): Promise<void>;
  refreshLibrary(): Promise<Track[]>;
  removeTrackFromIndex(trackId: string): Promise<void>;
  parseIntent(input: { text: string; mode?: IntentMode | null; has_active_plan?: boolean }, signal?: AbortSignal): Promise<IntentProposal>;
  recordIntentDiagnostic(diagId: string, correctedSlots: Record<string, unknown>): Promise<void>;
  searchAlbums(album: string, artist?: string, refresh?: boolean, includeOtherTypes?: boolean, limit?: number, signal?: AbortSignal): Promise<AlbumSearchResponse>;
  getAlbumTracks(releaseGroupId: string, releaseId?: string, refresh?: boolean, signal?: AbortSignal): Promise<AlbumTracksResponse>;
  searchArtists(q: string, refresh?: boolean, signal?: AbortSignal): Promise<ArtistSearchResponse>;
  getArtistLatest(artistId: string, count?: number, kind?: "release" | "tracks", includeLive?: boolean, refresh?: boolean, signal?: AbortSignal): Promise<ArtistLatestResponse>;
  planAlbum(input: Record<string, unknown>): Promise<AlbumPlanResponse>;
  confirmAlbum(input: { plan_id: string; selected_positions?: number[]; audio_format?: DownloadFormat }): Promise<AlbumConfirmResponse>;
  cancelBatch(batchId: string): Promise<DownloadJob[]>;
  retryBatch(batchId: string): Promise<DownloadJob[]>;
  setLlmIntentEnabled(enabled: boolean): Promise<ModelStatus>;
  getChatState(): Promise<ChatStateResponse>;
  saveActiveThread(input: { id: string; title: string; messages: PersistedChatMessage[] }): Promise<ChatThread>;
  archiveActiveThread(): Promise<ChatThread | null>;
  clearActiveThread(): Promise<void>;
  saveChatMessages?(chatId: string, messages: PersistedChatMessage[], title?: string): Promise<ChatSession | null>;
};

const results: SearchResult[] = [
  { id: "r1", title: "Under Pressure (Remastered)", channel: "Queen Official", duration_sec: 248, url: "mock://under-pressure", thumbnail_url: null, similar_in_library: true, similar_track_title: "Under Pressure — Queen" },
  { id: "r2", title: "Under Pressure (Live Aid 1985)", channel: "Live Aid", duration_sec: 241, url: "mock://live-aid", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
  { id: "r3", title: "Queen & David Bowie — Under Pressure", channel: "Classic Rock Archive", duration_sec: 245, url: "mock://classic-rock", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
];

const library: Track[] = [
  { id: "track-dreams", path: "Music/Fleetwood Mac/Dreams.m4a", title: "Dreams", artist: "Fleetwood Mac", album: "Rumours", duration_sec: 257, bitrate_kbps: 256, codec: "AAC", file_size_bytes: 8_400_000, has_cover: true, fingerprint: "mock-fingerprint-1", is_live: false, created_at: "2026-12-04T14:32:00Z" },
  { id: "track-pressure", path: "Music/Queen/Under Pressure.opus", title: "Under Pressure", artist: "Queen, David Bowie", album: "Hot Space", duration_sec: 248, bitrate_kbps: 160, codec: "Opus", file_size_bytes: 6_200_000, has_cover: true, fingerprint: "mock-fingerprint-2", is_live: false, created_at: "2026-12-04T11:46:00Z" },
];

const duplicateGroups: DuplicateGroup[] = [{
  group_id: "mock-dreams-group", confidence_tier: "high", signals: ["title", "duration", "fingerprint"],
  copies: [
    { index: 0, track_id: "track-dreams", title: "Dreams", artist: "Fleetwood Mac", album: "Rumours", duration_sec: 257, bitrate_kbps: 256, codec: "AAC", source_bitrate_kbps: 256, file_size_bytes: 8_400_000, has_cover: true, has_complete_tags: true, fingerprint_match: true, is_live: false },
    { index: 1, track_id: null, title: "Dreams", artist: "Fleetwood Mac", album: "", duration_sec: 257, bitrate_kbps: 128, codec: "MP3", source_bitrate_kbps: 128, file_size_bytes: 4_200_000, has_cover: false, has_complete_tags: false, fingerprint_match: true, is_live: false },
  ],
  rule_winner_id: "track-dreams", rule_winner_index: 0, suggested_trash_indices: [1],
  llm_verdict: { keep_index: 0, confidence: 0.91, reason: "Higher bitrate and complete tags.", actions: [] },
}];
const duplicatePaths: Record<string, Record<number, string>> = {
  "mock-dreams-group": {
    0: "Music/Fleetwood Mac/Dreams.m4a",
    1: "Downloads/dreams-copy.mp3",
  },
};
const pendingDuplicatePlans = new Map<string, PlanCard>();
const pendingMockAlbumPlans = new Map<string, AlbumPlanResponse>();
let nextMockPlanId = 1;
let nextMockJobId = 1;
const mockJobs: DownloadJob[] = [];
const downloadListeners = new Set<(job: DownloadJob) => void>();

function emitMockJob(job: DownloadJob) {
  for (const listener of downloadListeners) listener(job);
}

const activity: ActivityLogEntry[] = [
  { id: "mock-download", action: "download", targets: ["Dreams — Fleetwood Mac"], before_state: {}, created_at: "2026-12-04T14:32:00Z", expires_at: "2027-01-03T14:32:00Z", undone: false },
  { id: "mock-trash", action: "move_to_trash", targets: ["dreams-copy.mp3"], before_state: { path: "Downloads/dreams-copy.mp3" }, created_at: "2026-12-04T13:08:00Z", expires_at: "2027-01-03T13:08:00Z", undone: false },
  { id: "mock-tags", action: "write_tags", targets: ["Dreams", "Under Pressure"], before_state: {}, created_at: "2026-12-04T11:46:00Z", expires_at: "2027-01-03T11:46:00Z", undone: false },
];

let mockLlmIntentEnabled = false;
const modelStatus: ModelStatus = { installed: false, loaded: false, model_name: "Qwen3 0.6B", gguf_size_mb: 378.3, ram_guard_multiplier: 2, required_free_ram_mb: 757, free_ram_mb: 0, can_load: false, target_ctx: 768, download_progress_pct: null, intent_llm_enabled: false };

const DEMO_CHAT_STORAGE_KEY = "udeck.demo.chat.v1";
const DEMO_CHAT_SESSIONS_STORAGE_KEY = "udeck.demo.chatSessions.v1";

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

function loadDemoChatSessions(): StoredMockChatSession[] {
  if (hasLocalStorage()) {
    try {
      const raw = window.localStorage.getItem(DEMO_CHAT_SESSIONS_STORAGE_KEY);
      if (raw === null) {
        const seeded = makeSeededChatSessions();
        window.localStorage.setItem(DEMO_CHAT_SESSIONS_STORAGE_KEY, JSON.stringify(seeded));
        return seeded;
      }
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return parsed as StoredMockChatSession[];
      }
    } catch { /* ignore storage errors */ }
  }
  if (inMemorySessionFallback === null) {
    inMemorySessionFallback = makeSeededChatSessions();
  }
  return inMemorySessionFallback;
}

function saveDemoChatSessions(sessions: StoredMockChatSession[]): void {
  if (hasLocalStorage()) {
    try {
      window.localStorage.setItem(DEMO_CHAT_SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
      return;
    } catch { /* ignore storage errors */ }
  }
  inMemorySessionFallback = sessions;
}

/** Reset mock chat sessions store (re-seeds by default, or leaves empty when seed=false). */
export function resetMockChatSessions(seed = true): void {
  const next = seed ? makeSeededChatSessions() : [];
  if (hasLocalStorage()) {
    try {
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

export const mockEngine: PrototypeEngine = {
  async search(query, limit = 3) {
    await Promise.resolve();
    const cleaned = stripCommandWords(query) || query.trim();
    const norm = normalizeText(cleaned);
    if (isMockGibberish(norm)) {
      return [
        { id: `unrelated-1-${norm}`, title: "Chill Lofi Beats Audio", channel: "Ambient Hub", duration_sec: 185, url: "mock://unrelated-1", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
        { id: `unrelated-2-${norm}`, title: "Morning Rain Soundscape", channel: "Nature Sounds", duration_sec: 240, url: "mock://unrelated-2", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
        { id: `unrelated-3-${norm}`, title: "Top Instrumental Mix 2025", channel: "Mix Channel", duration_sec: 210, url: "mock://unrelated-3", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
      ].slice(0, limit);
    }
    return results.slice(0, limit).map((result, idx) => ({
      ...result,
      id: `mock-${norm}-${idx + 1}`,
      title: result.title.replace("Under Pressure", cleaned || "Under Pressure"),
    }));
  },
  async startDownload(input) {
    await Promise.resolve();
    const createdAt = new Date().toISOString();
    activity.unshift({ id: `mock-download-${activity.length}`, action: "download", targets: [input.title ?? input.query], before_state: {}, created_at: createdAt, expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(), undone: false });
    const shouldDemonstrateFailure = input.query.toLocaleLowerCase("pt-BR").includes("falha simulada");
    const job: DownloadJob = {
      job_id: `mock-job-${nextMockJobId++}`,
      query: input.query,
      source_url: input.source_url,
      format: input.format ?? "m4a",
      status: shouldDemonstrateFailure ? "error" : "queued",
      progress_pct: 0,
      output_path: `Music/${input.title ?? input.query}`,
      error_message: shouldDemonstrateFailure ? "Falha simulada para demonstrar a nova tentativa." : null,
      created_at: createdAt,
    };
    mockJobs.unshift(job);
    emitMockJob(job);
    return job;
  },
  async cancelDownload(jobId) {
    const job = mockJobs.find((item) => item.job_id === jobId);
    if (!job) throw new Error("Unknown mock download job");
    const canceled = { ...job, status: "canceled" as const, error_message: "Canceled in demo" };
    mockJobs[mockJobs.indexOf(job)] = canceled;
    emitMockJob(canceled);
    return canceled;
  },
  async retryDownload(jobId) {
    const job = mockJobs.find((item) => item.job_id === jobId);
    if (!job) throw new Error("Unknown mock download job");
    const retry: DownloadJob = { ...job, job_id: `mock-job-${nextMockJobId++}`, status: "queued", progress_pct: 0, output_path: "", error_message: null, created_at: new Date().toISOString() };
    mockJobs.unshift(retry);
    emitMockJob(retry);
    return retry;
  },
  async deleteDownloadJob(jobId) {
    const index = mockJobs.findIndex((item) => item.job_id === jobId && ["done", "error", "canceled"].includes(item.status));
    if (index >= 0) mockJobs.splice(index, 1);
  },
  async clearDownloadLogs() {
    for (let i = mockJobs.length - 1; i >= 0; i -= 1) {
      if (["done", "error", "canceled"].includes(mockJobs[i].status)) mockJobs.splice(i, 1);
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
  async refreshLibrary() {
    return [...library];
  },
  async removeTrackFromIndex(trackId) {
    const index = library.findIndex((item) => item.id === trackId);
    if (index >= 0) library.splice(index, 1);
  },
  async listDuplicates() { return duplicateGroups; },
  async listActivity() { return [...activity]; },
  async undoActivity(activityId) {
    const index = activity.findIndex((item) => item.id === activityId && !item.undone);
    const entry = activity[index];
    if (!entry) throw new Error("Unknown mock activity ID");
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
    return plan;
  },
  async applyDuplicatesPlan(planId): Promise<ActivityLogEntry> {
    const plan = pendingDuplicatePlans.get(planId);
    if (!plan || plan.kind !== "duplicates_apply") throw new Error("Unknown mock duplicate plan");
    const createdAt = new Date().toISOString();
    const entry: ActivityLogEntry = { id: `mock-trash-${activity.length}`, action: "move_to_trash", targets: plan.items, before_state: { paths: plan.items }, created_at: createdAt, expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(), undone: false };
    activity.unshift(entry);
    pendingDuplicatePlans.delete(planId);
    return entry;
  },
  async getModelStatus() { return { ...modelStatus, intent_llm_enabled: mockLlmIntentEnabled }; },
  async setLlmIntentEnabled(enabled: boolean) {
    mockLlmIntentEnabled = enabled;
    return { ...modelStatus, intent_llm_enabled: mockLlmIntentEnabled };
  },
  async updateYtdlp() { return { command: "yt-dlp --update", output_lines: ["Atualização simulada."], exit_code: 0 }; },
  async parseIntent(input) {
    const raw = input.text.trim();
    const excludeMatch = raw.match(/^(?:tira|remove|sem)\s+(.+)$/i);
    const mode = input.mode ?? null;
    if (excludeMatch) {
      const nums = (excludeMatch[1].match(/\d+/g) ?? []).map(Number).filter((n) => n > 0);
      if (nums.length) return { intent: "edit_selection", slots: { exclude: nums }, source: "rules", mode, inferred_slots: [], needs_choice: [] };
    }
    const rangeMatch = raw.match(/(\d+)\s+primeiras?/i);
    if (rangeMatch) {
      return { intent: "edit_selection", slots: { range: [1, Number(rangeMatch[1])] }, source: "rules", mode, inferred_slots: [], needs_choice: [] };
    }
    if (mode === "track") {
      const cleaned = stripCommandWords(raw);
      if (!cleaned) {
        return { intent: "other", slots: { track: null }, source: "mode", mode, inferred_slots: [], needs_choice: ["query"] };
      }
      return { intent: "search_track", slots: { track: cleaned }, source: "mode", mode, inferred_slots: [], needs_choice: [] };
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
      };
    }
    if (mode === "latest" || /[uú]ltimas?|novas?/i.test(raw)) {
      const numMatch = raw.match(/(\d+)/);
      const count = numMatch ? Number(numMatch[1]) : 1;
      const artist = raw.replace(/^.*?(?:de|da|do)\s+/i, "").replace(/\d+/g, "").trim() || "Polyphia";
      return {
        intent: "download_latest",
        slots: { artist, count, kind: count > 1 ? "tracks" : "release" },
        source: mode === "latest" ? "mode" : "rules",
        mode,
        inferred_slots: count === 1 ? ["kind"] : [],
        needs_choice: count === 1 ? ["kind"] : [],
      };
    }
    const cleanedDefault = stripCommandWords(raw);
    if (!cleanedDefault) {
      return { intent: "other", slots: { track: null }, source: "default", mode, inferred_slots: [], needs_choice: ["query"] };
    }
    return { intent: "search_track", slots: { track: cleanedDefault }, source: "default", mode, inferred_slots: [], needs_choice: [] };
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
      cached: false,
    };
  },
  async getArtistLatest(artistId, count = 5, kind = "release") {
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
    const tracks: AlbumTrackItem[] = rawTracks.map((t, i) => ({
      ...t,
      in_library: i === 0,
      selected: i !== 0 && !t.is_bonus,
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
    return mockJobs.filter((j) => j.album_batch_id === batchId);
  },
};
