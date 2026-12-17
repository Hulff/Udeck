import type {
  ActivityLogEntry,
  AlbumConfirmResponse,
  AlbumPlanResponse,
  AlbumSearchResponse,
  AlbumTracksResponse,
  ArtistLatestResponse,
  ArtistSearchResponse,
  BulkEditPlan,
  ChatContext,
  ChatDetail,
  ChatEventsResponse,
  ChatListResponse,
  ChatSession,
  ChatStateResponse,
  ChatThread,
  CommandStepLog,
  DownloadJob,
  DuplicateAction,
  DuplicateGroup,
  EnqueueMode,
  IntentEngineMode,
  IntentProposal,
  LibraryFilters,
  LibraryQueryResult,
  MetadataSuggestField,
  ModelStatus,
  MpdSettings,
  MpdSettingsPatch,
  MusicBrainzMetadataSuggestion,
  PlanCard,
  PlayerOptionsPatch,
  PlayerState,
  QueueItem,
  ReviewAction,
  RuntimeCapabilities,
  SearchResult,
  Track,
  TrackTagsPatch,
} from "@udeck/contracts";
import type { PrototypePlaybackEngine } from "../mockEngine";
import { getRuntimeCapabilities, tauriInvoke, tauriListen } from "../lib/tauriBridge";

function mapTrackWithCover(raw: Record<string, unknown>): Track {
  const id = String(raw.id ?? "");
  const hasCover = Boolean(raw.has_cover ?? raw.hasCover ?? false);
  return {
    ...(raw as unknown as Track),
    has_cover: hasCover,
    coverRef: hasCover && id ? `udeck://cover/track/${encodeURIComponent(id)}` : null,
  };
}

function mapPlayerStatus(rawStatus: unknown): PlayerState["status"] {
  const s = String(rawStatus ?? "stop").toLowerCase();
  if (s === "playing" || s === "play") return "play";
  if (s === "paused" || s === "pause") return "pause";
  if (s === "offline") return "offline";
  return "stop";
}

function mapPlayerState(raw: Record<string, unknown> | null | undefined): PlayerState {
  const r = raw ?? {};
  const opts = (r.options as Record<string, unknown> | undefined) ?? {};
  const status = mapPlayerStatus(r.status);
  return {
    status,
    state: status,
    trackId: (r.trackId ?? r.currentTrackId ?? r.current_track_id ?? null) as string | null,
    songId: (r.songId ?? r.currentTrackId ?? r.current_track_id ?? null) as string | null,
    elapsedSec: Number(r.elapsedSec ?? r.elapsed_sec ?? 0),
    durationSec: (r.durationSec ?? r.duration_sec ?? null) as number | null,
    volume: (r.volume ?? 78) as number | null,
    repeat: Boolean(r.repeat ?? opts.repeat ?? false),
    single: Boolean(r.single ?? opts.single ?? false),
    random: Boolean(r.random ?? opts.random ?? false),
    consume: Boolean(r.consume ?? opts.consume ?? false),
    queueVersion: Number(r.queueVersion ?? r.queue_version ?? 0),
    errorCode: (r.errorCode ?? null) as string | null,
    errorMessage: (r.errorMessage ?? null) as string | null,
  };
}

function mapQueueItems(raw: unknown): QueueItem[] {
  const items = Array.isArray(raw) ? raw : [];
  return items.map((item, idx) => {
    const rec = (item ?? {}) as Record<string, unknown>;
    const trackId = (rec.trackId ?? rec.track_id ?? null) as string | null;
    return {
      position: Number(rec.position ?? idx),
      trackId,
      songId: (rec.songId ?? trackId ?? null) as string | null,
      title: String(rec.title ?? ""),
      artist: String(rec.artist ?? ""),
      durationSec: (rec.durationSec ?? rec.duration_sec ?? null) as number | null,
    };
  });
}

