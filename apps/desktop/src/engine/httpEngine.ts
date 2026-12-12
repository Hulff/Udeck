import {
  ActivityLogEntrySchema,
  AlbumConfirmResponseSchema,
  AlbumPlanResponseSchema,
  AlbumSearchResponseSchema,
  AlbumTracksResponseSchema,
  ArtistLatestResponseSchema,
  ArtistSearchResponseSchema,
  AskRouteResultSchema,
  CandidateEmbedResponseSchema,
  ChatStateResponseSchema,
  ChatThreadSchema,
  CommandStepLogSchema,
  DownloadJobSchema,
  DuplicateGroupSchema,
  IntentProposalSchema,
  LibraryQueryResultSchema,
  ModelStatusSchema,
  MpdConnectionTestResultSchema,
  MpdSettingsSchema,
  PlanCardSchema,
  PlayerStateSchema,
  QueueItemSchema,
  ReviewActionSchema,
  SearchResultSchema,
  TrackBatchConfirmResponseSchema,
  TrackBatchPlanResponseSchema,
  TrackSchema,
  normalizeText,
  resolveAddedDateBounds,
  type ActivityLogEntry,
  type AlbumConfirmResponse,
  type AlbumPlanResponse,
  type AlbumSearchResponse,
  type AlbumTracksResponse,
  type ArtistLatestResponse,
  type ArtistSearchResponse,
  type AskRouteResult,
  type BulkEditPlan,
  type ChatContext,
  type ChatDetail,
  type ChatEventsResponse,
  type ChatFilter,
  type MetadataSuggestField,
  type MusicBrainzMetadataSuggestion,
  type TrackTagsPatch,
  type ChatListResponse,
  type ChatSession,
  type ChatStateResponse,
  type ChatThread,
  type CommandStepLog,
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
  type SearchResult,
  type Track,
  type TrackBatchConfirmResponse,
  type TrackBatchPlanResponse,
  type UdeckEngine,
} from "@udeck/contracts";
import { registerCoverAuthProvider } from "../lib/coverLoader";
import { mockEngine, type CoverBackfillResult } from "../mockEngine";

const FORBIDDEN_COVER_QUERY_RE = /[?&](token|access_token|auth|key|secret)=/i;

/** Normalize an API cover reference against the active base URL without embedding tokens. */
export function normalizeApiCoverRef(
  rawCoverRef: string | null | undefined,
  baseUrl = "/local-api",
): string | null {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, "") || "/local-api";
  const rawCover = rawCoverRef?.trim() ?? "";
  if (!rawCover) {
    return null;
  }
  if (rawCover.startsWith("/api/")) {
    if (rawCover.includes("..") || FORBIDDEN_COVER_QUERY_RE.test(rawCover)) {
      return null;
    }
    return `${normalizedBase}${rawCover}`;
  }
  if (rawCover.startsWith("/local-api/")) {
    if (rawCover.includes("..") || FORBIDDEN_COVER_QUERY_RE.test(rawCover)) {
      return null;
    }
    if (normalizedBase !== "/local-api") {
      return `${normalizedBase}${rawCover.slice("/local-api".length)}`;
    }
    return rawCover;
  }
  if (FORBIDDEN_COVER_QUERY_RE.test(rawCover)) {
    return null;
  }
  return rawCover;
}

/** Normalize a track cover reference against the active API base URL without embedding tokens. */
export function normalizeTrackCoverRef(
  track: Pick<Track, "id" | "has_cover" | "coverRef">,
  baseUrl = "/local-api",
): string | null {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, "") || "/local-api";
  const normalizedCover = normalizeApiCoverRef(track.coverRef, normalizedBase);
  if (normalizedCover !== null) {
    return normalizedCover;
  }
  if (track.coverRef?.trim()) {
    return null;
  }
  if (track.has_cover) {
    return `${normalizedBase}/api/tracks/${encodeURIComponent(track.id)}/cover`;
  }
  return track.coverRef ?? null;
}

function mapTrackCover(track: Track, baseUrl: string): Track {
  const nextCoverRef = normalizeTrackCoverRef(track, baseUrl);
  if (nextCoverRef === track.coverRef) {
    return track;
  }
  if (nextCoverRef === null && track.coverRef === undefined) {
    return track;
  }
  return { ...track, coverRef: nextCoverRef };
}

function mapCoverRefField<T extends { coverRef?: string | null }>(item: T, baseUrl: string): T {
  const nextCoverRef = normalizeApiCoverRef(item.coverRef, baseUrl);
  if (nextCoverRef === item.coverRef) {
    return item;
  }
  if (nextCoverRef === null && item.coverRef === undefined) {
    return item;
  }
  return { ...item, coverRef: nextCoverRef };
}

