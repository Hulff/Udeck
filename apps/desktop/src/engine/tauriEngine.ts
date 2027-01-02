import type {
  ActivityLogEntry,
  AlbumConfirmResponse,
  AlbumPlanResponse,
  AlbumPlanRequest,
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
  YtdlpCookiesStatus,
} from "@udeck/contracts";
import type { MusicFolderStatus, ParsedTrackTitle, PrototypePlaybackEngine } from "../mockEngine";
import { getRuntimeCapabilities, isTauriRuntime, tauriInvoke, tauriListen } from "../lib/tauriBridge";
import type {
  AppUpdateCheckResult,
  AppUpdateInstallResult,
  AppUpdateProgress,
  AppUpdateSettings,
  AvailableAppUpdate,
} from "../lib/updaterNotes";

function formatTrackLabel(rec: Record<string, unknown>): string | null {
  const title = typeof rec.title === "string" ? rec.title.trim() : "";
  const artist = typeof rec.artist === "string" ? rec.artist.trim() : "";
  if (artist && title) return `${artist} - ${title}`;
  if (title) return title;
  return null;
}

function mapActivityEntry(raw: Record<string, unknown>): ActivityLogEntry {
  let targets: string[] = Array.isArray(raw.targets)
    ? raw.targets.map((v) => String(v))
    : [];

  if (targets.length === 0 && typeof raw.targets_json === "string") {
    try {
      const parsed = JSON.parse(raw.targets_json);
      if (Array.isArray(parsed)) {
        targets = parsed.map((v) => String(v));
      }
    } catch {
      // ignore malformed targets_json
    }
  }

  if (typeof raw.before_state_json === "string" && raw.before_state_json.trim()) {
    try {
      const before = JSON.parse(raw.before_state_json);
      const labels: string[] = [];
      if (Array.isArray(before)) {
        for (const item of before) {
          if (item && typeof item === "object") {
            const obj = item as Record<string, unknown>;
            const tr =
              obj.track && typeof obj.track === "object"
                ? (obj.track as Record<string, unknown>)
                : obj;
            const label = formatTrackLabel(tr);
            if (label) labels.push(label);
          }
        }
      } else if (before && typeof before === "object") {
        const label = formatTrackLabel(before as Record<string, unknown>);
        if (label) labels.push(label);
      }
      if (labels.length > 0) {
        targets = labels;
      }
    } catch {
      // keep targets_json fallback
    }
  }

  return {
    id: String(raw.id ?? ""),
    action: (raw.action as ActivityLogEntry["action"]) ?? "move_to_trash",
    targets,
    before_state:
      raw.before_state && typeof raw.before_state === "object"
        ? (raw.before_state as Record<string, unknown>)
        : {},
    created_at: (raw.created_at as number | string) ?? 0,
    expires_at: (raw.expires_at as number | string) ?? 0,
    undone: Boolean(raw.undone),
  };
}

const INDETERMINATE_DOWNLOAD_STAGES = new Set([
  "resolving",
  "extracting",
  "extraction",
  "preparing",
  "solving_challenge",
  "converting",
  "embedding_cover",
  "saving",
  "tagging",
  "indexing",
]);

const TERMINAL_DOWNLOAD_STATUSES = new Set([
  "done",
  "failed",
  "error",
  "canceled",
  "cancelled",
  "skipped",
  "needs_review",
]);

const STAGE_PROGRESS_MILESTONES: Record<string, number> = {
  extracting: 5,
  extraction: 5,
  preparing: 5,
  resolving: 5,
  solving_challenge: 12,
  downloading: 18,
  converting: 85,
  embedding_cover: 90,
  saving: 93,
  tagging: 95,
  indexing: 98,
};

export function normalizeDownloadEvent(raw: Record<string, unknown>): DownloadJob | null {
  const jobId = String(raw.job_id ?? raw.jobId ?? "").trim();
  if (!jobId || jobId === "null") return null;

  const rawStatus = String(raw.status ?? "").trim();
  const normalizedStatus =
    rawStatus === "completed"
      ? "done"
      : rawStatus ||
        (raw.percent === 100 || raw.progress === 100 ? "done" : "downloading");
  const status = normalizedStatus as DownloadJob["status"];
  const isTerminal = TERMINAL_DOWNLOAD_STATUSES.has(normalizedStatus);

  const stage = isTerminal
    ? undefined
    : typeof raw.stage === "string" && raw.stage.trim()
      ? raw.stage.trim()
      : undefined;
  const stageDetail = isTerminal
    ? null
    : typeof raw.stageDetail === "string"
      ? raw.stageDetail
      : typeof raw.stage_detail === "string"
        ? raw.stage_detail
        : null;

  let progress: number | null;
  if (normalizedStatus === "done") {
    progress = 100;
  } else if (normalizedStatus === "queued" || isTerminal) {
    progress = 0;
  } else if (raw.progress === null || raw.percent === null) {
    progress = null;
  } else if (
    (stage && INDETERMINATE_DOWNLOAD_STAGES.has(stage)) ||
    INDETERMINATE_DOWNLOAD_STAGES.has(normalizedStatus)
  ) {
    progress = null;
  } else if (typeof raw.percent === "number") {
    progress = raw.percent >= 0 ? Math.min(100, Math.round(raw.percent)) : null;
  } else if (typeof raw.progress === "number") {
    if (raw.progress < 0) {
      progress = null;
    } else if (raw.progress > 0 && raw.progress <= 1 && raw.progress_pct === undefined) {
      progress = Math.min(100, Math.round(raw.progress * 100));
    } else {
      progress = Math.min(100, Math.round(raw.progress));
    }
  } else if (typeof raw.progress_pct === "number") {
    progress = Math.min(100, Math.max(0, Math.round(raw.progress_pct)));
  } else {
    progress = null;
  }

  let progress_pct: number;
  if (typeof progress === "number") {
    progress_pct = progress;
  } else if (typeof raw.progress_pct === "number" && raw.progress_pct > 0) {
    progress_pct = Math.min(100, Math.round(raw.progress_pct));
  } else {
    progress_pct = STAGE_PROGRESS_MILESTONES[stage ?? normalizedStatus] ?? 0;
  }

  const speed =
    !isTerminal && typeof raw.speed === "number" && raw.speed > 0 ? raw.speed : null;
  const eta =
    !isTerminal && typeof raw.eta === "number" && raw.eta >= 0 ? raw.eta : null;

  const query =
    typeof raw.query === "string"
      ? raw.query
      : typeof raw.title === "string"
        ? raw.title
        : "";

  const chatId =
    typeof raw.chatId === "string"
      ? raw.chatId
      : typeof raw.chat_id === "string"
        ? raw.chat_id
        : raw.chatId === null || raw.chat_id === null
          ? null
          : undefined;
  const trackId =
    typeof raw.trackId === "string"
      ? raw.trackId
      : typeof raw.track_id === "string"
        ? raw.track_id
        : raw.trackId === null || raw.track_id === null
          ? null
          : undefined;
  const existingTrackId =
    typeof raw.existingTrackId === "string"
      ? raw.existingTrackId
      : typeof raw.existing_track_id === "string"
        ? raw.existing_track_id
        : raw.existingTrackId === null || raw.existing_track_id === null
          ? null
          : undefined;
  const replaceTrackId =
    typeof raw.replaceTrackId === "string"
      ? raw.replaceTrackId
      : typeof raw.replace_track_id === "string"
        ? raw.replace_track_id
        : raw.replaceTrackId === null || raw.replace_track_id === null
          ? null
          : undefined;

  return {
    ...(raw as unknown as DownloadJob),
    job_id: jobId,
    query,
    format: String(raw.format ?? "m4a") as DownloadJob["format"],
    status,
    progress,
    progress_pct,
    stage,
    stageDetail,
    stage_detail: stageDetail,
    speed,
    eta,
    ...(chatId !== undefined ? { chatId } : {}),
    ...(trackId !== undefined ? { trackId } : {}),
    ...(existingTrackId !== undefined ? { existingTrackId } : {}),
    ...(replaceTrackId !== undefined ? { replaceTrackId } : {}),
  };
}