function mapLibraryQueryResult(raw: Record<string, unknown> | null | undefined): LibraryQueryResult {
  const r = raw ?? {};
  const rawItems = Array.isArray(r.items) ? (r.items as Array<Record<string, unknown>>) : [];
  const items = rawItems.map(mapTrackWithCover);
  const totalCount = Number(r.total_count ?? r.total ?? items.length);
  const filteredCount = Number(r.filtered_count ?? r.total ?? items.length);
  const totalDurationSec = Number(
    r.total_duration_sec ?? items.reduce((acc, t) => acc + (Number(t.duration_sec) || 0), 0),
  );
  const rawFacets = (r.facets as Record<string, unknown> | undefined) ?? {};
  const rawStatuses = rawFacets.statuses;
  const statuses = Array.isArray(rawStatuses)
    ? rawStatuses
    : rawStatuses && typeof rawStatuses === "object"
      ? [
          { value: "all", count: Number((rawStatuses as Record<string, unknown>).all ?? 0) },
          { value: "present", count: Number((rawStatuses as Record<string, unknown>).present ?? 0) },
          { value: "duplicates", count: Number((rawStatuses as Record<string, unknown>).duplicates ?? 0) },
          { value: "missing", count: Number((rawStatuses as Record<string, unknown>).missing ?? 0) },
          {
            value: "incomplete_tags",
            count: Number(
              (rawStatuses as Record<string, unknown>).incompleteTags ??
                (rawStatuses as Record<string, unknown>).incomplete_tags ??
                0,
            ),
          },
        ]
      : [];

  return {
    items,
    filtered_count: filteredCount,
    total_count: totalCount,
    total_duration_sec: totalDurationSec,
    next_cursor: (r.next_cursor ?? r.nextCursor ?? null) as string | null,
    facets: {
      artists: Array.isArray(rawFacets.artists) ? rawFacets.artists : [],
      albums: Array.isArray(rawFacets.albums) ? rawFacets.albums : [],
      genres: Array.isArray(rawFacets.genres) ? rawFacets.genres : [],
      labels: Array.isArray(rawFacets.labels) ? rawFacets.labels : [],
      formats: Array.isArray(rawFacets.formats) ? rawFacets.formats : [],
      statuses,
    },
  };
}

function mapModelStatus(raw: Record<string, unknown> | null | undefined): ModelStatus {
  const r = raw ?? {};
  return {
    installed: Boolean(r.installed ?? r.available ?? false),
    loaded: Boolean(r.loaded ?? false),
    model_name: String(r.model_name ?? r.modelName ?? "Qwen3 0.6B"),
    gguf_size_mb: Number(r.gguf_size_mb ?? 378.3),
    ram_guard_multiplier: Number(r.ram_guard_multiplier ?? 2.0),
    required_free_ram_mb: Number(r.required_free_ram_mb ?? 757),
    free_ram_mb: Number(r.free_ram_mb ?? 0),
    can_load: Boolean(r.can_load ?? r.available ?? false),
    target_ctx: 1024 as const,
    download_progress_pct: (r.download_progress_pct ?? null) as number | null,
    intent_llm_enabled: Boolean(r.intent_llm_enabled ?? r.enabled ?? false),
    llama_server_available: Boolean(r.llama_server_available ?? r.available ?? false),
    server_running: Boolean(r.server_running ?? r.loaded ?? false),
    download_state: (r.download_state ?? "idle") as ModelStatus["download_state"],
    download_error: (r.download_error ?? null) as string | null,
  };
}