/** Normalize coverRef on a DownloadJob and its review candidates against the active base URL. */
export function normalizeDownloadJobCover(job: DownloadJob, baseUrl = "/local-api"): DownloadJob {
  const fallbackRawCover =
    job.coverRef ?? (job.trackId ? `/api/tracks/${encodeURIComponent(job.trackId)}/cover` : null);
  const nextCoverRef = normalizeApiCoverRef(fallbackRawCover, baseUrl);
  const nextCandidates = job.needs_review_candidates
    ? job.needs_review_candidates.map((cand) => mapCoverRefField(cand, baseUrl))
    : job.needs_review_candidates;

  const coverChanged =
    nextCoverRef !== job.coverRef && !(nextCoverRef === null && job.coverRef === undefined);
  const candidatesChanged =
    Array.isArray(nextCandidates) &&
    Array.isArray(job.needs_review_candidates) &&
    nextCandidates.some((cand, idx) => cand !== job.needs_review_candidates![idx]);

  if (!coverChanged && !candidatesChanged) {
    return job;
  }
  return {
    ...job,
    ...(coverChanged || nextCoverRef !== null ? { coverRef: nextCoverRef } : {}),
    ...(candidatesChanged ? { needs_review_candidates: nextCandidates } : {}),
  };
}

export interface HttpEngineOptions {
  /** Loopback URL reported by the desktop host, or the local Vite proxy path. */
  baseUrl: string;
  /** Ephemeral sidecar credential supplied by the desktop host, kept in memory only. */
  token?: string;
  fetch?: typeof fetch;
}

export type DownloadStreamStatus = "connecting" | "connected" | "disconnected";

/** FastAPI implementation for desktop. The host owns sidecar startup and credentials. */
export class HttpEngine implements UdeckEngine, PlaybackEngine {
  private readonly baseUrl: string;
  private readonly token?: string;
  private readonly authorization?: string;
  private readonly request: typeof fetch;
  private readonly searchCache = new Map<string, { expiresAt: number; data: SearchResult[] }>();

