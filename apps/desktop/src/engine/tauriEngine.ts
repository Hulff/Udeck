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

export function createTauriEngine(): PrototypePlaybackEngine {
  return {
    getCapabilities(): Promise<RuntimeCapabilities> {
      return getRuntimeCapabilities();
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
      return tauriInvoke<DownloadJob>("download_start", {
        query: input.query,
        candidateId: input.source_url || input.query,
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
      const rawItems = Array.isArray(raw.items) ? (raw.items as Array<Record<string, unknown>>) : [];
      return {
        ...(raw as unknown as LibraryQueryResult),
        items: rawItems.map(mapTrackWithCover),
      };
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
      return tauriInvoke<IntentProposal>("intent_parse", {
        text: input.text,
        mode: input.mode ?? null,
        hasActivePlan: input.has_active_plan ?? false,
      });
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

    getModelStatus() {
      return tauriInvoke<ModelStatus>("llm_status");
    },

    startModelDownload() {
      return tauriInvoke<ModelStatus>("llm_status");
    },

    cancelModelDownload() {
      return tauriInvoke<ModelStatus>("llm_status");
    },

    deleteModel() {
      return tauriInvoke<ModelStatus>("llm_status");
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
      return { items: [], next_cursor: null } as unknown as ChatListResponse;
    },

    async createChat(input?: { title?: string; firstMessage?: string }): Promise<ChatSession> {
      return {
        id: crypto.randomUUID(),
        title: input?.title ?? input?.firstMessage ?? "Nova conversa",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } as unknown as ChatSession;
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
    getPlayerState() {
      return tauriInvoke<PlayerState>("player_state");
    },

    getQueue() {
      return tauriInvoke<QueueItem[]>("player_queue");
    },

    play(trackIds: string[], startIndex = 0) {
      return tauriInvoke<PlayerState>("player_play", { trackIds, startIndex });
    },

    async enqueue(trackIds: string[], _mode: EnqueueMode) {
      await tauriInvoke<PlayerState>("player_enqueue", { trackIds });
      return this.getQueue();
    },

    pause() {
      return tauriInvoke<PlayerState>("player_pause");
    },

    resume() {
      return tauriInvoke<PlayerState>("player_resume");
    },

    next() {
      return tauriInvoke<PlayerState>("player_next");
    },

    prev() {
      return tauriInvoke<PlayerState>("player_prev");
    },

    seek(positionSec: number) {
      return tauriInvoke<PlayerState>("player_seek", { seconds: positionSec });
    },

    setVolume(volume: number) {
      return tauriInvoke<PlayerState>("player_volume", { volume });
    },

    setOptions(options: PlayerOptionsPatch) {
      return tauriInvoke<PlayerState>("player_options", { options });
    },

    async moveQueueItem() {
      return this.getQueue();
    },

    async removeQueueItem() {
      return this.getQueue();
    },

    async clearQueue() {
      await tauriInvoke<PlayerState>("player_clear_queue");
      return [];
    },

    subscribePlayer(onState) {
      return tauriListen<PlayerState>("player:event", onState);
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