function mapIntentProposal(raw: Record<string, unknown> | null | undefined): IntentProposal {
  const r = raw ?? {};
  const rawSlots = (r.slots as Record<string, unknown> | undefined) ?? {};
  const rawTracks = Array.isArray(rawSlots.tracks) ? rawSlots.tracks : null;
  const tracks = rawTracks
    ? rawTracks
        .map((t) => {
          if (typeof t === "string") return t;
          if (t && typeof t === "object") {
            const rec = t as Record<string, unknown>;
            const artist = typeof rec.artist === "string" ? rec.artist.trim() : "";
            const title = typeof rec.title === "string" ? rec.title.trim() : "";
            return [artist, title].filter(Boolean).join(" - ");
          }
          return "";
        })
        .filter(Boolean)
    : null;

  const rawIntent = String(r.intent ?? "other");
  const intent = (
    rawIntent === "search_tracks" ? "download_tracks" : rawIntent
  ) as IntentProposal["intent"];

  return {
    intent,
    slots: {
      track: (rawSlots.track ?? null) as string | null,
      album: (rawSlots.album ?? null) as string | null,
      artist: (rawSlots.artist ?? null) as string | null,
      count: (rawSlots.count ?? null) as number | null,
      kind: (rawSlots.kind ?? null) as IntentProposal["slots"]["kind"],
      include: (rawSlots.include ?? null) as number[] | null,
      exclude: (rawSlots.exclude ?? null) as number[] | null,
      range: (rawSlots.range ?? null) as [number, number] | null,
      tracks: tracks && tracks.length > 0 ? tracks : null,
    },
    needs_choice: Array.isArray(r.needs_choice) ? (r.needs_choice as IntentProposal["needs_choice"]) : [],
    inferred_slots: Array.isArray(r.inferred_slots) ? (r.inferred_slots as string[]) : [],
    source: (r.source === "llm" || r.source === "rules" || r.source === "mode" ? r.source : "rules"),
    clarification: typeof r.clarification === "string" ? r.clarification : null,
    clarification_type: (r.clarification_type ?? null) as IntentProposal["clarification_type"],
    clarification_options: Array.isArray(r.clarification_options)
      ? (r.clarification_options as IntentProposal["clarification_options"])
      : [],
    diagnostic_id: typeof r.diagnostic_id === "string" ? r.diagnostic_id : undefined,
    explanation_event: (r.explanation_event ?? null) as IntentProposal["explanation_event"],
    fallback_source: (r.fallback_source ?? null) as IntentProposal["fallback_source"],
    fallback_notice: (r.fallback_notice ?? null) as string | null,
    fallback_candidates: Array.isArray(r.fallback_candidates)
      ? (r.fallback_candidates as IntentProposal["fallback_candidates"])
      : [],
  };
}