  constructor(options: HttpEngineOptions) {
    if (options.baseUrl === "/local-api") {
      if (options.token !== undefined) throw new Error("The same-origin local API proxy does not accept browser tokens");
      this.baseUrl = options.baseUrl;
    } else {
      const url = new URL(options.baseUrl);
      if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost" && url.hostname !== "[::1]") {
        throw new Error("Udeck API must use a loopback address");
      }
      if (!options.token?.trim()) throw new Error("Udeck API token is required for direct loopback access");
      const trimmedToken = options.token.trim();
      this.baseUrl = url.toString().replace(/\/$/, "");
      this.token = trimmedToken;
      this.authorization = `Bearer ${trimmedToken}`;
      registerCoverAuthProvider({
        baseUrl: this.baseUrl,
        token: trimmedToken,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
    }
    const fetchImpl = options.fetch ?? globalThis.fetch;
    this.request = (input, init) => fetchImpl.call(globalThis, input, init);
  }

  getCoverAuthConfig(): { baseUrl: string; token: string } | null {
    if (!this.token || this.baseUrl === "/local-api") return null;
    return { baseUrl: this.baseUrl, token: this.token };
  }

  private async extractError(response: Response): Promise<Error> {
    const body = await response.text();
    let detail = body || response.statusText;
    if (response.status >= 500 && body.trimStart().startsWith("<")) {
      detail = "Serviço local indisponível. Tente de novo.";
    }
    try {
      const parsed = JSON.parse(body) as { detail?: unknown; message?: unknown };
      if (typeof parsed.detail === "string") detail = parsed.detail;
      else if (typeof parsed.message === "string") detail = parsed.message;
    } catch { /* Keep the response body as the useful error. */ }
    return new Error(detail);
  }

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.request(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
        ...(this.authorization ? { Authorization: this.authorization } : {}),
      },
    });
    if (!response.ok) {
      throw await this.extractError(response);
    }
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  }

  async search(query: string, limit = 3, signal?: AbortSignal, refresh = false): Promise<SearchResult[]> {
    const cacheKey = `track:${normalizeText(query)}:api:${limit}`;
    if (!refresh) {
      const cached = this.searchCache.get(cacheKey);
      if (cached && Date.now() < cached.expiresAt) {
        return cached.data;
      }
    }
    const rows = await this.call<unknown>("/api/search", {
      method: "POST",
      body: JSON.stringify({ query, limit, refresh }),
      signal,
    });
    const parsed = SearchResultSchema.array()
      .parse(rows)
      .map((item) => mapCoverRefField(item, this.baseUrl));
    this.searchCache.set(cacheKey, { expiresAt: Date.now() + 60_000, data: parsed });
    return parsed;
  }

  async getCandidateEmbed(candidateId: string, signal?: AbortSignal): Promise<{ embed_url: string }> {
    const row = await this.call<unknown>(`/api/candidates/${encodeURIComponent(candidateId)}/embed`, {
      signal,
    });
    return CandidateEmbedResponseSchema.parse(row);
  }

  async getCandidateAudioPreview(candidateId: string, signal?: AbortSignal): Promise<Blob> {
    const response = await this.request(
      `${this.baseUrl}/api/candidates/${encodeURIComponent(candidateId)}/audio`,
      {
        signal,
        headers: {
          Accept: "audio/*",
          ...(this.authorization ? { Authorization: this.authorization } : {}),
        },
      },
    );
    if (!response.ok) {
      throw await this.extractError(response);
    }
    return await response.blob();
  }

  async startDownload(input: {
    query: string;
    source_url: string;
    title?: string;
    artist?: string;
    format?: DownloadFormat;
    chatId?: string | null;
    batchId?: string | null;
    replaceTrackId?: string | null;
    replace_track_id?: string | null;
  }): Promise<DownloadJob> {
    const replaceTrackId = input.replaceTrackId ?? input.replace_track_id ?? null;
    const payload = {
      query: input.query,
      source_url: input.source_url,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.artist !== undefined ? { artist: input.artist } : {}),
      ...(input.format !== undefined ? { format: input.format } : {}),
      ...(input.chatId !== undefined ? { chat_id: input.chatId } : {}),
      ...(replaceTrackId !== null ? { replace_track_id: replaceTrackId } : {}),
    };
    const row = await this.call<unknown>("/api/downloads", { method: "POST", body: JSON.stringify(payload) });
    return normalizeDownloadJobCover(DownloadJobSchema.parse(row), this.baseUrl);
  }

  async cancelDownload(jobId: string): Promise<DownloadJob> {
    return normalizeDownloadJobCover(
      DownloadJobSchema.parse(await this.call(`/api/downloads/${encodeURIComponent(jobId)}/cancel`, { method: "POST" })),
      this.baseUrl,
    );
  }

  async retryDownload(jobId: string): Promise<DownloadJob> {
    return this.retryJob(jobId);
  }

  async retryJob(jobId: string): Promise<DownloadJob> {
    return normalizeDownloadJobCover(
      DownloadJobSchema.parse(await this.call(`/api/downloads/${encodeURIComponent(jobId)}/retry`, { method: "POST" })),
      this.baseUrl,
    );
  }

  async retryFailed(batchId: string): Promise<DownloadJob[]> {
    return this.retryBatch(batchId);
  }

  async skipJob(jobId: string): Promise<DownloadJob> {
    return normalizeDownloadJobCover(
      DownloadJobSchema.parse(await this.call(`/api/downloads/${encodeURIComponent(jobId)}/cancel`, { method: "POST" })),
      this.baseUrl,
    );
  }

  async resolveReview(jobId: string, action: ReviewAction): Promise<DownloadJob> {
    const parsedAction = ReviewActionSchema.parse(action);
    const row = await this.call<unknown>(`/api/jobs/${encodeURIComponent(jobId)}/resolve`, {
      method: "POST",
      body: JSON.stringify(parsedAction),
    });
    return normalizeDownloadJobCover(DownloadJobSchema.parse(row), this.baseUrl);
  }

  async deleteDownloadJob(jobId: string): Promise<void> {
    await this.call(`/api/downloads/${encodeURIComponent(jobId)}`, { method: "DELETE" });
  }

  async clearDownloadLogs(): Promise<void> {
    await this.call("/api/downloads", { method: "DELETE" });
  }

  subscribeDownloads(onEvent: (job: DownloadJob) => void, onStatus?: (status: DownloadStreamStatus) => void): () => void {
    const controller = new AbortController();
    onStatus?.("connecting");
    void this.readSseEvents(
      "/api/downloads/events",
      controller.signal,
      (raw) => onEvent(normalizeDownloadJobCover(DownloadJobSchema.parse(JSON.parse(raw)), this.baseUrl)),
      onStatus,
    ).catch((error: unknown) => {
      if (!controller.signal.aborted) console.error("Udeck download event stream failed", error);
    }).finally(() => {
      if (!controller.signal.aborted) onStatus?.("disconnected");
    });
    return () => controller.abort();
  }

  private async readSseEvents(
    path: string,
    signal: AbortSignal,
    onData: (rawJson: string) => void,
    onStatus?: (status: DownloadStreamStatus) => void,
  ): Promise<void> {
    const response = await this.request(`${this.baseUrl}${path}`, {
      headers: {
        Accept: "text/event-stream",
        ...(this.authorization ? { Authorization: this.authorization } : {}),
      },
      signal,
    });
    if (!response.ok) throw new Error(`Udeck API ${response.status}: ${await response.text()}`);
    if (!response.body) throw new Error("Udeck API did not provide an event stream");
    onStatus?.("connected");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const event = block
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (event) onData(event);
          boundary = buffer.indexOf("\n\n");
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  async listLibrary(query = ""): Promise<Track[]> {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    const rows = await this.call<unknown>(`/api/library${params.size ? `?${params}` : ""}`);
    return TrackSchema.array().parse(rows).map((track) => mapTrackCover(track, this.baseUrl));
  }

  async queryLibrary(
    filters: Partial<LibraryFilters> = {},
    options: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {}
  ): Promise<LibraryQueryResult> {
    const params = new URLSearchParams();
    params.set("include_facets", "true");
    if (filters.q?.trim()) params.set("q", filters.q.trim());
    for (const artist of filters.artists ?? []) {
      if (artist) params.append("artists", artist);
    }
    for (const album of filters.albums ?? []) {
      if (album) params.append("albums", album);
    }
    for (const fmt of filters.formats ?? []) {
      params.append("formats", fmt);
    }
    if (filters.status && filters.status !== "all") params.set("status", filters.status);
    if (filters.addedPreset && filters.addedPreset !== "all") {
      const { fromSec, toSec } = resolveAddedDateBounds({
        addedPreset: filters.addedPreset,
        addedFrom: filters.addedFrom ?? "",
        addedTo: filters.addedTo ?? "",
      });
      if (fromSec !== null) params.set("added_from", String(fromSec));
      if (toSec !== null) params.set("added_to", String(toSec));
    }
    if (filters.durationMin !== undefined && filters.durationMin !== null) {
      params.set("duration_min", String(filters.durationMin));
    }
    if (filters.durationMax !== undefined && filters.durationMax !== null) {
      params.set("duration_max", String(filters.durationMax));
    }
    if (filters.sort) params.set("sort", filters.sort);
    if (filters.order) params.set("order", filters.order);
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.cursor) params.set("cursor", options.cursor);

    const payload = await this.call<unknown>(`/api/library?${params.toString()}`, {
      signal: options.signal,
    });
    const parsed = LibraryQueryResultSchema.parse(payload);
    return { ...parsed, items: parsed.items.map((track) => mapTrackCover(track, this.baseUrl)) };
  }

  async scanLibrary(): Promise<{ scanned: number; added: number; removed: number }> {
    return this.call("/api/library/scan", { method: "POST" });
  }

  async refreshLibrary(): Promise<Track[]> {
    const res = await this.call<{ tracks: unknown }>("/api/library/refresh", { method: "POST" });
    return TrackSchema.array().parse(res.tracks).map((track) => mapTrackCover(track, this.baseUrl));
  }

  async removeTrackFromIndex(trackId: string): Promise<void> {
    await this.call(`/api/library/${encodeURIComponent(trackId)}`, { method: "DELETE" });
  }

  async planTrashTracks(trackIds: string[]): Promise<PlanCard> {
    return PlanCardSchema.parse(
      await this.call("/api/tracks/trash/plan", {
        method: "POST",
        body: JSON.stringify({ track_ids: trackIds }),
      }),
    );
  }

  async executeTrashTracks(planId: string): Promise<ActivityLogEntry> {
    return ActivityLogEntrySchema.parse(
      await this.call("/api/tracks/trash/execute", {
        method: "POST",
        body: JSON.stringify({ plan_id: planId }),
      }),
    );
  }

  async getCoverSettings(): Promise<{ square_crop: boolean }> {
    const res = await this.call<{ square_crop?: unknown }>("/api/settings/covers");
    return { square_crop: Boolean(res.square_crop) };
  }

  async saveCoverSettings(squareCrop: boolean): Promise<{ square_crop: boolean }> {
    const res = await this.call<{ square_crop?: unknown }>("/api/settings/covers", {
      method: "POST",
      body: JSON.stringify({ square_crop: Boolean(squareCrop) }),
    });
    return { square_crop: Boolean(res.square_crop) };
  }

  async getMusicBrainzDebugSettings(): Promise<{ enabled: boolean }> {
    const res = await this.call<{ enabled?: unknown }>("/api/settings/musicbrainz-debug");
    return { enabled: Boolean(res.enabled) };
  }

  async saveMusicBrainzDebugSettings(enabled: boolean): Promise<{ enabled: boolean }> {
    const res = await this.call<{ enabled?: unknown }>("/api/settings/musicbrainz-debug", {
      method: "POST",
      body: JSON.stringify({ enabled: Boolean(enabled) }),
    });
    return { enabled: Boolean(res.enabled) };
  }

  async planCoverBackfill(): Promise<PlanCard> {
    return PlanCardSchema.parse(await this.call("/api/tracks/covers/plan", { method: "POST" }));
  }

  async executeCoverBackfill(planId: string): Promise<CoverBackfillResult> {
    return this.call<CoverBackfillResult>("/api/tracks/covers/execute", {
      method: "POST",
      body: JSON.stringify({ plan_id: planId }),
    });
  }

  async listDuplicates(): Promise<DuplicateGroup[]> {
    return DuplicateGroupSchema.array().parse(await this.call("/api/duplicates"));
  }

  async planDuplicatesApply(groupId: string, actions: DuplicateAction[]): Promise<PlanCard> {
    return PlanCardSchema.parse(await this.call("/api/duplicates/plan", { method: "POST", body: JSON.stringify({ group_id: groupId, actions }) }));
  }

  async applyDuplicatesPlan(planId: string): Promise<ActivityLogEntry> {
    return ActivityLogEntrySchema.parse(await this.call("/api/duplicates/apply", { method: "POST", body: JSON.stringify({ plan_id: planId }) }));
  }

  async planCleanup(filter: ChatFilter): Promise<PlanCard> {
    return PlanCardSchema.parse(await this.call("/api/cleanup/plan", { method: "POST", body: JSON.stringify(filter) }));
  }

  async executeCleanup(planId: string): Promise<ActivityLogEntry> {
    return ActivityLogEntrySchema.parse(await this.call("/api/cleanup/execute", { method: "POST", body: JSON.stringify({ plan_id: planId }) }));
  }

  async listActivity(): Promise<ActivityLogEntry[]> {
    return ActivityLogEntrySchema.array().parse(await this.call("/api/activity"));
  }

  async clearActivity(): Promise<{ cleared: number }> {
    return this.call<{ cleared: number }>("/api/activity", { method: "DELETE" });
  }

  async undoActivity(activityId?: string): Promise<ActivityLogEntry> {
    return ActivityLogEntrySchema.parse(await this.call("/api/activity/undo", { method: "POST", body: JSON.stringify({ activity_id: activityId ?? null }) }));
  }

  async purgeExpiredTrash(): Promise<{ purged: number }> {
    return this.call("/api/activity/purge", { method: "POST" });
  }

  async parseQuery(text: string): Promise<{ artist: string; title: string; used_llm: boolean }> {
    return this.call("/api/llm/parse-query", { method: "POST", body: JSON.stringify({ text }) });
  }

  async routeAsk(text: string, context: { has_result_set: boolean; result_count?: number; active_job?: boolean; failed_job?: boolean; recent_turns?: string[] }): Promise<AskRouteResult> {
    return AskRouteResultSchema.parse(await this.call("/api/llm/route", { method: "POST", body: JSON.stringify({ text, context }) }));
  }

  async getModelStatus(): Promise<ModelStatus> {
    return ModelStatusSchema.parse(await this.call("/api/llm/status"));
  }

  async setIntentMode(mode: IntentEngineMode): Promise<ModelStatus> {
    return ModelStatusSchema.parse(
      await this.call("/api/llm/settings", {
        method: "POST",
        body: JSON.stringify({ intent_mode: mode }),
      }),
    );
  }

  async setLlmIntentEnabled(enabled: boolean): Promise<ModelStatus> {
    return ModelStatusSchema.parse(
      await this.call("/api/llm/settings", {
        method: "POST",
        body: JSON.stringify({ intent_llm_enabled: enabled }),
      }),
    );
  }

  async unloadModel(): Promise<void> {
    await this.call("/api/llm/unload", { method: "POST" });
  }

  async startModelDownload(): Promise<ModelStatus> {
    return ModelStatusSchema.parse(await this.call("/api/llm/download", { method: "POST" }));
  }

  async cancelModelDownload(): Promise<ModelStatus> {
    return ModelStatusSchema.parse(await this.call("/api/llm/download/cancel", { method: "POST" }));
  }

  async deleteModel(): Promise<ModelStatus> {
    return ModelStatusSchema.parse(await this.call("/api/llm/model", { method: "DELETE" }));
  }

  async updateYtdlp(): Promise<CommandStepLog> {
    return CommandStepLogSchema.parse(await this.call("/api/system/ytdlp-update", { method: "POST" }));
  }

  async parseIntent(
    input: { text: string; mode?: IntentMode | null; has_active_plan?: boolean; artist_context?: string | null; language?: "pt" | "en" },
    signal?: AbortSignal,
  ): Promise<IntentProposal> {
    const parsed = IntentProposalSchema.parse(
      await this.call("/api/intent/parse", { method: "POST", body: JSON.stringify(input), signal }),
    );
    if (!parsed.fallback_candidates?.length) {
      return parsed;
    }
    return {
      ...parsed,
      fallback_candidates: parsed.fallback_candidates.map((item) => mapCoverRefField(item, this.baseUrl)),
    };
  }

  async recordIntentDiagnostic(diagId: string, correctedSlots: Record<string, unknown>): Promise<void> {
    await this.call(`/api/intent/diagnostic/${encodeURIComponent(diagId)}`, {
      method: "POST",
      body: JSON.stringify({ corrected_slots: correctedSlots }),
    });
  }

  async searchAlbums(
    album: string,
    artist?: string,
    refresh = false,
    includeOtherTypes = false,
    limit = 5,
    signal?: AbortSignal,
  ): Promise<AlbumSearchResponse> {
    const params = new URLSearchParams({ album, limit: String(limit) });
    if (artist?.trim()) params.set("artist", artist.trim());
    if (includeOtherTypes) params.set("include_other_types", "true");
    if (refresh) params.set("refresh", "true");
    return AlbumSearchResponseSchema.parse(await this.call(`/api/albums/search?${params}`, { signal }));
  }

  async getAlbumTracks(
    releaseGroupId: string,
    releaseId?: string,
    refresh = false,
    signal?: AbortSignal,
  ): Promise<AlbumTracksResponse> {
    const params = new URLSearchParams();
    if (releaseId?.trim()) params.set("release_id", releaseId.trim());
    if (refresh) params.set("refresh", "true");
    const qs = params.size ? `?${params}` : "";
    return AlbumTracksResponseSchema.parse(
      await this.call(`/api/albums/${encodeURIComponent(releaseGroupId)}/tracks${qs}`, { signal }),
    );
  }

  async searchArtists(q: string, refresh = false, signal?: AbortSignal): Promise<ArtistSearchResponse> {
    const params = new URLSearchParams({ q });
    if (refresh) params.set("refresh", "true");
    return ArtistSearchResponseSchema.parse(await this.call(`/api/artists/search?${params}`, { signal }));
  }

  async getArtistLatest(
    artistId: string,
    count = 5,
    kind: "release" | "tracks" | "albums" = "release",
    includeLive = false,
    refresh = false,
    signal?: AbortSignal,
  ): Promise<ArtistLatestResponse> {
    const params = new URLSearchParams({ count: String(count), kind });
    if (includeLive) params.set("include_live", "true");
    if (refresh) params.set("refresh", "true");
    return ArtistLatestResponseSchema.parse(
      await this.call(`/api/artists/${encodeURIComponent(artistId)}/latest?${params}`, { signal }),
    );
  }

  async getChatState(): Promise<ChatStateResponse> {
    return ChatStateResponseSchema.parse(await this.call("/api/chat/thread"));
  }

  async saveActiveThread(input: { id: string; title: string; messages: PersistedChatMessage[] }): Promise<ChatThread> {
    return ChatThreadSchema.parse(
      await this.call("/api/chat/thread", { method: "PUT", body: JSON.stringify(input) }),
    );
  }

  async archiveActiveThread(): Promise<ChatThread | null> {
    const res = await this.call<{ archived: unknown }>("/api/chat/thread/archive", { method: "POST" });
    return res.archived ? ChatThreadSchema.parse(res.archived) : null;
  }

  async clearActiveThread(): Promise<void> {
    await this.call("/api/chat/thread", { method: "DELETE" });
  }

  async planAlbum(input: Record<string, unknown>): Promise<AlbumPlanResponse> {
    return AlbumPlanResponseSchema.parse(
      await this.call("/api/albums/plan", { method: "POST", body: JSON.stringify(input) }),
    );
  }

  async confirmAlbum(input: {
    plan_id: string;
    selected_positions?: number[];
    audio_format?: DownloadFormat;
  }): Promise<AlbumConfirmResponse> {
    const parsed = AlbumConfirmResponseSchema.parse(
      await this.call("/api/albums/confirm", { method: "POST", body: JSON.stringify(input) }),
    );
    return {
      ...parsed,
      jobs: parsed.jobs.map((job) => normalizeDownloadJobCover(job, this.baseUrl)),
    };
  }

  async planTrackBatch(input: {
    queries: string[];
    title?: string;
    audio_format?: DownloadFormat;
  }): Promise<TrackBatchPlanResponse> {
    return TrackBatchPlanResponseSchema.parse(
      await this.call("/api/tracks/batch/plan", { method: "POST", body: JSON.stringify(input) }),
    );
  }

  async confirmTrackBatch(input: {
    plan_id: string;
    selected_positions: number[];
    format?: DownloadFormat;
    chat_id?: string | null;
  }): Promise<TrackBatchConfirmResponse> {
    const parsed = TrackBatchConfirmResponseSchema.parse(
      await this.call("/api/tracks/batch/confirm", { method: "POST", body: JSON.stringify(input) }),
    );
    return {
      ...parsed,
      jobs: parsed.jobs.map((job) => normalizeDownloadJobCover(job, this.baseUrl)),
    };
  }

  async cancelBatch(batchId: string): Promise<DownloadJob[]> {
    const res = await this.call<{ jobs: unknown }>(`/api/batches/${encodeURIComponent(batchId)}/cancel`, {
      method: "POST",
    });
    return DownloadJobSchema.array()
      .parse(res.jobs)
      .map((job) => normalizeDownloadJobCover(job, this.baseUrl));
  }

  async retryBatch(batchId: string): Promise<DownloadJob[]> {
    const res = await this.call<{ jobs: unknown }>(`/api/batches/${encodeURIComponent(batchId)}/retry`, {
      method: "POST",
    });
    return DownloadJobSchema.array()
      .parse(res.jobs)
      .map((job) => normalizeDownloadJobCover(job, this.baseUrl));
  }

  async listChats(params?: { limit?: number; cursor?: string | null }): Promise<ChatListResponse> {
    return mockEngine.listChats(params);
  }

  async createChat(input?: { title?: string; firstMessage?: string }): Promise<ChatSession> {
    return mockEngine.createChat(input);
  }

  async getChat(id: string): Promise<ChatDetail | null> {
    return mockEngine.getChat(id);
  }

  async renameChat(id: string, title: string): Promise<ChatSession> {
    return mockEngine.renameChat(id, title);
  }

  async deleteChat(id: string): Promise<void> {
    return mockEngine.deleteChat(id);
  }

  async saveChatMessages(chatId: string, messages: PersistedChatMessage[], title?: string): Promise<ChatSession | null> {
    return mockEngine.saveChatMessages?.(chatId, messages, title) ?? null;
  }

  async listChatEvents(chatId: string, cursor?: string | null): Promise<ChatEventsResponse> {
    return mockEngine.listChatEvents(chatId, cursor);
  }

  async setChatContext(chatId: string, ctx: ChatContext): Promise<ChatContext> {
    return mockEngine.setChatContext(chatId, ctx);
  }

  async updateTrackTags(id: string, patch: TrackTagsPatch): Promise<Track> {
    const row = await this.call<unknown>(`/api/tracks/${encodeURIComponent(id)}/tags`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    return mapTrackCover(TrackSchema.parse(row), this.baseUrl);
  }

  async suggestMusicBrainzMetadata(id: string): Promise<MusicBrainzMetadataSuggestion> {
    return this.call<MusicBrainzMetadataSuggestion>(`/api/tracks/${encodeURIComponent(id)}/musicbrainz-suggestion`);
  }

  async bulkUpdateTags(plan: BulkEditPlan): Promise<{ updated: Track[]; activityId: string }> {
    const res = await this.call<{ updated: unknown; activityId: unknown }>("/api/tracks/tags/bulk", {
      method: "POST",
      body: JSON.stringify(plan),
    });
    const updated = TrackSchema.array()
      .parse(res.updated)
      .map((track) => mapTrackCover(track, this.baseUrl));
    const activityId = typeof res.activityId === "string" ? res.activityId : String(res.activityId ?? "");
    return { updated, activityId };
  }

  async listLabels(): Promise<string[]> {
    const rows = await this.call<unknown>("/api/library/labels");
    return Array.isArray(rows) ? rows.map((item) => String(item)) : [];
  }

  async suggestMetadata(field: MetadataSuggestField, query: string): Promise<string[]> {
    const params = new URLSearchParams({ field, q: query });
    const rows = await this.call<unknown>(`/api/library/metadata/suggest?${params.toString()}`);
    return Array.isArray(rows) ? rows.map((item) => String(item)) : [];
  }

  async getPlayerState(): Promise<PlayerState> {
    return PlayerStateSchema.parse(await this.call("/player/state"));
  }

  subscribePlayer(onEvent: (state: PlayerState) => void): () => void {
    const controller = new AbortController();
    let receivedSseEvent = false;
    void this.readSseEvents("/player/events", controller.signal, (raw) => {
      try {
        const parsed = PlayerStateSchema.parse(JSON.parse(raw));
        receivedSseEvent = true;
        onEvent(parsed);
      } catch (error: unknown) {
        if (!controller.signal.aborted) console.error("Udeck player event parse failed", error);
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) console.error("Udeck player event stream failed", error);
    });
    void this.getPlayerState()
      .then((state) => {
        if (!controller.signal.aborted && !receivedSseEvent) onEvent(state);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }

  async play(trackIds: string[], startIndex = 0): Promise<PlayerState> {
    return PlayerStateSchema.parse(
      await this.call("/player/play", {
        method: "POST",
        body: JSON.stringify({ trackIds, startIndex }),
      }),
    );
  }

  async enqueue(trackIds: string[], mode: EnqueueMode): Promise<QueueItem[]> {
    return QueueItemSchema.array().parse(
      await this.call("/player/enqueue", {
        method: "POST",
        body: JSON.stringify({ trackIds, mode }),
      }),
    );
  }

  async pause(): Promise<PlayerState> {
    return PlayerStateSchema.parse(await this.call("/player/pause", { method: "POST" }));
  }

  async resume(): Promise<PlayerState> {
    return PlayerStateSchema.parse(await this.call("/player/resume", { method: "POST" }));
  }

  async next(): Promise<PlayerState> {
    return PlayerStateSchema.parse(await this.call("/player/next", { method: "POST" }));
  }

  async prev(): Promise<PlayerState> {
    return PlayerStateSchema.parse(await this.call("/player/prev", { method: "POST" }));
  }

  async seek(elapsedSec: number): Promise<PlayerState> {
    return PlayerStateSchema.parse(
      await this.call("/player/seek", {
        method: "POST",
        body: JSON.stringify({ elapsedSec }),
      }),
    );
  }

  async setVolume(volume: number): Promise<PlayerState> {
    return PlayerStateSchema.parse(
      await this.call("/player/volume", {
        method: "POST",
        body: JSON.stringify({ volume }),
      }),
    );
  }

  async setOptions(options: PlayerOptionsPatch): Promise<PlayerState> {
    return PlayerStateSchema.parse(
      await this.call("/player/options", {
        method: "POST",
        body: JSON.stringify(options),
      }),
    );
  }

  async getQueue(): Promise<QueueItem[]> {
    return QueueItemSchema.array().parse(await this.call("/player/queue"));
  }

  async moveQueueItem(fromPosition: number, toPosition: number): Promise<QueueItem[]> {
    return QueueItemSchema.array().parse(
      await this.call("/player/queue/move", {
        method: "POST",
        body: JSON.stringify({ fromPosition, toPosition }),
      }),
    );
  }

  async removeQueueItem(position: number): Promise<QueueItem[]> {
    return QueueItemSchema.array().parse(
      await this.call(`/player/queue/${encodeURIComponent(String(position))}`, {
        method: "DELETE",
      }),
    );
  }

  async clearQueue(): Promise<QueueItem[]> {
    return QueueItemSchema.array().parse(await this.call("/player/queue", { method: "DELETE" }));
  }

  async getMpdSettings(): Promise<MpdSettings> {
    return MpdSettingsSchema.parse(await this.call("/player/settings"));
  }

  async saveMpdSettings(patch: MpdSettingsPatch): Promise<MpdSettings> {
    return MpdSettingsSchema.parse(
      await this.call("/player/settings", {
        method: "POST",
        body: JSON.stringify(patch),
      }),
    );
  }

  async testMpdConnection(): Promise<MpdConnectionTestResult> {
    return MpdConnectionTestResultSchema.parse(await this.call("/player/test", { method: "POST" }));
  }
}