function mapTrackWithCover(raw: Record<string, unknown>): Track {
  const id = String(raw.id ?? "");
  const hasCover = Boolean(raw.has_cover ?? raw.hasCover ?? false);
  const useLocalhostScheme =
    typeof navigator !== "undefined" && /Android|Windows/i.test(navigator.userAgent);
  const localhostProto =
    typeof window !== "undefined" && window.location?.protocol === "https:" ? "https" : "http";
  const coverUrl = id
    ? useLocalhostScheme
      ? `${localhostProto}://udeck.localhost/cover/track/${encodeURIComponent(id)}`
      : `udeck://cover/track/${encodeURIComponent(id)}`
    : null;
  return {
    ...(raw as unknown as Track),
    has_cover: hasCover,
    coverRef: hasCover && coverUrl ? coverUrl : null,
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
    canRestoreOrder: Boolean(r.canRestoreOrder ?? r.can_restore_order ?? false),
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
  const totalCount = Number(r.total_count ?? r.totalCount ?? r.total ?? items.length);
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

function mapArtistCandidate(raw: Record<string, unknown>) {
  return {
    id: String(raw.id ?? ""),
    name: String(raw.name ?? ""),
    country: typeof raw.country === "string" ? raw.country : null,
    begin_year: typeof raw.begin_year === "number" ? raw.begin_year : null,
    disambiguation:
      typeof raw.disambiguation === "string" && raw.disambiguation.trim().length > 0
        ? raw.disambiguation
        : null,
    ...(typeof raw.score === "number" ? { score: raw.score } : {}),
  };
}

function mapAlbumCandidate(raw: Record<string, unknown>) {
  const rgId = String(raw.release_group_id ?? raw.id ?? "");
  const firstReleaseDate = String(raw.first_release_date ?? "");
  const yearMatch = /^(\d{4})/.exec(firstReleaseDate);
  const parsedYear =
    typeof raw.year === "number"
      ? raw.year
      : yearMatch
        ? Number.parseInt(yearMatch[1], 10)
        : null;
  return {
    id: rgId,
    release_group_id: rgId,
    title: String(raw.title ?? ""),
    artist: String(raw.artist ?? ""),
    year: parsedYear !== null && Number.isFinite(parsedYear) ? parsedYear : null,
    first_release_date: firstReleaseDate || null,
    primary_type: String(raw.primary_type ?? "Album"),
    secondary_types: Array.isArray(raw.secondary_types)
      ? raw.secondary_types.map(String)
      : [],
    score: Number(raw.score ?? 0),
    cover_url: typeof raw.cover_url === "string" ? raw.cover_url : null,
  };
}

function mapPlanSource(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const durationSec = typeof r.duration_sec === "number" ? r.duration_sec : null;
  const durationMs =
    typeof r.duration_ms === "number" ? r.duration_ms : durationSec !== null ? durationSec * 1000 : null;
  return {
    source_id: String(r.source_id ?? r.candidate_id ?? ""),
    title: String(r.title ?? ""),
    artist: String(r.artist ?? ""),
    score: Number(r.score ?? 0),
    duration_ms: durationMs,
  };
}

function mapAlbumPlanResponse(raw: Record<string, unknown>): AlbumPlanResponse {
  const rawTracks = Array.isArray(raw.tracks) ? (raw.tracks as Array<Record<string, unknown>>) : [];
  const tracks = rawTracks.map((t) => {
    const selectedSource = mapPlanSource(t.selected_source ?? t.chosen);
    const alternatives = (Array.isArray(t.alternatives) ? t.alternatives : [])
      .map(mapPlanSource)
      .filter((x): x is Record<string, unknown> => x !== null);
    return {
      ...t,
      found: selectedSource !== null,
      selected_source: selectedSource,
      alternatives,
    };
  });
  const rawEditions = Array.isArray(raw.editions) ? (raw.editions as Array<Record<string, unknown>>) : undefined;
  const editions = rawEditions?.map((e) => {
    const dateStr = typeof e.date === "string" ? e.date : null;
    const yearMatch = dateStr ? dateStr.match(/^(\d{4})/) : null;
    const titleStr = String(e.title ?? e.edition_label ?? "Edição");
    const isStandard = typeof e.is_standard === "boolean" ? e.is_standard : undefined;
    const trackCount = typeof e.track_count === "number" ? e.track_count : undefined;
    return {
      ...e,
      release_id: String(e.release_id ?? ""),
      title: titleStr,
      edition_label: String(
        e.edition_label ??
          (e.disambiguation ? `${titleStr} (${String(e.disambiguation)})` : titleStr),
      ),
      date: dateStr,
      year: typeof e.year === "number" ? e.year : yearMatch ? Number(yearMatch[1]) : null,
      country: typeof e.country === "string" ? e.country : null,
      disambiguation: typeof e.disambiguation === "string" ? e.disambiguation : null,
      ...(isStandard !== undefined ? { is_standard: isStandard } : {}),
      ...(trackCount !== undefined ? { track_count: trackCount } : {}),
    };
  });
  return {
    ...raw,
    tracks,
    ...(editions ? { editions } : {}),
    ...(typeof raw.fallback_edition_used === "boolean"
      ? { fallback_edition_used: raw.fallback_edition_used }
      : {}),
    ...(raw.timings_ms && typeof raw.timings_ms === "object"
      ? { timings_ms: raw.timings_ms }
      : {}),
  } as unknown as AlbumPlanResponse;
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

const LOCAL_CHATS_STORAGE_KEY = "udeck.tauri.chats.v1";

interface LocalChatStore {
  sessions: Record<string, ChatDetail>;
}

function loadLocalChatStore(): LocalChatStore {
  try {
    const raw = window.localStorage.getItem(LOCAL_CHATS_STORAGE_KEY);
    if (!raw) return { sessions: {} };
    const parsed = JSON.parse(raw) as Partial<LocalChatStore>;
    if (parsed && typeof parsed.sessions === "object" && parsed.sessions !== null) {
      return { sessions: parsed.sessions };
    }
  } catch {
    // Ignore storage parse/access errors in restricted environments.
  }
  return { sessions: {} };
}

function saveLocalChatStore(store: LocalChatStore): void {
  try {
    window.localStorage.setItem(LOCAL_CHATS_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore quota/storage errors.
  }
}

export function createTauriEngine(): PrototypePlaybackEngine {
  const knownJobs = new Map<string, DownloadJob>();

  const trackJob = (job: DownloadJob | null | undefined): DownloadJob => {
    if (job && job.job_id) {
      knownJobs.set(job.job_id, job);
    }
    return job as DownloadJob;
  };

  return {
    getCapabilities(): Promise<RuntimeCapabilities> {
      return getRuntimeCapabilities();
    },

    getMusicFolder(): Promise<string | null> {
      return tauriInvoke<string>("get_music_folder");
    },

    getMusicFolderStatus(): Promise<MusicFolderStatus> {
      return tauriInvoke<MusicFolderStatus>("get_music_folder_status");
    },

    confirmMusicFolder(path?: string | null): Promise<MusicFolderStatus> {
      return tauriInvoke<MusicFolderStatus>("confirm_music_folder", { path: path ?? null });
    },

    pickMusicFolder(path?: string): Promise<string | null> {
      if (!isTauriRuntime()) {
        return Promise.reject(
          new Error(
            "Seleção de pasta indisponível no navegador (vite dev). Execute pnpm --filter @udeck/desktop tauri:dev para abrir o app desktop.",
          ),
        );
      }
      return tauriInvoke<string | null>("pick_music_folder", { path: path ?? null });
    },

    async search(query, limit = 5) {
      const items = await tauriInvoke<Array<Record<string, unknown>>>("search_tracks", {
        query,
        limit,
      });
      return items.map((c) => {
        const cid = String(c.candidateId ?? c.candidate_id ?? "");
        const channel = String(c.artist ?? "");
        const isTopic = Boolean(
          c.isTopic ?? c.is_topic ?? (channel.toLowerCase().endsWith("- topic") || channel.toLowerCase().endsWith("- tema")),
        );
        return {
          id: cid,
          candidate_id: cid,
          title: String(c.title ?? ""),
          channel,
          duration_sec: (c.durationSec ?? c.duration_sec ?? null) as number | null,
          coverRef: cid ? `https://i.ytimg.com/vi/${encodeURIComponent(cid)}/mqdefault.jpg` : null,
          url: "",
          similar_in_library: false,
          similar_track_title: null,
          is_topic: isTopic,
        };
      }) as SearchResult[];
    },

    async startDownload(input) {
      const candidateId =
        (input as { candidate_id?: string }).candidate_id || input.source_url || input.query;
      const replaceTrackId = input.replaceTrackId ?? input.replace_track_id ?? null;
      const job = await tauriInvoke<DownloadJob>("download_start", {
        query: input.query,
        candidateId,
        format: input.format ?? "m4a",
        chatId: input.chatId ?? null,
        replaceTrackId,
      });
      return trackJob(job);
    },

    async cancelDownload(jobId) {
      return trackJob(await tauriInvoke<DownloadJob>("download_cancel", { jobId }));
    },

    async retryDownload(jobId) {
      return trackJob(await tauriInvoke<DownloadJob>("download_retry", { jobId }));
    },

    async retryJob(jobId) {
      return trackJob(await tauriInvoke<DownloadJob>("download_retry", { jobId }));
    },

    async retryFailed(batchId: string) {
      const retryTrackedJobs = async (targetBatchId?: string) => {
        const targets = Array.from(knownJobs.values()).filter((job) => {
          const jobBatch = (job as { batch_id?: string | null; album_batch_id?: string | null }).batch_id
            ?? (job as { album_batch_id?: string | null }).album_batch_id;
          const inScope = !targetBatchId || jobBatch === targetBatchId;
          const status = String(job.status ?? "").toLowerCase();
          return (
            inScope &&
            (status === "error" ||
              status === "failed" ||
              status === "cancelled" ||
              status === "interrupted")
          );
        });
        const updated: DownloadJob[] = [];
        for (const job of targets) {
          try {
            const res = await tauriInvoke<DownloadJob>("download_retry", { jobId: job.job_id });
            if (res && res.job_id) {
              updated.push(trackJob(res));
            }
          } catch {
            // Continue retrying remaining jobs.
          }
        }
        return updated;
      };

      if (batchId) {
        try {
          const results = await tauriInvoke<DownloadJob[]>("batch_retry_failed", { batchId });
          if (Array.isArray(results)) return results.map(trackJob);
        } catch {
          // Fall back to retrying known failed/cancelled jobs individually.
        }
        return retryTrackedJobs(batchId);
      }

      try {
        const results = await tauriInvoke<DownloadJob[]>("downloads_retry_all_failed");
        if (Array.isArray(results)) return results.map(trackJob);
      } catch {
        // Fall back to retrying known failed/cancelled jobs individually.
      }
      return retryTrackedJobs();
    },

    async retryAllFailedDownloads() {
      return this.retryFailed("");
    },

    async skipJob(jobId) {
      return trackJob(await tauriInvoke<DownloadJob>("download_skip", { jobId }));
    },

    async resolveReview(jobId, action: ReviewAction) {
      return trackJob(await tauriInvoke<DownloadJob>("download_retry", { jobId, action }));
    },

    subscribeDownloads(onEvent) {
      return tauriListen<Record<string, unknown>>("downloads:event", (raw) => {
        const job = normalizeDownloadEvent(raw);
        if (!job) return;
        trackJob(job);
        onEvent(job);
      });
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
          genres: filters?.genres,
          labels: filters?.labels,
          formats: filters?.formats,
          status: filters?.status,
          addedFrom: filters?.addedFrom,
          addedTo: filters?.addedTo,
          durationMin: filters?.durationMin,
          durationMax: filters?.durationMax,
          yearMin: filters?.yearMin,
          yearMax: filters?.yearMax,
          sort: filters?.sort,
          order: filters?.order,
          limit: options?.limit,
          cursor: options?.cursor,
        },
      });
      return mapLibraryQueryResult(raw);
    },

    async queryLibraryTrackIds(filters?: Partial<LibraryFilters>) {
      return tauriInvoke<string[]>("library_track_ids", {
        params: {
          q: filters?.q,
          artists: filters?.artists,
          albums: filters?.albums,
          genres: filters?.genres,
          labels: filters?.labels,
          formats: filters?.formats,
          status: filters?.status,
          addedFrom: filters?.addedFrom,
          addedTo: filters?.addedTo,
          durationMin: filters?.durationMin,
          durationMax: filters?.durationMax,
          yearMin: filters?.yearMin,
          yearMax: filters?.yearMax,
          sort: filters?.sort,
          order: filters?.order,
        },
      });
    },

    async getIncompleteTagsCount() {
      return tauriInvoke<number>("library_incomplete_tags_count");
    },

    async getTracksByIds(ids: string[]) {
      if (ids.length === 0) return [];
      const rows = await tauriInvoke<Array<Record<string, unknown>>>("library_tracks_by_ids", { ids });
      return rows.map(mapTrackWithCover);
    },

    async refreshLibrary() {
      await tauriInvoke("library_scan");
      return this.listLibrary();
    },

    async listDownloads() {
      const rows = await tauriInvoke<Array<Record<string, unknown>>>("downloads_list");
      const out: DownloadJob[] = [];
      for (const raw of Array.isArray(rows) ? rows : []) {
        const job = normalizeDownloadEvent(raw);
        if (job) out.push(trackJob(job));
      }
      return out;
    },

    async deleteDownloadJob(jobId: string) {
      await tauriInvoke<boolean>("download_delete_job", { jobId });
      knownJobs.delete(jobId);
    },

    async clearDownloadLogs() {
      await tauriInvoke<number>("downloads_clear_logs");
      for (const [id, job] of knownJobs.entries()) {
        const status = String(job.status ?? "").toLowerCase();
        if (
          status === "done" ||
          status === "completed" ||
          status === "failed" ||
          status === "error" ||
          status === "cancelled" ||
          status === "canceled" ||
          status === "skipped" ||
          status === "interrupted" ||
          status === "needs_review"
        ) {
          knownJobs.delete(id);
        }
      }
    },

    async removeTrackFromIndex(trackId: string) {
      const plan = await tauriInvoke<PlanCard>("trash_plan", { trackIds: [trackId] });
      await tauriInvoke("trash_execute", { planId: plan.plan_id });
    },

    async planTrashTracks(trackIds: string[]) {
      return tauriInvoke<PlanCard>("trash_plan", { trackIds });
    },

    async executeTrashTracks(planId: string) {
      const raw = await tauriInvoke<Record<string, unknown>>("trash_execute", { planId });
      return mapActivityEntry(raw);
    },

    async listDuplicates(): Promise<DuplicateGroup[]> {
      const raw = await tauriInvoke<Array<Record<string, unknown>>>("duplicates_list");
      return (Array.isArray(raw) ? raw : []).map((g) => {
        const copies = Array.isArray(g.copies)
          ? (g.copies as Array<Record<string, unknown>>).map((c, idx) => ({
              ...mapTrackWithCover(c),
              index: Number(c.index ?? idx),
              track_id: String(c.track_id ?? c.id ?? ""),
            }))
          : [];
        const rawVerdict = (g.verdict ?? {}) as Record<string, unknown>;
        const ruleWinnerIndex = Number(g.rule_winner_index ?? 0);
        const suggestedTrashIndices = Array.isArray(g.suggested_trash_indices)
          ? g.suggested_trash_indices.map((n) => Number(n))
          : copies.map((c) => c.index).filter((idx) => idx !== ruleWinnerIndex);
        return {
          ...g,
          confidence_tier: g.confidence_tier === "high" ? "high" : "possible",
          rule_winner_index: ruleWinnerIndex,
          suggested_trash_indices: suggestedTrashIndices,
          signals: Array.isArray(g.signals) ? g.signals.map(String) : [],
          copies,
          verdict: {
            keep_index: Number(rawVerdict.keep_index ?? ruleWinnerIndex),
            confidence: Number(rawVerdict.confidence ?? 0),
            reason: String(rawVerdict.reason ?? ""),
          },
        };
      }) as unknown as DuplicateGroup[];
    },

    async planDuplicatesApply(groupId: string, actions: DuplicateAction[]): Promise<PlanCard> {
      const trashIds = actions
        .filter((a) => a.type === "move_to_trash")
        .map((a) => {
          const withId = a as { trackId?: string; track_id?: string };
          return withId.trackId ?? withId.track_id ?? null;
        })
        .filter((id): id is string => Boolean(id));
      if (trashIds.length === 0) {
        throw new Error("Nenhuma faixa válida selecionada para mover para .trash.");
      }
      return tauriInvoke<PlanCard>("duplicates_plan", {
        groupId,
        trashTrackIds: trashIds,
      });
    },

    async applyDuplicatesPlan(planId: string): Promise<ActivityLogEntry> {
      const raw = await tauriInvoke<Record<string, unknown>>("duplicates_apply", { planId });
      return mapActivityEntry(raw);
    },

    async listActivity() {
      const rows = await tauriInvoke<Array<Record<string, unknown>>>("activity_list");
      return (Array.isArray(rows) ? rows : []).map(mapActivityEntry);
    },

    async undoActivity(activityId?: string) {
      const raw = await tauriInvoke<Record<string, unknown>>("activity_undo", {
        activityId: activityId ?? null,
      });
      return mapActivityEntry(raw);
    },

    async clearActivity() {
      const cleared = await tauriInvoke<number>("activity_clear");
      return { cleared };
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

    async searchAlbums(
      album: string,
      artist?: string,
      refresh?: boolean,
      _includeOtherTypes?: boolean,
      limit?: number,
    ): Promise<AlbumSearchResponse> {
      let items: Array<Record<string, unknown>> | null = null;
      let suggestedQuery: string | null = null;
      let partial = false;
      let timedOut = false;
      try {
        const detailed = await tauriInvoke<{
          candidates?: Array<Record<string, unknown>>;
          suggested_query?: string | null;
          partial?: boolean;
          timed_out?: boolean;
        }>("albums_search_detailed", {
          album,
          artist: artist ?? null,
          limit: limit ?? 8,
          ...(refresh ? { refresh: true } : {}),
        });
        if (detailed && !Array.isArray(detailed) && Array.isArray(detailed.candidates)) {
          items = detailed.candidates;
          suggestedQuery = detailed.suggested_query ?? null;
          partial = Boolean(detailed.partial);
          timedOut = Boolean(detailed.timed_out);
        }
      } catch {
        // Fallback to legacy albums_search command
      }
      if (items === null) {
        items = await tauriInvoke<Array<Record<string, unknown>>>("albums_search", {
          album,
          artist: artist ?? null,
          limit: limit ?? 8,
          ...(refresh ? { refresh: true } : {}),
        });
      }
      const candidates = items.map(mapAlbumCandidate);
      const artists = Array.from(
        new Set(candidates.map((c) => c.artist.trim()).filter(Boolean)),
      );
      return {
        query: { album, artist: artist ?? null },
        candidates,
        other_candidates: [],
        artists,
        can_auto_pick: true,
        cached: false,
        suggested_query: suggestedQuery,
        partial,
        timed_out: timedOut,
      } as unknown as AlbumSearchResponse;
    },

    async getAlbumTracks(releaseGroupId: string, releaseId?: string): Promise<AlbumTracksResponse> {
      let rawOutcome: Record<string, unknown> | null = null;
      let rawItems: Array<Record<string, unknown>> | null = null;
      try {
        const detailed = await tauriInvoke<Record<string, unknown>>("album_tracks_detailed", {
          releaseGroupId,
          releaseId: releaseId ?? null,
        });
        if (detailed && !Array.isArray(detailed) && Array.isArray(detailed.tracks)) {
          rawOutcome = detailed;
          rawItems = detailed.tracks as Array<Record<string, unknown>>;
        }
      } catch {
        // Fallback to legacy album_tracks command
      }
      if (rawItems === null) {
        rawItems = await tauriInvoke<Array<Record<string, unknown>>>("album_tracks", {
          releaseGroupId,
        });
      }
      const tracks = rawItems.map((t, idx) => {
        const pos = Number(t.position ?? idx + 1);
        const durationSec = typeof t.duration_sec === "number" ? t.duration_sec : null;
        const durationMs =
          typeof t.duration_ms === "number"
            ? t.duration_ms
            : durationSec !== null
              ? durationSec * 1000
              : null;
        return {
          position: pos,
          track_number: Number(t.track_number ?? pos),
          disc: Number(t.disc ?? 1),
          title: String(t.title ?? ""),
          artist: String(t.artist ?? ""),
          duration_ms: durationMs,
          duration_sec: durationSec,
          recording_id: (t.recording_id ?? null) as string | null,
          release_group_id: releaseGroupId,
          is_bonus: Boolean(t.is_bonus ?? false),
          is_extra: Boolean(t.is_extra ?? false),
        };
      });
      const editions = Array.isArray(rawOutcome?.editions)
        ? (rawOutcome.editions as Array<Record<string, unknown>>).map((ed) => ({
            release_id: String(ed.release_id ?? ""),
            title: String(ed.title ?? ""),
            date: ed.date ? String(ed.date) : null,
            country: ed.country ? String(ed.country) : null,
            status: ed.status ? String(ed.status) : null,
            disambiguation: ed.disambiguation ? String(ed.disambiguation) : null,
            track_count: Number(ed.track_count ?? 0),
            is_standard: Boolean(ed.is_standard ?? true),
            score: Number(ed.score ?? 0),
          }))
        : [];
      const totalDurationMs = tracks.reduce((sum, t) => sum + (t.duration_ms ?? 0), 0);
      return {
        release_group_id: releaseGroupId,
        release_id: String(rawOutcome?.release_id ?? editions[0]?.release_id ?? ""),
        title: String(rawOutcome?.title ?? ""),
        artist: String(rawOutcome?.artist ?? tracks[0]?.artist ?? ""),
        year: typeof rawOutcome?.year === "number" ? rawOutcome.year : null,
        primary_type: String(rawOutcome?.primary_type ?? "Album"),
        secondary_types: Array.isArray(rawOutcome?.secondary_types)
          ? (rawOutcome.secondary_types as unknown[]).map(String)
          : [],
        editions,
        tracks,
        total_duration_ms: totalDurationMs,
        cover_url: typeof rawOutcome?.cover_url === "string" ? rawOutcome.cover_url : undefined,
        cached: false,
      } as unknown as AlbumTracksResponse;
    },

    async searchArtists(q: string): Promise<ArtistSearchResponse> {
      const raw = await tauriInvoke<unknown>("artists_search", {
        query: q,
        limit: 5,
      });
      if (raw && !Array.isArray(raw) && typeof raw === "object") {
        const obj = raw as Record<string, unknown>;
        const list = Array.isArray(obj.artists)
          ? (obj.artists as Array<Record<string, unknown>>)
          : Array.isArray(obj.candidates)
            ? (obj.candidates as Array<Record<string, unknown>>)
            : [];
        return {
          query: typeof obj.query === "string" ? obj.query : q,
          artists: list.map(mapArtistCandidate),
          fuzzy_fallback: Boolean(obj.fuzzy_fallback ?? false),
          cached: Boolean(obj.cached ?? false),
        };
      }
      const items = Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
      return {
        query: q,
        artists: items.map(mapArtistCandidate),
        fuzzy_fallback: false,
        cached: false,
      };
    },

    async planAlbum(input: AlbumPlanRequest): Promise<AlbumPlanResponse> {
      const raw = await tauriInvoke<Record<string, unknown>>("plan_album", { input });
      return mapAlbumPlanResponse(raw);
    },

    async retryAlbumPlanTracks(planId: string, positions?: number[]): Promise<AlbumPlanResponse> {
      const raw = await tauriInvoke<Record<string, unknown>>("retry_album_plan_tracks", {
        planId,
        positions: positions ?? null,
      });
      return mapAlbumPlanResponse(raw);
    },

    async confirmAlbum(input): Promise<AlbumConfirmResponse> {
      return tauriInvoke<AlbumConfirmResponse>("confirm_album", { input });
    },

    async cancelBatch(batchId: string) {
      const targets = Array.from(knownJobs.values()).filter((job) => {
        const jobBatch = (job as { batch_id?: string | null }).batch_id;
        const inBatch = !batchId || jobBatch === batchId;
        const status = String(job.status ?? "").toLowerCase();
        return (
          inBatch &&
          (status === "queued" ||
            status === "downloading" ||
            status === "converting" ||
            status === "waiting_review" ||
            status === "paused")
        );
      });
      const updated: DownloadJob[] = [];
      for (const job of targets) {
        try {
          const res = await tauriInvoke<DownloadJob>("download_cancel", { jobId: job.job_id });
          updated.push(trackJob(res));
        } catch {
          // Continue cancelling remaining jobs in the batch.
        }
      }
      return updated;
    },

    async retryBatch(batchId: string) {
      return this.retryFailed(batchId);
    },

    async setIntentMode(mode: IntentEngineMode) {
      const enabled = mode !== "quick";
      const raw = await tauriInvoke<Record<string, unknown>>("llm_set_enabled", { enabled });
      return mapModelStatus(raw);
    },

    async setLlmIntentEnabled(enabled: boolean) {
      const raw = await tauriInvoke<Record<string, unknown>>("llm_set_enabled", { enabled });
      return mapModelStatus(raw);
    },

    async getChatState(): Promise<ChatStateResponse> {
      const raw = await tauriInvoke<{
        active?: Record<string, unknown> | null;
        archived?: Array<Record<string, unknown>>;
      }>("chat_get_state");
      const mapThread = (t: Record<string, unknown> | null | undefined): ChatThread | null => {
        if (!t) return null;
        let messages = [];
        try {
          messages = JSON.parse(String(t.messages_json ?? "[]"));
        } catch {
          messages = [];
        }
        return {
          id: String(t.id ?? ""),
          title: String(t.title ?? "Nova conversa"),
          messages,
          archived: Boolean(t.archived ?? false),
          createdAt: new Date(Number(t.created_at ?? 0) * 1000).toISOString(),
          updatedAt: new Date(Number(t.updated_at ?? 0) * 1000).toISOString(),
        } as unknown as ChatThread;
      };
      return {
        active: mapThread(raw?.active),
        archived: (raw?.archived ?? []).map((t) => mapThread(t)).filter(Boolean) as ChatThread[],
      };
    },

    async saveActiveThread(input): Promise<ChatThread> {
      const saved = await tauriInvoke<Record<string, unknown>>("chat_save_active_thread", {
        id: input.id,
        title: input.title,
        messagesJson: JSON.stringify(input.messages ?? []),
      });
      return {
        id: String(saved.id ?? input.id),
        title: String(saved.title ?? input.title),
        messages: input.messages,
        archived: false,
        createdAt: new Date(Number(saved.created_at ?? 0) * 1000).toISOString(),
        updatedAt: new Date(Number(saved.updated_at ?? 0) * 1000).toISOString(),
      } as unknown as ChatThread;
    },

    async archiveActiveThread() {
      const res = await tauriInvoke<Record<string, unknown> | null>("chat_archive_active_thread");
      if (!res) return null;
      return {
        id: String(res.id ?? ""),
        title: String(res.title ?? "Nova conversa"),
        messages: [],
        archived: true,
        createdAt: new Date(Number(res.created_at ?? 0) * 1000).toISOString(),
        updatedAt: new Date(Number(res.updated_at ?? 0) * 1000).toISOString(),
      } as unknown as ChatThread;
    },

    async clearActiveThread() {
      await tauriInvoke<void>("chat_clear_active_thread");
    },

    async getModelStatus() {
      const raw = await tauriInvoke<Record<string, unknown>>("llm_status");
      return mapModelStatus(raw);
    },

    async startModelDownload() {
      const raw = await tauriInvoke<Record<string, unknown>>("llm_download_start");
      return mapModelStatus(raw);
    },

    async cancelModelDownload() {
      const raw = await tauriInvoke<Record<string, unknown>>("llm_download_cancel");
      return mapModelStatus(raw);
    },

    async deleteModel() {
      const raw = await tauriInvoke<Record<string, unknown>>("llm_delete_model");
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

    getYtdlpVersion() {
      return tauriInvoke<string>("system_ytdlp_version");
    },

    getYtdlpCookiesStatus() {
      return tauriInvoke<YtdlpCookiesStatus>("system_ytdlp_cookies_status");
    },

    saveYtdlpCookies(content: string) {
      return tauriInvoke<YtdlpCookiesStatus>("system_ytdlp_cookies_save", { content });
    },

    clearYtdlpCookies() {
      return tauriInvoke<YtdlpCookiesStatus>("system_ytdlp_cookies_clear");
    },

    pickYtdlpCookiesFile() {
      return tauriInvoke<YtdlpCookiesStatus>("system_ytdlp_cookies_pick_file");
    },

    connectYoutubeCookies(browser?: string) {
      return tauriInvoke<YtdlpCookiesStatus>("system_ytdlp_cookies_connect", {
        browser: browser ?? null,
      });
    },

    testYtdlpCookies() {
      return tauriInvoke<YtdlpCookiesStatus>("system_ytdlp_cookies_test");
    },

    async listChats(): Promise<ChatListResponse> {
      try {
        const remote = await tauriInvoke<LocalChatStore | null>("chat_state_get");
        if (remote && typeof remote.sessions === "object" && remote.sessions !== null) {
          saveLocalChatStore(remote);
        }
      } catch {
        // Fallback silently to localStorage while backend command is not registered.
      }
      const store = loadLocalChatStore();
      const items: ChatSession[] = Object.values(store.sessions)
        .map((detail) => detail.session)
        .filter((s): s is ChatSession => Boolean(s && s.id))
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      return { items, nextCursor: null, total: items.length };
    },

    async createChat(input?: { title?: string; firstMessage?: string }): Promise<ChatSession> {
      const now = new Date().toISOString();
      const session: ChatSession = {
        id: crypto.randomUUID(),
        title: input?.title ?? input?.firstMessage ?? "Nova conversa",
        createdAt: now,
        updatedAt: now,
        messageCount: 0,
      };
      const store = loadLocalChatStore();
      store.sessions[session.id] = {
        session,
        messages: [],
      };
      saveLocalChatStore(store);
      void tauriInvoke("chat_state_save", { state: store }).catch(() => undefined);
      return session;
    },

    async getChat(id: string): Promise<ChatDetail | null> {
      const store = loadLocalChatStore();
      return store.sessions[id] ?? null;
    },

    async renameChat(id: string, title: string): Promise<ChatSession> {
      const store = loadLocalChatStore();
      const now = new Date().toISOString();
      const existing = store.sessions[id];
      const nextSession: ChatSession = existing
        ? { ...existing.session, title, updatedAt: now }
        : {
            id,
            title,
            createdAt: now,
            updatedAt: now,
            messageCount: 0,
          };
      store.sessions[id] = {
        ...(existing ?? { messages: [] }),
        session: nextSession,
      };
      saveLocalChatStore(store);
      void tauriInvoke("chat_state_save", { state: store }).catch(() => undefined);
      return nextSession;
    },

    async deleteChat(id: string): Promise<void> {
      const store = loadLocalChatStore();
      if (id in store.sessions) {
        delete store.sessions[id];
        saveLocalChatStore(store);
        void tauriInvoke("chat_state_save", { state: store }).catch(() => undefined);
      }
    },

    async listChatEvents(chatId: string): Promise<ChatEventsResponse> {
      const items = await tauriInvoke<ChatEventsResponse["items"]>("chat_list_events", {
        chatId,
        limit: 50,
      });
      return {
        items: items ?? [],
        nextCursor: null,
        context: { artist: null, album: null, year: null, preferLive: false },
      };
    },

    async setChatContext(chatId: string, ctx: ChatContext): Promise<ChatContext> {
      const store = loadLocalChatStore();
      const existing = store.sessions[chatId];
      if (existing) {
        store.sessions[chatId] = {
          ...existing,
          session: {
            ...existing.session,
            updatedAt: new Date().toISOString(),
          },
        };
        saveLocalChatStore(store);
        void tauriInvoke("chat_state_save", { state: store }).catch(() => undefined);
      }
      return ctx;
    },

    async updateTrackTags(id: string, patch: TrackTagsPatch) {
      const updated = await tauriInvoke<Record<string, unknown>>("track_update_tags", {
        trackId: id,
        patch,
      });
      return mapTrackWithCover(updated);
    },

    async suggestMusicBrainzMetadata(
      id: string,
      overrides?: { title?: string; artist?: string; album?: string; forceRefresh?: boolean },
    ): Promise<MusicBrainzMetadataSuggestion> {
      return tauriInvoke<MusicBrainzMetadataSuggestion>("suggest_musicbrainz_metadata", {
        trackId: id,
        title: overrides?.title ?? null,
        artist: overrides?.artist ?? null,
        album: overrides?.album ?? null,
        forceRefresh: overrides?.forceRefresh ?? false,
      });
    },

    async bulkUpdateTags(plan: BulkEditPlan) {
      const patchPayload =
        plan.addLabels && plan.addLabels.length > 0
          ? { ...plan.patch, addLabels: plan.addLabels }
          : plan.patch;
      const res = await tauriInvoke<{
        updated: Record<string, unknown>[];
        failed_files?: Array<{
          track_id?: string;
          trackId?: string;
          title?: string;
          path?: string;
          error: string;
        }>;
        activity_id?: string;
        activityId?: string;
      }>("track_bulk_update_tags", {
        trackIds: plan.trackIds,
        patch: patchPayload,
      });
      const updated = (res.updated ?? []).map(mapTrackWithCover);
      const failedFiles = (res.failed_files ?? []).map((f) => ({
        trackId: f.trackId ?? f.track_id ?? "",
        ...(f.title ? { title: f.title } : {}),
        ...(f.path ? { path: f.path } : {}),
        error: f.error,
      }));
      if (updated.length === 0 && plan.trackIds.length > 0 && failedFiles.length > 0) {
        throw new Error(failedFiles[0].error);
      }
      return {
        updated,
        activityId: res.activityId ?? res.activity_id ?? `bulk-${Date.now()}`,
        ...(failedFiles.length > 0 ? { failed_files: failedFiles } : {}),
      };
    },

    listLabels() {
      return tauriInvoke<string[]>("library_labels");
    },

    suggestMetadata(field: MetadataSuggestField, query: string) {
      return tauriInvoke<string[]>("library_suggest_metadata", { field, query });
    },

    async getArtistLatest(
      artistId: string,
      count?: number,
      kind?: "release" | "tracks" | "albums",
    ): Promise<ArtistLatestResponse> {
      const raw = await tauriInvoke<unknown>("artist_latest", {
        artistId,
        count: count ?? 10,
      });
      if (raw && !Array.isArray(raw) && typeof raw === "object") {
        const obj = raw as Record<string, unknown>;
        if (obj.artist && typeof obj.artist === "object" && Array.isArray(obj.tracks)) {
          return {
            artist: mapArtistCandidate(obj.artist as Record<string, unknown>),
            kind:
              obj.kind === "release" || obj.kind === "tracks" || obj.kind === "albums"
                ? obj.kind
                : (kind ?? "albums"),
            count: Number(obj.count ?? count ?? 10),
            title: String(obj.title ?? ""),
            releases_considered: Array.isArray(obj.releases_considered)
              ? (obj.releases_considered as ArtistLatestResponse["releases_considered"])
              : [],
            tracks: obj.tracks as ArtistLatestResponse["tracks"],
            ...(Array.isArray(obj.albums)
              ? { albums: (obj.albums as Array<Record<string, unknown>>).map(mapAlbumCandidate) }
              : {}),
            total_duration_ms: Number(obj.total_duration_ms ?? 0),
            catalog_note: String(obj.catalog_note ?? ""),
            youtube_fallback_query: String(obj.youtube_fallback_query ?? ""),
            cached: Boolean(obj.cached ?? false),
          };
        }
      }
      const items = Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
      const albums = items.map(mapAlbumCandidate);
      const firstAlbum = albums[0];
      const artistName = firstAlbum?.artist ?? "";
      return {
        artist: {
          id: artistId,
          name: artistName,
          country: null,
          begin_year: null,
          disambiguation: null,
        },
        kind: kind === "release" ? "release" : "albums",
        count: albums.length,
        title: firstAlbum?.title ?? "",
        releases_considered: albums.map((album) => {
          const releaseDate = album.first_release_date ?? null;
          const datePrecision = releaseDate
            ? releaseDate.length >= 10
              ? "day"
              : releaseDate.length >= 7
                ? "month"
                : "year"
            : "unknown";
          return {
            release_group_id: album.release_group_id,
            release_id: "",
            title: album.title,
            release_date: releaseDate,
            date_precision: datePrecision,
            year_only: datePrecision === "year",
          };
        }),
        tracks: [],
        albums,
        total_duration_ms: 0,
        catalog_note: "",
        youtube_fallback_query: artistName ? `${artistName} latest album` : "",
        cached: false,
      };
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

    async enqueue(trackIds: string[], mode: EnqueueMode) {
      await tauriInvoke<Record<string, unknown>>("player_enqueue", { trackIds, mode });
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

    async restoreQueueOrder() {
      return mapPlayerState(
        await tauriInvoke<Record<string, unknown>>("player_restore_queue_order"),
      );
    },

    async moveQueueItem(from: number, to: number) {
      return mapQueueItems(await tauriInvoke<unknown[]>("player_move_queue_item", { from, to }));
    },

    async removeQueueItem(position: number) {
      return mapQueueItems(await tauriInvoke<unknown[]>("player_remove_queue_item", { position }));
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
      throw new Error("MPD externo não está disponível neste build.");
    },

    async testMpdConnection() {
      return {
        ok: false,
        message: "MPD externo não está disponível neste build.",
      };
    },

    getBatteryOptimizationStatus() {
      return tauriInvoke<boolean>("android_battery_optimization_status");
    },

    openBatterySettings() {
      return tauriInvoke<boolean>("android_open_battery_settings");
    },

    getAppUpdateSettings() {
      return tauriInvoke<AppUpdateSettings>("updater_get_settings");
    },

    setAppUpdateIncludePrereleases(includePrereleases: boolean) {
      return tauriInvoke<AppUpdateSettings>("updater_set_include_prereleases", {
        includePrereleases,
      });
    },

    checkAppUpdates(options) {
      return tauriInvoke<AppUpdateCheckResult>("updater_check", {
        includePrereleases: options?.includePrereleases ?? null,
        autoCheck: options?.autoCheck ?? false,
      });
    },

    installAppUpdate(update: AvailableAppUpdate) {
      return tauriInvoke<AppUpdateInstallResult>("updater_install", {
        input: {
          version: update.version,
          installMode: update.installMode,
          downloadUrl: update.downloadUrl,
          sha256: update.sha256,
          releasePageUrl: update.releasePageUrl,
        },
      });
    },

    cancelAppUpdate() {
      return tauriInvoke<void>("updater_cancel");
    },

    subscribeAppUpdateProgress(onProgress: (progress: AppUpdateProgress) => void) {
      return tauriListen<AppUpdateProgress>("updater:progress", onProgress);
    },

    previewNormalizeTitle(rawTitle: string, knownArtist?: string | null) {
      return tauriInvoke<ParsedTrackTitle>("preview_normalize_title", {
        rawTitle,
        knownArtist: knownArtist ?? null,
      });
    },
  };
}