export function createTauriEngine(): PrototypePlaybackEngine {
  return {
    getCapabilities(): Promise<RuntimeCapabilities> {
      return getRuntimeCapabilities();
    },

    getMusicFolder(): Promise<string | null> {
      return tauriInvoke<string>("get_music_folder");
    },

    pickMusicFolder(path?: string): Promise<string | null> {
      return tauriInvoke<string | null>("pick_music_folder", { path: path ?? null });
    },

    async search(query, limit = 5) {
      const items = await tauriInvoke<Array<Record<string, unknown>>>("search_tracks", {
        query,
        limit,
      });
      return items.map((c) => {
        const cid = String(c.candidateId ?? c.candidate_id ?? "");
        return {
          id: cid,
          candidate_id: cid,
          title: String(c.title ?? ""),
          channel: String(c.artist ?? ""),
          duration_sec: (c.durationSec ?? c.duration_sec ?? null) as number | null,
          url: "",
          similar_in_library: false,
          similar_track_title: null,
        };
      }) as SearchResult[];
    },

    async startDownload(input) {
      const candidateId =
        (input as { candidate_id?: string }).candidate_id || input.source_url || input.query;
      return tauriInvoke<DownloadJob>("download_start", {
        query: input.query,
        candidateId,
        format: input.format ?? "m4a",
        chatId: input.chatId ?? null,
      });
    },

    cancelDownload(jobId) {
      return tauriInvoke<DownloadJob>("download_cancel", { jobId });
    },

    retryDownload(jobId) {
      return tauriInvoke<DownloadJob>("download_retry", { jobId });
    },

    retryJob(jobId) {
      return tauriInvoke<DownloadJob>("download_retry", { jobId });
    },

    async retryFailed() {
      return [];
    },

    skipJob(jobId) {
      return tauriInvoke<DownloadJob>("download_skip", { jobId });
    },

    async resolveReview(jobId, action: ReviewAction) {
      return tauriInvoke<DownloadJob>("download_retry", { jobId, action });
    },

    subscribeDownloads(onEvent) {
      return tauriListen<DownloadJob>("downloads:event", onEvent);
    },

    async listLibrary(query) {
      const rows = await tauriInvoke<Array<Record<string, unknown>>>("library_list", {
        query: query ?? null,
      });
      return rows.map(mapTrackWithCover);
    },

    async queryLibrary(filters?: Partial<LibraryFilters>, options?: { cursor?: string | null; limit?: number }) {
      const raw = await tauriInvoke<Record<string, unknown>>("library_query", {
        params: {
          q: filters?.q,
          artists: filters?.artists,
          albums: filters?.albums,
          formats: filters?.formats,
          status: filters?.status,
          addedFrom: filters?.addedFrom,
          addedTo: filters?.addedTo,
          durationMin: filters?.durationMin,
          durationMax: filters?.durationMax,
          sort: filters?.sort,
          order: filters?.order,
          limit: options?.limit,
          cursor: options?.cursor,
        },
      });
      return mapLibraryQueryResult(raw);
    },

    async refreshLibrary() {
      await tauriInvoke("library_scan");
      return this.listLibrary();
    },

    async deleteDownloadJob(_jobId: string) {},

    async clearDownloadLogs() {},

    async removeTrackFromIndex(trackId: string) {
      const plan = await tauriInvoke<PlanCard>("trash_plan", { trackIds: [trackId] });
      await tauriInvoke("trash_execute", { planId: plan.plan_id });
    },

    async planTrashTracks(trackIds: string[]) {
      return tauriInvoke<PlanCard>("trash_plan", { trackIds });
    },

    async executeTrashTracks(planId: string) {
      return tauriInvoke<ActivityLogEntry>("trash_execute", { planId });
    },

    async listDuplicates(): Promise<DuplicateGroup[]> {
      return [];
    },

    async planDuplicatesApply(_groupId: string, _actions: DuplicateAction[]): Promise<PlanCard> {
      throw new Error("Duplicate plan command pending");
    },

    async applyDuplicatesPlan(_planId: string): Promise<ActivityLogEntry> {
      throw new Error("Duplicate apply command pending");
    },

    listActivity() {
      return tauriInvoke<ActivityLogEntry[]>("activity_list");
    },

    undoActivity(activityId?: string) {
      return tauriInvoke<ActivityLogEntry>("activity_undo", { activityId: activityId ?? null });
    },

    async clearActivity() {
      return { cleared: 0 };
    },

    async parseIntent(input) {
      const raw = await tauriInvoke<Record<string, unknown>>("intent_parse", {
        text: input.text,
        mode: input.mode ?? null,
        hasActivePlan: input.has_active_plan ?? false,
      });
      return mapIntentProposal(raw);
    },

    async recordIntentDiagnostic() {},

    async searchAlbums(): Promise<AlbumSearchResponse> {
      return { candidates: [] } as unknown as AlbumSearchResponse;
    },

    async getAlbumTracks(): Promise<AlbumTracksResponse> {
      return { tracks: [] } as unknown as AlbumTracksResponse;
    },

    async searchArtists(): Promise<ArtistSearchResponse> {
      return { candidates: [] } as unknown as ArtistSearchResponse;
    },

    async planAlbum(): Promise<AlbumPlanResponse> {
      throw new Error("Album plan command pending");
    },

    async confirmAlbum(): Promise<AlbumConfirmResponse> {
      throw new Error("Album confirm command pending");
    },

    async cancelBatch() {
      return [];
    },

    async retryBatch() {
      return [];
    },

    async setIntentMode(_mode: IntentEngineMode) {
      return this.getModelStatus();
    },

    async setLlmIntentEnabled(_enabled: boolean) {
      return this.getModelStatus();
    },

    async getChatState(): Promise<ChatStateResponse> {
      return { active: null, archived: [] } as unknown as ChatStateResponse;
    },

    async saveActiveThread(input): Promise<ChatThread> {
      return {
        id: input.id,
        title: input.title,
        messages: input.messages,
        archived: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } as unknown as ChatThread;
    },

    async archiveActiveThread() {
      return null;
    },

    async clearActiveThread() {},

    async getModelStatus() {
      const raw = await tauriInvoke<Record<string, unknown>>("llm_status");
      return mapModelStatus(raw);
    },

    async startModelDownload() {
      const raw = await tauriInvoke<Record<string, unknown>>("llm_status");
      return mapModelStatus(raw);
    },

    async cancelModelDownload() {
      const raw = await tauriInvoke<Record<string, unknown>>("llm_status");
      return mapModelStatus(raw);
    },

    async deleteModel() {
      const raw = await tauriInvoke<Record<string, unknown>>("llm_status");
      return mapModelStatus(raw);
    },

    unloadModel() {
      return tauriInvoke<void>("llm_unload");
    },

    async updateYtdlp(): Promise<CommandStepLog> {
      const stdout = await tauriInvoke<string>("system_ytdlp_update");
      return {
        command: "yt-dlp -U",
        output_lines: stdout ? stdout.split("\n") : [],
        exit_code: 0,
      };
    },

    async listChats(): Promise<ChatListResponse> {
      return { items: [], nextCursor: null, total: 0 };
    },

    async createChat(input?: { title?: string; firstMessage?: string }): Promise<ChatSession> {
      const now = new Date().toISOString();
      return {
        id: crypto.randomUUID(),
        title: input?.title ?? input?.firstMessage ?? "Nova conversa",
        createdAt: now,
        updatedAt: now,
        messageCount: 0,
      };
    },

    async getChat(): Promise<ChatDetail | null> {
      return null;
    },

    async renameChat(id: string, title: string): Promise<ChatSession> {
      return { id, title } as unknown as ChatSession;
    },

    async deleteChat(): Promise<void> {},

    async listChatEvents(): Promise<ChatEventsResponse> {
      return { events: [], next_cursor: null } as unknown as ChatEventsResponse;
    },

    async setChatContext(_chatId: string, ctx: ChatContext): Promise<ChatContext> {
      return ctx;
    },

    async updateTrackTags(id: string, patch: TrackTagsPatch) {
      const updated = await tauriInvoke<Record<string, unknown>>("track_update_tags", {
        trackId: id,
        patch,
      });
      return mapTrackWithCover(updated);
    },

    async suggestMusicBrainzMetadata(_id: string): Promise<MusicBrainzMetadataSuggestion> {
      throw new Error("MusicBrainz suggestion pending");
    },

    async bulkUpdateTags(_plan: BulkEditPlan) {
      return { updated: [], activityId: "" };
    },

    listLabels() {
      return tauriInvoke<string[]>("library_labels");
    },

    suggestMetadata(field: MetadataSuggestField, query: string) {
      return tauriInvoke<string[]>("library_suggest_metadata", { field, query });
    },

    async getArtistLatest(): Promise<ArtistLatestResponse> {
      throw new Error("Artist latest command pending");
    },

    // --- PlaybackEngine ---
    async getPlayerState() {
      return mapPlayerState(await tauriInvoke<Record<string, unknown>>("player_state"));
    },

    async getQueue() {
      return mapQueueItems(await tauriInvoke<unknown[]>("player_queue"));
    },

    async play(trackIds: string[], startIndex = 0) {
      return mapPlayerState(
        await tauriInvoke<Record<string, unknown>>("player_play", { trackIds, startIndex }),
      );
    },

    async enqueue(trackIds: string[], _mode: EnqueueMode) {
      await tauriInvoke<Record<string, unknown>>("player_enqueue", { trackIds });
      return this.getQueue();
    },

    async pause() {
      return mapPlayerState(await tauriInvoke<Record<string, unknown>>("player_pause"));
    },

    async resume() {
      return mapPlayerState(await tauriInvoke<Record<string, unknown>>("player_resume"));
    },

    async next() {
      return mapPlayerState(await tauriInvoke<Record<string, unknown>>("player_next"));
    },

    async prev() {
      return mapPlayerState(await tauriInvoke<Record<string, unknown>>("player_prev"));
    },

    async seek(positionSec: number) {
      return mapPlayerState(
        await tauriInvoke<Record<string, unknown>>("player_seek", { seconds: positionSec }),
      );
    },

    async setVolume(volume: number) {
      return mapPlayerState(await tauriInvoke<Record<string, unknown>>("player_volume", { volume }));
    },

    async setOptions(options: PlayerOptionsPatch) {
      return mapPlayerState(
        await tauriInvoke<Record<string, unknown>>("player_options", {
          options: {
            random: Boolean(options.random),
            repeat: Boolean(options.repeat),
            single: Boolean(options.single),
            consume: Boolean(options.consume),
          },
        }),
      );
    },

    async moveQueueItem() {
      return this.getQueue();
    },

    async removeQueueItem() {
      return this.getQueue();
    },

    async clearQueue() {
      await tauriInvoke<Record<string, unknown>>("player_clear_queue");
      return [];
    },

    subscribePlayer(onState) {
      return tauriListen<Record<string, unknown>>("player:event", (raw) => {
        onState(mapPlayerState(raw));
      });
    },

    async getMpdSettings(): Promise<MpdSettings> {
      return {
        mode: "external",
        socketPath: null,
        host: "127.0.0.1",
        port: 6600,
        hasPassword: false,
        managedAvailable: false,
        managedRunning: false,
      };
    },

    async saveMpdSettings(_patch: MpdSettingsPatch): Promise<MpdSettings> {
      return this.getMpdSettings();
    },

    async testMpdConnection() {
      return { ok: true, message: "OK" };
    },
  };
}
