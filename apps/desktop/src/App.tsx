import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUp,
  ArrowUpRight,
  Bell,
  Check,
  CircleCheck,
  Clock,
  Copy,
  Disc3,
  Download,
  Headphones,
  History,
  Info,
  Library,
  MessageSquarePlus,
  Music2,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  Undo2,
  User,
  X,
  Zap,
} from "lucide-react";
import { UdeckLogo } from "./components/UdeckLogo";
import { BootLoadingScreen } from "./components/BootLoadingScreen";
import { AmbientBackdrop } from "./components/AmbientBackdrop";
import { useCoverPalette } from "./hooks/useCoverPalette";
import { applyCoverCacheBuster, bumpCoverVersion } from "./lib/media";
import { hasOpenOverlay } from "./lib/overlayState";
import { formatMusicFolderDisplay } from "./lib/formatMusicFolder";
import { useIsMobile } from "./hooks/useIsMobile";
import {
  DEFAULT_DESKTOP_CAPABILITIES,
  applyChatContextToQuery,
  deriveDownloadBatch,
  filterRelevantResults,
  generateChatTitle,
  getJobBatchId,
  getJobErrorMessage,
  isLoopbackHost,
  normalizeText,
  restorePersistedMessages,
  sanitizeMessagesForPersistence,
  stripCommandWords,
  type ActivityLogEntry,
  type AlbumCandidate,
  type AlbumEdition,
  type AlbumPlanResponse,
  type AppBatchOutcome,
  type AppChatMessage,
  type ArtistCandidate,
  type BulkEditPlan,
  type ChatContext,
  type ChatEvent,
  type ChatMessage,
  type ChatSession,
  type ChatThread,
  type ClarificationOption,
  type DownloadFormat,
  type DownloadJob,
  type DuplicateAction,
  type DuplicateGroup,
  type EnqueueMode,
  type IntentEngineMode,
  type IntentMode,
  type ModelStatus,
  type MpdConnectionTestResult,
  type MpdSettings,
  type MpdSettingsPatch,
  type PlanCard,
  type PlayerState,
  type QueueItem,
  type ReviewAction,
  type RuntimeCapabilities,
  type SearchResult,
  type Track,
  type TrackBatchPlanItem,
  type TrackBatchPlanResponse,
  type TrackTagsPatch,
  type UserChatMessage,
  type YtdlpCookiesStatus,
} from "@udeck/contracts";
import { mockEngine, type MusicFolderStatus, type PrototypeEngine, type PrototypePlaybackEngine } from "./mockEngine";
import { createTauriEngine } from "./engine/tauriEngine";
import { MusicFolderSetupScreen } from "./components/MusicFolderSetupScreen";
import {
  FolderRecoveryCancelledError,
  isFolderRecoveryCancelledError,
  MusicFolderRequiredError,
  parseMusicFolderRequiredError,
} from "./lib/musicFolderError";
import { AlbumPlanCard, type AlbumPlanState } from "./components/AlbumPlanCard";
import { ChatMessageList } from "./components/ChatMessageList";
import {
  buildIntentSummaryChips,
  loadIntentExplanationLanguage,
  saveIntentExplanationLanguage,
} from "./lib/intentSummary";
import { ChatSidebarSection } from "./components/ChatSidebarSection";
import { DownloadQueuePanel, countActiveJobs, groupDownloadEntries, isActiveJobStatus } from "./components/DownloadQueuePanel";
import { LibraryView } from "./components/LibraryView";
import { LlmSettingsSection } from "./components/LlmSettingsSection";
import { YouTubeCookiesSection } from "./components/YouTubeCookiesSection";
import { AppUpdatesSection } from "./components/AppUpdatesSection";
import type { AppUpdateSettings, AvailableAppUpdate } from "./lib/updaterNotes";
import { isJobYoutubeAuthFailed, retryAllAuthFailedJobs } from "./lib/youtubeErrors";
import { registerOnlineAutoRetry } from "./lib/downloadErrors";
import { transferFavorite } from "./hooks/useFavorites";
import { NowPlayingBar } from "./components/NowPlayingBar";
import { PlayerView } from "./components/PlayerView";
import { QueueDrawer } from "./components/QueueDrawer";
import { TagSuggestionInput } from "./components/TagSuggestionInput";
import { BatchProgressToast, Toaster } from "./components/Toaster";
import { TrackTagEditorDrawer } from "./components/TrackTagEditorDrawer";
import { TrackCoverSheet } from "./features/covers/TrackCoverSheet";
import { AppEntranceSplash } from "./components/AppEntranceSplash";
import { useAppEntrance } from "./hooks/useAppEntrance";
import { YouTubeEmbedPreview } from "./components/YouTubeEmbedPreview";
import { MobileBottomNav, type MobileNavTab } from "./components/mobile/MobileBottomNav";
import { MobileFullPlayer } from "./components/mobile/MobileFullPlayer";
import { resetDiscCoverAdjustments } from "./components/mobile/player/discCoverAdjustment";
import { MobileHeader, type MobileHeaderAction } from "./components/mobile/MobileHeader";
import { MobileQueueSheet } from "./components/mobile/MobileQueueSheet";
import { partitionDuplicateEnqueueIds } from "./lib/queueHelpers";
import { PlayerPod } from "./components/mobile/PlayerPod";
import { ScanProgressCard } from "./components/ScanProgressCard";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import { useMediaSession } from "./hooks/useMediaSession";
import { copyTextToClipboard, formatErrorLog, notify, type NotificationEntry } from "./lib/notify";
import type { TauriApiConnection } from "./lib/tauriBridge";
import { getQueueItemSongId, playbackClockStore, usePlaybackMeta } from "./lib/playbackClock";
import {
  findInvalidAlbumTracks,
  loadPersistedLibraryView,
  savePersistedLibraryView,
  type LibraryViewMode,
} from "./lib/libraryViews";
import { findNormalizableTracks } from "./lib/titleNormalizer";
import { OrganizeNormalizeView } from "./components/OrganizeNormalizeView";

type Page = "chat" | "library" | "player" | "duplicates" | "history" | "settings" | "downloads" | "notifications";
type EngineMode = "demo" | "api";
type ConnectionState = "connecting" | "connected" | "disconnected";
type ReplaceTarget = {
  trackId: string;
  title: string;
  artist: string;
  album?: string;
};
type ReviewPlan =
  | { type: "download"; result: SearchResult; messageId?: string; requestId?: string; replaceTarget?: ReplaceTarget }
  | { type: "retry"; job: DownloadJob; messageId?: string; requestId?: string }
  | { type: "duplicates"; details: PlanCard }
  | { type: "trash_tracks"; details: PlanCard; tracks: Track[] }
  | { type: "embed_covers"; details: PlanCard }
  | { type: "remove_index"; track: Track }
  | { type: "cancel_batch"; batchId: string; title: string; activeCount: number }
  | { type: "clear_chat" }
  | { type: "clear_history" }
  | { type: "bulk_edit"; bulkPlan: BulkEditPlan; tracks: Track[] };
type DownloadStreamState = "inactive" | "connecting" | "connected" | "disconnected";

type AppChatSource = NonNullable<AppChatMessage["sources"]>[number];

function appendChatSource(
  existing: AppChatMessage["sources"] | undefined,
  next: AppChatSource,
): AppChatSource[] {
  const current = existing ?? [];
  if (current.some((src) => src.provider === next.provider && src.id === next.id)) {
    return current.map((src) =>
      src.provider === next.provider && src.id === next.id ? next : src,
    );
  }
  return [...current, next];
}

interface BoundAlbumPlanState extends AlbumPlanState {
  messageId?: string;
  requestId?: string;
}

interface BoundTrackBatchPlanState {
  messageId?: string;
  requestId?: string;
  plan: TrackBatchPlanResponse;
  selectedPositions: number[];
  sharedArtist?: string;
  artistInferred?: boolean;
}

function rewriteTrackBatchQueryWithArtist(
  item: TrackBatchPlanItem,
  nextArtist: string,
  priorArtist?: string,
): string {
  const rawQuery = item.query.trim();
  const cleanPrior = (priorArtist ?? "").trim();
  let titlePart = rawQuery;
  const dashMatch = rawQuery.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dashMatch) {
    const queryArtist = dashMatch[1].trim();
    const queryTitle = dashMatch[2].trim();
    if (cleanPrior && normalizeText(queryArtist) === normalizeText(cleanPrior) && queryTitle) {
      titlePart = queryTitle;
    }
  }
  return `${nextArtist} - ${titlePart}`;
}

export interface AppProps {
  initialEngineMode?: EngineMode;
  engineOverride?: PrototypeEngine;
  apiConnection?: TauriApiConnection | null;
  implementedModes?: IntentMode[];
  initialIntentMode?: IntentEngineMode;
  relevanceThreshold?: number;
  enableMediaSession?: boolean;
  onBootReady?: () => void;
}

const MODE_LABELS: Record<IntentMode, string> = {
  track: "Música",
  album: "Álbum",
  latest: "Últimas",
};

export const defaultTauriEngine = createTauriEngine();

function createDefaultPlayerState(): PlayerState {
  return {
    status: "stop",
    trackId: null,
    elapsedSec: 0,
    durationSec: 0,
    volume: 78,
    repeat: false,
    random: false,
    consume: false,
    queueVersion: 0,
    errorCode: null,
    errorMessage: null,
  };
}

function isPlaybackEngine(candidate: unknown): candidate is PrototypePlaybackEngine {
  if (!candidate || typeof candidate !== "object") return false;
  const obj = candidate as Record<string, unknown>;
  return (
    typeof obj.getPlayerState === "function" &&
    typeof obj.play === "function" &&
    typeof obj.enqueue === "function" &&
    typeof obj.getQueue === "function" &&
    typeof obj.getMpdSettings === "function" &&
    typeof obj.saveMpdSettings === "function" &&
    typeof obj.testMpdConnection === "function"
  );
}

function findLibraryTrackForTitle(rawTitle: string, tracks: Track[], outputPath?: string): Track | undefined {
  if (outputPath) {
    const cleanOut = outputPath.replace(/\\/g, "/").trim().toLowerCase();
    const byPath = tracks.find((t) => {
      const tp = (t.path || "").replace(/\\/g, "/").trim().toLowerCase();
      return tp === cleanOut || tp.endsWith(`/${cleanOut}`) || cleanOut.endsWith(`/${tp}`);
    });
    if (byPath) return byPath;
  }
  const norm = normalizeText(rawTitle);
  if (!norm) return undefined;
  const exact = tracks.find((t) => normalizeText(t.title) === norm);
  if (exact) return exact;
  return tracks.find((t) => {
    const titleNorm = normalizeText(t.title);
    return titleNorm.length >= 3 && (norm.includes(titleNorm) || titleNorm.includes(norm));
  });
}

function makeId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function useIsWideDesktop(): boolean {
  const [wide, setWide] = useState(() => {
    if (typeof window === "undefined") return true;
    return window.innerWidth >= 1100;
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const update = () => setWide(window.innerWidth >= 1100);
    if (typeof window.matchMedia === "function") {
      const mq = window.matchMedia("(min-width: 1100px)");
      const onChange = () => setWide(mq.matches || window.innerWidth >= 1100);
      onChange();
      mq.addEventListener?.("change", onChange);
      window.addEventListener("resize", update);
      return () => {
        mq.removeEventListener?.("change", onChange);
        window.removeEventListener("resize", update);
      };
    }
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  return wide;
}

function summarizePendingAppMessage(
  msg: AppChatMessage,
  openAlbumPlan?: BoundAlbumPlanState | null,
  openTrackBatchPlan?: BoundTrackBatchPlanState | null,
): string {
  if (openAlbumPlan && openAlbumPlan.messageId === msg.id) {
    return `Plano pendente · ${openAlbumPlan.plan.title}`;
  }
  if (openTrackBatchPlan && openTrackBatchPlan.messageId === msg.id) {
    return `Plano pendente · ${openTrackBatchPlan.plan.title}`;
  }
  if (msg.planTitle) return `Plano pendente · ${msg.planTitle}`;
  if ((msg.results?.length ?? 0) > 0) {
    const count = msg.results!.length;
    return `${count} ${count === 1 ? "resultado" : "resultados"} para “${msg.normalizedQuery}”`;
  }
  if ((msg.albumCandidates?.length ?? 0) > 0) {
    return `${msg.albumCandidates!.length} álbuns para “${msg.normalizedQuery}”`;
  }
  if ((msg.artistCandidates?.length ?? 0) > 0) {
    return `${msg.artistCandidates!.length} artistas para “${msg.normalizedQuery}”`;
  }
  if (msg.loading) {
    return `Busca anterior · “${msg.normalizedQuery}”`;
  }
  return msg.summary || (msg.normalizedQuery ? `Conversa · “${msg.normalizedQuery}”` : "Conversa anterior");
}

function parseLocationState(): { page: Page; chatId: string | null } {
  if (typeof window === "undefined") return { page: "chat", chatId: null };
  const hash = window.location.hash.replace(/^#/, "");
  if (
    hash === "library" ||
    hash === "player" ||
    hash === "duplicates" ||
    hash === "history" ||
    hash === "settings"
  ) {
    return { page: hash, chatId: null };
  }
  if (/^\/player\/?$/.test(window.location.pathname)) {
    return { page: "player", chatId: null };
  }
  const match = window.location.pathname.match(/^\/chat\/([^/]+)\/?$/);
  if (match) {
    try {
      return { page: "chat", chatId: decodeURIComponent(match[1]) };
    } catch {
      return { page: "chat", chatId: match[1] };
    }
  }
  return { page: "chat", chatId: null };
}

function pushChatUrl(chatId: string | null, replace = false): void {
  if (typeof window === "undefined") return;
  const targetPath = chatId ? `/chat/${encodeURIComponent(chatId)}` : "/chat";
  if (window.location.pathname === targetPath && !window.location.hash) return;
  window.history[replace ? "replaceState" : "pushState"]({ page: "chat", chatId }, "", targetPath);
}

function pushPageUrl(nextPage: Exclude<Page, "chat">, replace = false): void {
  if (typeof window === "undefined") return;
  if (nextPage === "player") {
    if (window.location.pathname === "/player" && !window.location.hash) return;
    window.history[replace ? "replaceState" : "pushState"]({ page: "player" }, "", "/player");
    return;
  }
  if (/^\/player\/?$/.test(window.location.pathname) || window.location.hash) {
    window.history[replace ? "replaceState" : "pushState"]({ page: nextPage }, "", "/chat");
  }
}

const INTENT_MODE_LIST: readonly IntentEngineMode[] = ["quick", "hybrid", "llm"];
const INTENT_MODE_OPTIONS: Record<
  IntentEngineMode,
  {
    label: string;
    title: string;
    settingsSubtitle: string;
    notifyTitle: string;
    notifyDescription: string;
  }
> = {
  quick: {
    label: "Quick",
    title: "Quick: busca direta das 5 primeiras faixas no YouTube",
    settingsSubtitle: "Modo Quick ativo (busca direta das 5 primeiras faixas no YouTube).",
    notifyTitle: "Modo Quick ativo",
    notifyDescription: "Busca direta das 5 primeiras faixas no YouTube.",
  },
  hybrid: {
    label: "Hybrid",
    title: "Hybrid: regras primeiro; modelo local para pedidos complexos",
    settingsSubtitle: "Modo Hybrid ativo (regras + modelo local para pedidos complexos).",
    notifyTitle: "Modo Hybrid ativo",
    notifyDescription: "Regras primeiro; modelo local apenas fora das regras.",
  },
  llm: {
    label: "LLM",
    title: "LLM: interpretação prioritária pelo modelo local",
    settingsSubtitle: "Modo LLM ativo (interpretação prioritária pelo modelo local).",
    notifyTitle: "Modo LLM ativo",
    notifyDescription: "Pedidos interpretados prioritariamente pelo modelo local.",
  },
};

export function App({
  initialEngineMode = "api",
  engineOverride,
  apiConnection,
  implementedModes = ["track", "album", "latest"],
  initialIntentMode = "quick",
  relevanceThreshold = 0.55,
  enableMediaSession = false,
  onBootReady,
}: AppProps = {}) {
  const isWideDesktop = useIsWideDesktop();
  const isMobileViewport = useIsMobile();
  const clock = usePlaybackMeta();
  const [page, setPage] = useState<Page>(() => parseLocationState().page);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [recentChats, setRecentChats] = useState<ChatSession[]>([]);
  const [totalChats, setTotalChats] = useState(0);
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatEvents, setChatEvents] = useState<ChatEvent[]>([]);
  const [chatContext, setChatContext] = useState<ChatContext>({});
  const [archivedThreads, setArchivedThreads] = useState<ChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState(() => makeId("thread"));
  const [expandedCommands, setExpandedCommands] = useState<Record<string, boolean>>({});
  const [expandedArchivedId, setExpandedArchivedId] = useState<string | null>(null);
  const [busy, setBusyState] = useState(false);
  const busyCountRef = useRef(0);
  function setBusy(next: boolean) {
    busyCountRef.current = Math.max(0, busyCountRef.current + (next ? 1 : -1));
    setBusyState(busyCountRef.current > 0);
  }
  const [refreshing, setRefreshing] = useState(false);
  const [plan, setPlan] = useState<ReviewPlan | null>(null);
  const [replaceTarget, setReplaceTarget] = useState<ReplaceTarget | null>(null);
  const [downloadPlanPreviewVisible, setDownloadPlanPreviewVisible] = useState(true);
  const [albumPlan, setAlbumPlan] = useState<BoundAlbumPlanState | null>(null);
  const [trackBatchPlan, setTrackBatchPlan] = useState<BoundTrackBatchPlanState | null>(null);
  const [trackBatchArtistDraft, setTrackBatchArtistDraft] = useState("");
  const [trackBatchArtistSuggestions, setTrackBatchArtistSuggestions] = useState<string[]>([]);
  const [dupes, setDupes] = useState<DuplicateGroup[]>([]);
  const [trackCache, setTrackCache] = useState<Map<string, Track>>(() => new Map());
  const [incompleteTagsCount, setIncompleteTagsCount] = useState<number>(0);
  const [mobileIncompleteTracks, setMobileIncompleteTracks] = useState<Track[]>([]);
  const [libraryRefreshSignal, setLibraryRefreshSignal] = useState(0);
  const [libraryTrackPatches, setLibraryTrackPatches] = useState<{ version: number; tracks: Track[] }>(() => ({
    version: 0,
    tracks: [],
  }));
  useEffect(() => {
    const onCoversUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ trackIds?: string[] }>).detail;
      const trackIds = Array.isArray(detail?.trackIds) ? detail.trackIds : undefined;
      bumpCoverVersion(trackIds);
      if (trackIds && trackIds.length > 0) {
        resetDiscCoverAdjustments(trackIds);
      }
      if (!trackIds || trackIds.length === 0) {
        setLibraryRefreshSignal((n) => n + 1);
        return;
      }
      const patched: Track[] = [];
      setTrackCache((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (const id of trackIds) {
          const existing = next.get(id);
          if (!existing) continue;
          const refreshedCover = existing.coverRef
            ? applyCoverCacheBuster(existing.coverRef)
            : applyCoverCacheBuster(`https://udeck.localhost/cover/track/${encodeURIComponent(id)}`);
          const updated: Track = {
            ...existing,
            has_cover: true,
            coverRef: refreshedCover,
          };
          next.set(id, updated);
          patched.push(updated);
          changed = true;
        }
        return changed ? next : prev;
      });
      if (patched.length > 0) {
        setLibraryTrackPatches((prev) => ({ version: prev.version + 1, tracks: patched }));
      }
    };
    window.addEventListener("udeck:covers-updated", onCoversUpdated);
    return () => window.removeEventListener("udeck:covers-updated", onCoversUpdated);
  }, []);
  const [libraryViewMode, setLibraryViewMode] = useState<LibraryViewMode>(() => loadPersistedLibraryView());
  const [activity, setActivity] = useState<ActivityLogEntry[]>([]);
  const [downloadJobs, setDownloadJobs] = useState<DownloadJob[]>([]);
  const downloadJobsRef = useRef<DownloadJob[]>(downloadJobs);
  downloadJobsRef.current = downloadJobs;
  const hydratedJobSnapshotsRef = useRef<Map<string, string>>(new Map());
  const liveSessionJobIdsRef = useRef<Set<string>>(new Set());

  const retryAuthFailedDownloads = async (
    next: YtdlpCookiesStatus,
    priorityJobId?: string,
  ): Promise<number> => {
    if (
      !next.configured ||
      next.cancelled ||
      next.sessionCheckStatus === "rejected" ||
      next.sessionCheckStatus === "ytdlp_error"
    ) {
      return 0;
    }
    const snapshot = downloadJobsRef.current;
    const authTargetIds = new Set(
      snapshot
        .filter(
          (job) =>
            isJobYoutubeAuthFailed(job) ||
            (priorityJobId !== undefined &&
              job.job_id === priorityJobId &&
              (job.status === "failed" || job.status === "error")),
        )
        .map((job) => job.job_id),
    );
    if (authTargetIds.size > 0) {
      const queuedSnapshot = snapshot.map((item) =>
        authTargetIds.has(item.job_id)
          ? {
              ...item,
              status: "queued" as const,
              stage: "queued" as const,
              progress: 0,
              progress_pct: 0,
              error: null,
              error_message: null,
              errorMessage: null,
            }
          : item,
      );
      downloadJobsRef.current = queuedSnapshot;
      setDownloadJobs(queuedSnapshot);
    }
    return retryAllAuthFailedJobs(
      snapshot,
      next,
      async (jobId) => {
        try {
          const updated = await runWithMusicFolderGuard("a retomada do download", () =>
            engine.retryJob(jobId),
          );
          if (updated) {
            setDownloadJobs((current) =>
              current.map((item) => (item.job_id === updated.job_id ? updated : item)),
            );
          }
          return updated;
        } catch (err) {
          if (isFolderRecoveryCancelledError(err)) {
            return null;
          }
          const msg = err instanceof Error ? err.message : String(err);
          setDownloadJobs((current) =>
            current.map((item) =>
              item.job_id === jobId
                ? { ...item, status: "failed", stage: "failed", error_message: msg }
                : item,
            ),
          );
          return null;
        }
      },
      priorityJobId,
    );
  };

  const finalizeCookiesImport = async (
    next: YtdlpCookiesStatus,
    opts: { successTitle: string; priorityJobId?: string },
  ) => {
    setYtdlpCookiesStatus(next);
    if (next.cancelled || !next.configured) {
      return;
    }

    let finalStatus = next;
    if (engine.testYtdlpCookies) {
      setYtdlpCookiesTesting(true);
      try {
        const tested = await engine.testYtdlpCookies();
        finalStatus = tested.configured
          ? tested
          : {
              ...next,
              sessionCheckStatus: tested.sessionCheckStatus ?? "untestable",
              sessionCheckMessage: tested.sessionCheckMessage ?? null,
            };
        setYtdlpCookiesStatus(finalStatus);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        finalStatus = {
          ...next,
          sessionCheckStatus: "untestable",
          sessionCheckMessage: msg,
        };
        setYtdlpCookiesStatus(finalStatus);
      } finally {
        setYtdlpCookiesTesting(false);
      }
    }

    if (finalStatus.sessionCheckStatus === "rejected") {
      notify.error({
        title: "Cookies recusados pelo YouTube",
        description:
          finalStatus.sessionCheckMessage ??
          "O YouTube recusou a sessão salva. Conecte-se novamente ou importe cookies atualizados.",
      });
      return;
    }

    if (finalStatus.sessionCheckStatus === "ytdlp_error") {
      notify.error({
        title: "Falha do yt-dlp ao testar sessão",
        description:
          finalStatus.sessionCheckMessage ??
          "Os cookies foram salvos, mas o yt-dlp falhou ao consultar o YouTube. Tente atualizar o yt-dlp em Configurações.",
      });
      return;
    }

    const retriedCount = await retryAuthFailedDownloads(finalStatus, opts.priorityJobId);
    const sessionLabel =
      finalStatus.sessionCheckStatus === "working"
        ? "Sessão funcionando"
        : finalStatus.sessionCheckStatus === "untestable"
          ? "Não foi possível testar a sessão"
          : `${finalStatus.entryCount} entrada(s) salva(s)`;
    notify.success({
      title: opts.successTitle,
      description:
        retriedCount > 0
          ? `${sessionLabel}. Retomando ${retriedCount} download(s).`
          : `${sessionLabel} (${finalStatus.entryCount} entradas).`,
    });
  };
  const [resolvingReviewJobIds, setResolvingReviewJobIds] = useState<Set<string>>(() => new Set());
  const [jobActionId, setJobActionId] = useState<string | null>(null);
  const [downloadsDrawerOpen, setDownloadsDrawerOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("udeck:sidebar-collapsed") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("udeck:sidebar-collapsed", sidebarCollapsed ? "1" : "0");
    } catch {
      /* ignore storage errors */
    }
  }, [sidebarCollapsed]);
  const [inputMode, setInputMode] = useState<IntentMode | null>(null);
  const [modePinned, setModePinned] = useState(false);
  const [artistInput, setArtistInput] = useState("");
  const [liveEventsEnabled, setLiveEventsEnabled] = useState(true);
  const [streamState, setStreamState] = useState<DownloadStreamState>("inactive");
  const [streamRevision, setStreamRevision] = useState(0);
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null);
  const [llmBusy, setLlmBusy] = useState(false);
  const activeIntentMode: IntentEngineMode =
    modelStatus?.intent_mode ?? (modelStatus?.intent_llm_enabled ? "hybrid" : initialIntentMode);
  const activeIntentMeta = INTENT_MODE_OPTIONS[activeIntentMode];
  const [filter, setFilter] = useState("Tudo");
  const [menuOpen, setMenuOpen] = useState(false);
  const [trashSelectedByGroup, setTrashSelectedByGroup] = useState<Record<string, boolean>>({});
  const [preferredFormat, setPreferredFormat] = useState<DownloadFormat>("m4a");
  const [intentExplanationLocale, setIntentExplanationLocale] = useState<"pt" | "en">(() =>
    loadIntentExplanationLanguage(navigator.languages?.[0] ?? navigator.language),
  );
  const [coverSquareCrop, setCoverSquareCrop] = useState(true);
  const [ytdlpVersion, setYtdlpVersion] = useState<string | null>(null);
  const [ytdlpCookiesStatus, setYtdlpCookiesStatus] = useState<YtdlpCookiesStatus | null>(null);
  const [ytdlpCookiesBusy, setYtdlpCookiesBusy] = useState(false);
  const [ytdlpCookiesTesting, setYtdlpCookiesTesting] = useState(false);
  const [ytdlpCookiesGuideOpen, setYtdlpCookiesGuideOpen] = useState(false);
  const [ytdlpCookiesError, setYtdlpCookiesError] = useState<string | null>(null);
  const ytdlpCookiesSectionRef = useRef<HTMLDivElement>(null);
  const [musicBrainzDebugEnabled, setMusicBrainzDebugEnabled] = useState(false);
  const [musicBrainzDebugBusy, setMusicBrainzDebugBusy] = useState(false);
  const [coverSettingsBusy, setCoverSettingsBusy] = useState(false);
  const [musicFolder, setMusicFolder] = useState("");
  const [musicFolderBusy, setMusicFolderBusy] = useState(false);
  const [musicFolderStatus, setMusicFolderStatus] = useState<MusicFolderStatus | null>(null);
  const [musicFolderChecked, setMusicFolderChecked] = useState<boolean>(
    () =>
      typeof (engineOverride ?? (initialEngineMode === "demo" ? mockEngine : defaultTauriEngine))
        .getMusicFolderStatus !== "function",
  );
  const [folderRecovery, setFolderRecovery] = useState<{
    status: MusicFolderStatus;
    resumeLabel: string;
  } | null>(null);
  const folderRecoveryPromiseRef = useRef<{
    promise: Promise<string>;
    resolve: (folderPath: string) => void;
    reject: (err: Error) => void;
  } | null>(null);
  const [batteryOptimizationIgnoring, setBatteryOptimizationIgnoring] = useState<boolean | null>(null);
  const [appUpdateSettings, setAppUpdateSettings] = useState<AppUpdateSettings | null>(null);
  const [availableAppUpdate, setAvailableAppUpdate] = useState<AvailableAppUpdate | null>(null);
  const [notifications, setNotifications] = useState<NotificationEntry[]>([]);
  const [copiedLogKey, setCopiedLogKey] = useState<string | null>(null);
  useEffect(() => notify.subscribeHistory(setNotifications), []);
  const unreadNotificationCount = useMemo(
    () => notifications.reduce((acc, item) => (item.read ? acc : acc + 1), 0),
    [notifications],
  );
  const [engineMode, setEngineMode] = useState<EngineMode>(initialEngineMode);
  const [connection, setConnection] = useState<ConnectionState>(
    engineOverride || initialEngineMode === "demo" ? "connected" : "connecting",
  );
  const connectionRef = useRef<ConnectionState>(connection);
  useEffect(() => {
    connectionRef.current = connection;
  }, [connection]);
  const [chatHydrationTick, setChatHydrationTick] = useState(0);
  const [playerState, setPlayerState] = useState<PlayerState>(createDefaultPlayerState);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [queueDrawerOpen, setQueueDrawerOpen] = useState(false);
  const [playbackAttempted, setPlaybackAttempted] = useState(false);
  const [capabilities, setCapabilities] = useState<RuntimeCapabilities>(DEFAULT_DESKTOP_CAPABILITIES);
  const [mpdMode, setMpdMode] = useState<"external" | "managed">("external");
  const [mpdManagedAvailable, setMpdManagedAvailable] = useState(true);
  const [mpdManagedRunning, setMpdManagedRunning] = useState(false);
  const [mpdSocketPath, setMpdSocketPath] = useState("~/.config/mpd/socket");
  const [mpdHost, setMpdHost] = useState("127.0.0.1");
  const [mpdPort, setMpdPort] = useState("6600");
  const [mpdPassword, setMpdPassword] = useState("");
  const [mpdHasPassword, setMpdHasPassword] = useState(false);
  const [mpdMusicDir, setMpdMusicDir] = useState("");
  const [mpdMusicDirDirty, setMpdMusicDirDirty] = useState(false);
  const [mpdMusicDirConfigured, setMpdMusicDirConfigured] = useState(false);
  const [mpdTestResult, setMpdTestResult] = useState<MpdConnectionTestResult | null>(null);
  const [mpdHostError, setMpdHostError] = useState<string | null>(null);
  const [mpdPortError, setMpdPortError] = useState<string | null>(null);
  const [mpdSaving, setMpdSaving] = useState(false);
  const [mpdTesting, setMpdTesting] = useState(false);

  const demoChosenRef = useRef(initialEngineMode === "demo");
  const mpdSectionRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuWasOpenRef = useRef(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const dialogTitleRef = useRef<HTMLHeadingElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [mobileFullPlayerOpen, setMobileFullPlayerOpen] = useState(false);
  const [shuffleAnimSeq, setShuffleAnimSeq] = useState(0);
  const [playerEditingTrack, setPlayerEditingTrack] = useState<Track | null>(null);
  const [playerCoverTrack, setPlayerCoverTrack] = useState<Track | null>(null);
  const [playerFocusMode, setPlayerFocusMode] = useState(false);
  const [mobileQueueSheetOpen, setMobileQueueSheetOpen] = useState(false);
  const [mobileLibraryScrolling, setMobileLibraryScrolling] = useState(false);
  const [organizeSubTab, setOrganizeSubTab] = useState<"duplicates" | "tags" | "albums" | "normalize">("duplicates");
  const [organizeEditingTracks, setOrganizeEditingTracks] = useState<Track[] | null>(null);
  const [organizeAlbumTracks, setOrganizeAlbumTracks] = useState<Track[]>([]);
  const [cleaningInvalidAlbums, setCleaningInvalidAlbums] = useState(false);
  const [normalizingTitles, setNormalizingTitles] = useState(false);
  const previousMobilePageRef = useRef<MobileNavTab>("chat");
  const composerInputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const isComposingRef = useRef(false);
  const doubleSubmitRef = useRef<{ stamp: number; text: string }>({ stamp: 0, text: "" });
  const inFlightControllersRef = useRef<Map<string, AbortController>>(new Map());
  const actionTimingByRequestRef = useRef<Map<string, number>>(new Map());
  const activeTurnRequestIdRef = useRef<string | null>(null);
  const chatHydratedRef = useRef(false);
  const shouldPersistChatRef = useRef(false);
  const initialRouteChatIdRef = useRef<string | null>(parseLocationState().chatId);
  const activeChatIdRef = useRef<string | null>(activeChatId);
  activeChatIdRef.current = activeChatId;
  const creatingChatPromiseRef = useRef<Promise<string | null> | null>(null);
  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;
  const chatContextRef = useRef<ChatContext>(chatContext);
  chatContextRef.current = chatContext;
  const reportedBatchSignaturesRef = useRef<Map<string, string>>(new Map());
  const pageRef = useRef<Page>(page);
  pageRef.current = page;
  const lastFocusRefreshRef = useRef<number>(0);
  const warnedCoverJobIdsRef = useRef<Set<string>>(new Set());

  const engine: PrototypeEngine = engineOverride ?? (engineMode === "demo" ? mockEngine : defaultTauriEngine);

  const completeMusicFolderSetup = async (folderPath: string) => {
    setMusicFolder(folderPath);
    setMusicFolderStatus((prev) => ({
      configured: true,
      valid: true,
      path: folderPath,
      suggestedPath: prev?.suggestedPath ?? null,
      isSaf: prev?.isSaf ?? (capabilities.folderPicker === "saf"),
      reason: null,
      message: null,
    }));
    try {
      await engine.refreshLibrary();
      setLibraryRefreshSignal((n) => n + 1);
    } catch {
      // Pasta autorizada e validada; falha isolada no escaneamento não deve prender o usuário.
    }
  };

  const requestMusicFolderRecovery = (
    err: MusicFolderRequiredError,
    resumeLabel: string,
  ): Promise<string> => {
    if (folderRecoveryPromiseRef.current) {
      return folderRecoveryPromiseRef.current.promise;
    }
    let resolveFn!: (folderPath: string) => void;
    let rejectFn!: (error: Error) => void;
    const promise = new Promise<string>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    folderRecoveryPromiseRef.current = { promise, resolve: resolveFn, reject: rejectFn };
    setFolderRecovery({
      status: {
        configured: Boolean(musicFolder),
        valid: false,
        path: musicFolder || null,
        suggestedPath: musicFolderStatus?.suggestedPath ?? null,
        isSaf: musicFolderStatus?.isSaf ?? (capabilities.folderPicker === "saf"),
        reason: err.reason,
        message: err.message,
      },
      resumeLabel,
    });
    return promise;
  };

  const runWithMusicFolderGuard = async <T,>(
    resumeLabel: string,
    operation: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      const folderErr = parseMusicFolderRequiredError(error);
      if (!folderErr) {
        throw error;
      }
      await requestMusicFolderRecovery(folderErr, resumeLabel);
      return operation();
    }
  };

  const runWithMusicFolderGuardRef = useRef(runWithMusicFolderGuard);
  runWithMusicFolderGuardRef.current = runWithMusicFolderGuard;

  useEffect(() => {
    if (page !== "settings") return;
    let cancelled = false;
    if (engine.getYtdlpVersion) {
      void engine
        .getYtdlpVersion()
        .then((ver) => {
          if (!cancelled) setYtdlpVersion(ver);
        })
        .catch(() => undefined);
    }
    if (engine.getYtdlpCookiesStatus) {
      void engine
        .getYtdlpCookiesStatus()
        .then((status) => {
          if (!cancelled) {
            setYtdlpCookiesStatus(status);
          }
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [page, engine]);

  useEffect(() => {
    if (page !== "duplicates") return;
    if (engineMode === "api" && connection !== "connected") return;
    let cancelled = false;
    void engine
      .listDuplicates()
      .then((groups) => {
        if (!cancelled) setDupes(groups);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [page, engine, engineMode, connection]);
  const getCandidateEmbed = useMemo(
    () => (engine.getCandidateEmbed ? engine.getCandidateEmbed.bind(engine) : undefined),
    [engine],
  );
  const getCandidateAudioPreview = useMemo(
    () =>
      engine.getCandidateAudioPreview
        ? engine.getCandidateAudioPreview.bind(engine)
        : undefined,
    [engine],
  );

  const bootReadyFiredRef = useRef(false);
  const fireBootReady = useCallback(() => {
    if (bootReadyFiredRef.current) return;
    bootReadyFiredRef.current = true;
    onBootReady?.();
  }, [onBootReady]);

  useEffect(() => {
    let cancelled = false;
    const pending: Promise<unknown>[] = [];
    if (typeof engine.getCapabilities === "function") {
      pending.push(
        engine
          .getCapabilities()
          .then((caps) => {
            if (!cancelled) setCapabilities(caps);
          })
          .catch(() => {}),
      );
    }
    if (typeof engine.getMusicFolder === "function") {
      pending.push(
        engine
          .getMusicFolder()
          .then((folder) => {
            if (!cancelled && folder) setMusicFolder(folder);
          })
          .catch(() => {}),
      );
    }
    if (typeof engine.getMusicFolderStatus === "function") {
      pending.push(
        engine
          .getMusicFolderStatus()
          .then((status) => {
            if (cancelled) return;
            setMusicFolderStatus(status);
            setMusicFolderChecked(true);
            if (status.valid && status.path) {
              setMusicFolder(status.path);
            }
          })
          .catch(() => {
            if (!cancelled) setMusicFolderChecked(true);
          }),
      );
    } else {
      setMusicFolderChecked(true);
      setMusicFolderStatus(null);
    }
    if (pending.length === 0) {
      const raf = window.requestAnimationFrame(() => {
        if (!cancelled) fireBootReady();
      });
      return () => {
        cancelled = true;
        window.cancelAnimationFrame(raf);
      };
    }
    const timer = window.setTimeout(() => {
      if (!cancelled) fireBootReady();
    }, 600);
    void Promise.allSettled(pending).finally(() => {
      window.clearTimeout(timer);
      if (!cancelled) fireBootReady();
    });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [engine, fireBootReady]);

  useEffect(() => {
    let cancelled = false;
    if (typeof engine.getAppUpdateSettings !== "function") return;
    void engine
      .getAppUpdateSettings()
      .then((settings) => {
        if (cancelled) return;
        setAppUpdateSettings(settings);
        if (settings.shouldAutoCheck && typeof engine.checkAppUpdates === "function") {
          return engine
            .checkAppUpdates({ autoCheck: true })
            .then((result) => {
              if (cancelled) return;
              if (result.update) setAvailableAppUpdate(result.update);
              setAppUpdateSettings((prev) =>
                prev
                  ? {
                      ...prev,
                      lastCheckedAt: result.checkedAt,
                      shouldAutoCheck: false,
                      cachedReleases: result.cachedReleases ?? prev.cachedReleases,
                    }
                  : prev,
              );
            })
            .catch(() => {});
        }
        return undefined;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [engine]);

  useEffect(() => {
    if (plan?.type === "download") {
      setDownloadPlanPreviewVisible(true);
    }
  }, [plan]);
  const playbackEngine: PrototypePlaybackEngine | null = isPlaybackEngine(engine)
    ? engine
    : engineMode === "demo" && !engineOverride
      ? mockEngine
      : null;
  const implementedModeSet = new Set<IntentMode>(implementedModes);

  const downloadEntries = groupDownloadEntries(downloadJobs);
  const topLevelDownloadCount = downloadEntries.length;
  const activeDownloadCount = countActiveJobs(downloadJobs);
  const hasDownloads = downloadJobs.length > 0;

  async function retryConnection(explicit = false) {
    if (explicit) demoChosenRef.current = false;
    if (engineOverride) {
      connectionRef.current = "connected";
      setConnection("connected");
      return;
    }
    connectionRef.current = "connecting";
    setConnection("connecting");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 4000);
    try {
      const healthUrl = apiConnection ? `${apiConnection.baseUrl}/health` : "/local-api/health";
      const healthHeaders: Record<string, string> = { Accept: "application/json" };
      if (apiConnection) {
        healthHeaders.Authorization = `Bearer ${apiConnection.token}`;
      }
      const response = await fetch(healthUrl, {
        headers: healthHeaders,
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`API respondeu ${response.status}`);
      const body = (await response.json()) as { status?: string };
      if (body.status !== "ok") throw new Error("Resposta de saúde da API inválida");
      connectionRef.current = "connected";
      setConnection("connected");
      if (!demoChosenRef.current) setEngineMode("api");
    } catch {
      connectionRef.current = "disconnected";
      setConnection("disconnected");
    } finally {
      window.clearTimeout(timeout);
    }
  }

  useEffect(() => {
    if (initialEngineMode === "api" && !engineOverride) {
      void retryConnection();
    }
  }, [initialEngineMode, engineOverride]);

  useEffect(() => {
    if (engineMode === "api" && connection !== "connected") return;
    void engine.getModelStatus().then(setModelStatus).catch(() => undefined);
    if (engine.getCoverSettings) {
      void engine
        .getCoverSettings()
        .then((cfg) => setCoverSquareCrop(Boolean(cfg.square_crop)))
        .catch(() => undefined);
    }
    if (engine.getMusicBrainzDebugSettings) {
      void engine.getMusicBrainzDebugSettings()
        .then((cfg) => setMusicBrainzDebugEnabled(Boolean(cfg.enabled)))
        .catch(() => undefined);
    }
  }, [engine, engineMode, connection]);

  useEffect(() => {
    const state = modelStatus?.download_state;
    if (state !== "downloading" && state !== "verifying") return;
    if (engineMode === "api" && connection !== "connected") return;
    const timer = window.setInterval(() => {
      void engine.getModelStatus().then(setModelStatus).catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [engine, engineMode, connection, modelStatus?.download_state]);

  const mergeTracksIntoCache = useCallback((tracks: Track[]) => {
    if (tracks.length === 0) return;
    setTrackCache((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const t of tracks) {
        if (next.get(t.id) !== t) {
          next.set(t.id, t);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const removeTracksFromCache = useCallback((ids: Iterable<string>) => {
    setTrackCache((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const id of ids) {
        if (next.delete(id)) changed = true;
      }
      return changed ? next : prev;
    });
  }, []);

  useEffect(() => {
    if (engineMode === "api" && connection !== "connected") return;
    let cancelled = false;
    const loadCount = engine.getIncompleteTagsCount
      ? engine.getIncompleteTagsCount()
      : engine.queryLibrary({ status: "incomplete_tags" }, { limit: 1 }).then((r) => r.filtered_count);
    void loadCount
      .then((count) => {
        if (!cancelled) setIncompleteTagsCount(count);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [engine, engineMode, connection, libraryRefreshSignal]);

  useEffect(() => {
    if (!isMobileViewport || page !== "duplicates" || organizeSubTab !== "tags") return;
    if (engineMode === "api" && connection !== "connected") return;
    let cancelled = false;
    void engine
      .queryLibrary({ status: "incomplete_tags" }, { limit: 100 })
      .then((res) => {
        if (!cancelled) {
          setMobileIncompleteTracks(res.items);
          mergeTracksIntoCache(res.items);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isMobileViewport, page, organizeSubTab, engine, engineMode, connection, libraryRefreshSignal, mergeTracksIntoCache]);

  useEffect(() => {
    if (page !== "duplicates") return;
    if (engineMode === "api" && connection !== "connected") return;
    let cancelled = false;
    void (async () => {
      try {
        const all: Track[] = [];
        let cursor: string | null = null;
        let pages = 0;
        do {
          const res = await engine.queryLibrary({}, { cursor, limit: 500 });
          if (cancelled) return;
          all.push(...res.items);
          if (!res.next_cursor || res.next_cursor === cursor) break;
          cursor = res.next_cursor;
          pages += 1;
        } while (cursor && pages < 50);
        if (!cancelled) {
          setOrganizeAlbumTracks(all);
          mergeTracksIntoCache(all);
        }
      } catch {
        /* ignore organize album load errors */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [page, engine, engineMode, connection, libraryRefreshSignal, mergeTracksIntoCache]);

  function receivePlayerState(next: PlayerState) {
    playbackClockStore.applySnapshot(next);
    setPlayerState((prev) => {
      const prevSongId = (prev as { songId?: string | null }).songId ?? null;
      const nextSongId = (next as { songId?: string | null }).songId ?? null;
      if (
        prev.status === next.status &&
        prev.trackId === next.trackId &&
        prevSongId === nextSongId &&
        prev.durationSec === next.durationSec &&
        prev.volume === next.volume &&
        prev.repeat === next.repeat &&
        prev.random === next.random &&
        prev.single === next.single &&
        prev.consume === next.consume &&
        prev.queueVersion === next.queueVersion &&
        prev.canRestoreOrder === next.canRestoreOrder &&
        prev.errorCode === next.errorCode &&
        prev.errorMessage === next.errorMessage
      ) {
        return prev;
      }
      return next;
    });
  }

  useEffect(() => {
    if (!playbackEngine || (engineMode === "api" && connection !== "connected")) {
      if (!playbackEngine) {
        receivePlayerState(createDefaultPlayerState());
        setQueue([]);
      }
      return;
    }
    let cancelled = false;
    const applyState = (next: PlayerState) => {
      if (!cancelled) receivePlayerState(next);
    };
    let unsubscribe: (() => void) | undefined;
    if (typeof playbackEngine.subscribePlayer === "function") {
      unsubscribe = playbackEngine.subscribePlayer(applyState);
    }
    void playbackEngine.getPlayerState().then(applyState).catch(() => undefined);

    const onVisibilityChange = () => {
      if (cancelled || document.visibilityState !== "visible") return;
      void playbackEngine.getPlayerState().then(applyState).catch(() => undefined);
      void playbackEngine
        .getQueue()
        .then((items) => {
          if (!cancelled) setQueue(items);
        })
        .catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      unsubscribe?.();
    };
  }, [playbackEngine, engineMode, connection]);

  const isTrackBatchPlanOpen = trackBatchPlan !== null;
  useEffect(() => {
    if (!isTrackBatchPlanOpen) {
      setTrackBatchArtistSuggestions([]);
      return;
    }
    if (engineMode === "api" && connection !== "connected") return;
    let cancelled = false;
    const query = trackBatchArtistDraft.trim();
    Promise.all([
      engine.suggestMetadata("artist", ""),
      query ? engine.suggestMetadata("artist", query) : Promise.resolve<string[]>([]),
    ])
      .then(([base, matched]) => {
        if (cancelled) return;
        const seen = new Set<string>();
        const merged: string[] = [];
        for (const item of [...matched, ...base]) {
          const trimmed = item.trim();
          if (!trimmed || seen.has(trimmed)) continue;
          seen.add(trimmed);
          merged.push(trimmed);
        }
        setTrackBatchArtistSuggestions(merged);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [engine, engineMode, connection, isTrackBatchPlanOpen, trackBatchArtistDraft]);

  useEffect(() => {
    if (!playbackEngine || (engineMode === "api" && connection !== "connected")) return;
    let cancelled = false;
    void playbackEngine
      .getQueue()
      .then((items) => {
        if (!cancelled) setQueue(items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [playbackEngine, engineMode, connection, playerState.queueVersion]);

  function applyMpdSettingsSnapshot(settings: MpdSettings) {
    setMpdMode(settings.mode ?? "external");
    setMpdManagedAvailable(settings.managedAvailable ?? true);
    setMpdManagedRunning(Boolean(settings.managedRunning));
    setMpdSocketPath(settings.socketPath ?? "");
    setMpdHost(settings.host);
    setMpdPort(String(settings.port));
    setMpdHasPassword(settings.hasPassword);
    setMpdPassword("");
    setMpdMusicDirConfigured(Boolean(settings.musicDirectoryConfigured));
    setMpdMusicDirDirty(false);
    setMpdHostError(null);
    setMpdPortError(null);
  }

  useEffect(() => {
    if (page !== "settings" || !engine.getCoverSettings) return;
    if (engineMode === "api" && connection !== "connected") return;
    let cancelled = false;
    void engine
      .getCoverSettings()
      .then((cfg) => {
        if (!cancelled) setCoverSquareCrop(Boolean(cfg.square_crop));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [page, engine, engineMode, connection]);

  useEffect(() => {
    if (page !== "settings" || capabilities.folderPicker !== "saf" || typeof engine.getBatteryOptimizationStatus !== "function") {
      return;
    }
    let cancelled = false;
    const refreshBatteryStatus = () => {
      void engine
        .getBatteryOptimizationStatus?.()
        .then((ignoring) => {
          if (!cancelled) setBatteryOptimizationIgnoring(ignoring);
        })
        .catch(() => undefined);
    };
    refreshBatteryStatus();
    const onVisibility = () => {
      if (document.visibilityState === "visible") refreshBatteryStatus();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [page, capabilities.folderPicker, engine]);

  useEffect(() => {
    if (page !== "settings" || !playbackEngine || isMobileViewport || capabilities.folderPicker === "saf") return;
    let cancelled = false;
    void playbackEngine
      .getMpdSettings()
      .then((settings) => {
        if (!cancelled) applyMpdSettingsSnapshot(settings);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [page, playbackEngine, isMobileViewport, capabilities.folderPicker]);

  async function refreshRecentChats() {
    if (engineMode === "api" && connection !== "connected") return;
    try {
      const res = await engine.listChats({ limit: 8 });
      setRecentChats(res.items);
      setTotalChats(res.total);
    } catch {
      /* keep existing recents */
    }
  }

  function restoreChatMessagesFromDetail(
    detail: NonNullable<Awaited<ReturnType<PrototypeEngine["getChat"]>>>,
  ): ChatMessage[] {
    if (detail.threadMessages && detail.threadMessages.length > 0) {
      return restorePersistedMessages(detail.threadMessages);
    }
    return detail.messages.map((m) =>
      m.role === "user"
        ? ({
            id: m.id,
            role: "user",
            text: m.content,
            mode: null,
            timestamp: m.createdAt,
          } satisfies UserChatMessage)
        : ({
            id: m.id,
            role: "app",
            requestId: m.id,
            userMessageId: "",
            text: m.content,
            mode: null,
            normalizedQuery: "",
            command: "",
            timestamp: m.createdAt,
            status: "confirmed",
            collapsed: true,
            summary: m.content,
            outcome: m.content,
            canReopen: false,
          } satisfies AppChatMessage),
    );
  }

  // Watch downloadJobs and post/update batch outcome & single-job review messages in the originating chat
  useEffect(() => {
    const batchIds = new Set<string>();
    const singleJobs: DownloadJob[] = [];
    for (const job of downloadJobs) {
      const bId = getJobBatchId(job);
      if (bId) batchIds.add(bId);
      else singleJobs.push(job);
    }

    for (const batchId of batchIds) {
      const derived = deriveDownloadBatch(batchId, downloadJobs);
      const targetChatId = derived.chatId;
      const matchesActive = targetChatId === null || targetChatId === activeChatIdRef.current;
      if (!matchesActive) continue;

      const deterministicId = `batch-msg-${batchId}`;
      const existingBatchMsg = messagesRef.current.find(
        (m): m is AppChatMessage =>
          m.role === "app" && (m.batchOutcome?.batchId === batchId || m.id === deterministicId),
      );
      const needsReviewJobs = derived.jobs.filter((j) => j.status === "needs_review");
      const reviewSigPart = needsReviewJobs
        .map(
          (j) =>
            `${j.job_id}:${j.reviewReason ?? ""}:${Boolean(j.staleCandidates)}:${j.needs_review_candidates?.length ?? 0}:${j.query}`,
        )
        .join(",");

      if (derived.status === "running") {
        if (!existingBatchMsg && derived.jobs.every((j) => hydratedJobSnapshotsRef.current.get(j.job_id) === String(j.status ?? ""))) {
          continue;
        }
        if (needsReviewJobs.length > 0) {
          const runningSig = `running:${derived.completed}:${derived.failed}:${derived.needsReviewCount}:${derived.skipped}:${derived.active}:${reviewSigPart}`;
          if (reportedBatchSignaturesRef.current.get(batchId) !== runningSig || !existingBatchMsg?.batchOutcome) {
            reportedBatchSignaturesRef.current.set(batchId, runningSig);
            const runningText =
              needsReviewJobs.length === 1
                ? `${derived.completed} de ${derived.total} baixadas · 1 precisa de revisão (${needsReviewJobs[0].query}) enquanto as demais continuam`
                : `${derived.completed} de ${derived.total} baixadas · ${needsReviewJobs.length} precisam de revisão enquanto as demais continuam`;
            const runningOutcome: AppBatchOutcome = {
              batchId,
              title: derived.title,
              status: "running",
              total: derived.total,
              completed: derived.completed,
              failed: derived.failed,
              skipped: derived.skipped,
              failedJobs: [],
            };
            setMessages((current) => {
              const existingIdx = current.findIndex(
                (m): m is AppChatMessage =>
                  m.role === "app" && (m.batchOutcome?.batchId === batchId || m.id === deterministicId),
              );
              if (existingIdx >= 0) {
                const next = [...current];
                const prevMsg = next[existingIdx] as AppChatMessage;
                next[existingIdx] = {
                  ...prevMsg,
                  text: runningText,
                  summary: runningText,
                  outcome: runningText,
                  status: "pending",
                  collapsed: false,
                  batchOutcome: runningOutcome,
                };
                return next;
              }
              const newMsg: AppChatMessage = {
                id: deterministicId,
                role: "app",
                requestId: makeId("req"),
                userMessageId: "",
                text: runningText,
                mode: "album",
                normalizedQuery: derived.title,
                command: "",
                timestamp: new Date().toISOString(),
                status: "pending",
                collapsed: false,
                summary: runningText,
                outcome: runningText,
                batchOutcome: runningOutcome,
              };
              return [...current, newMsg];
            });
          }
        } else if (existingBatchMsg && existingBatchMsg.batchOutcome && existingBatchMsg.text !== "Tentando novamente...") {
          const runningSig = `running:${derived.completed}:${derived.failed}:${derived.needsReviewCount}:${derived.skipped}:${derived.active}`;
          if (reportedBatchSignaturesRef.current.get(batchId) !== runningSig) {
            reportedBatchSignaturesRef.current.set(batchId, runningSig);
            const runningText = `${derived.completed} de ${derived.total} baixadas. Baixando faixas restantes…`;
            setMessages((current) =>
              current.map((m) =>
                m.role === "app" && (m.batchOutcome?.batchId === batchId || m.id === deterministicId)
                  ? {
                      ...m,
                      text: runningText,
                      summary: runningText,
                      outcome: runningText,
                      status: "pending",
                      collapsed: false,
                      batchOutcome: {
                        ...m.batchOutcome!,
                        status: "running",
                        completed: derived.completed,
                        failed: derived.failed,
                        skipped: derived.skipped,
                        failedJobs: [],
                      },
                    }
                  : m,
              ),
            );
          }
        }
        continue;
      }

      const failedJobs = derived.jobs
        .filter((j) => j.status === "error" || j.status === "failed")
        .map((j) => ({
          jobId: j.job_id,
          query: j.query,
          errorMessage: getJobErrorMessage(j) || "Erro desconhecido",
        }));

      const sig = `${derived.status}:${derived.completed}:${derived.failed}:${derived.needsReviewCount}:${derived.skipped}:${reviewSigPart}`;
      if (reportedBatchSignaturesRef.current.get(batchId) === sig && existingBatchMsg?.batchOutcome) continue;
      if (
        !existingBatchMsg &&
        derived.jobs.length > 0 &&
        derived.jobs.every((j) => hydratedJobSnapshotsRef.current.get(j.job_id) === String(j.status ?? ""))
      ) {
        reportedBatchSignaturesRef.current.set(batchId, sig);
        continue;
      }
      reportedBatchSignaturesRef.current.set(batchId, sig);

      let outcomeText: string;
      if (needsReviewJobs.length > 0) {
        const reviewPart =
          needsReviewJobs.length === 1
            ? `1 precisa de revisão: ${needsReviewJobs[0].query}`
            : `${needsReviewJobs.length} precisam de revisão`;
        const failurePart =
          failedJobs.length > 0
            ? ` · ${failedJobs.length} ${failedJobs.length === 1 ? "falhou" : "falharam"}`
            : "";
        outcomeText = `${derived.completed} de ${derived.total} baixadas. ${reviewPart}${failurePart}.`;
      } else if (failedJobs.length > 0) {
        const verb = failedJobs.length === 1 ? "falhou" : "falharam";
        outcomeText = `${derived.completed} de ${derived.total} baixadas. ${failedJobs.length} ${verb}:`;
      } else if (derived.skipped > 0) {
        const noun = derived.skipped === 1 ? "ignorada" : "ignoradas";
        outcomeText = `${derived.completed} de ${derived.total} baixadas (${derived.skipped} ${noun}).`;
      } else {
        outcomeText = `${derived.completed} de ${derived.total} baixadas.`;
      }

      const outcome: AppBatchOutcome = {
        batchId,
        title: derived.title,
        status: derived.status === "needs_review" ? "completed_with_errors" : derived.status,
        total: derived.total,
        completed: derived.completed,
        failed: derived.failed,
        skipped: derived.skipped,
        failedJobs,
      };

      setMessages((current) => {
        const existingIdx = current.findIndex(
          (m): m is AppChatMessage =>
            m.role === "app" && (m.batchOutcome?.batchId === batchId || m.id === deterministicId),
        );
        if (existingIdx >= 0) {
          const next = [...current];
          const prevMsg = next[existingIdx] as AppChatMessage;
          next[existingIdx] = {
            ...prevMsg,
            text: outcomeText,
            summary: outcomeText,
            outcome: outcomeText,
            status: derived.status === "completed" ? "confirmed" : "failed",
            collapsed: false,
            batchOutcome: outcome,
          };
          return next;
        }
        const newMsg: AppChatMessage = {
          id: deterministicId,
          role: "app",
          requestId: makeId("req"),
          userMessageId: "",
          text: outcomeText,
          mode: "album",
          normalizedQuery: derived.title,
          command: "",
          timestamp: new Date().toISOString(),
          status: derived.status === "completed" ? "confirmed" : "failed",
          collapsed: false,
          summary: outcomeText,
          outcome: outcomeText,
          batchOutcome: outcome,
        };
        return [...current, newMsg];
      });
    }

    for (const job of singleJobs) {
      const targetChatId = job.chatId ?? null;
      const matchesActive = targetChatId === null || targetChatId === activeChatIdRef.current;
      if (!matchesActive) continue;

      const deterministicId = `review-msg-${job.job_id}`;
      const existingSingle = messagesRef.current.find(
        (m): m is AppChatMessage =>
          m.role === "app" && (m.planMeta?.singleReviewJobId === job.job_id || m.id === deterministicId),
      );

      if (job.status !== "needs_review" && job.status !== "error" && job.status !== "failed" && !existingSingle) continue;
      if (
        !existingSingle &&
        hydratedJobSnapshotsRef.current.get(job.job_id) === String(job.status ?? "") &&
        (job.status !== "needs_review" || !targetChatId)
      ) {
        continue;
      }

      const nextText =
        job.status === "needs_review"
          ? `Revisão necessária: ${job.query}`
          : job.status === "done"
            ? `Concluído: ${job.query}.`
            : job.status === "skipped"
              ? `Ignorada: ${job.query}.`
              : job.status === "canceled"
                ? `Cancelado: ${job.query}.`
                : job.status === "error" || job.status === "failed"
                  ? `Falhou: ${job.query}.`
                  : `Baixando: ${job.query}…`;
      const nextStatus: AppChatMessage["status"] =
        job.status === "done" || job.status === "skipped"
          ? "confirmed"
          : job.status === "canceled"
            ? "cancelled"
            : job.status === "error" || job.status === "failed"
              ? "failed"
              : "pending";

      const singleSig = `single:${job.status}:${job.reviewReason ?? ""}:${Boolean(job.staleCandidates)}:${job.needs_review_candidates?.length ?? 0}:${job.query}`;
      if (reportedBatchSignaturesRef.current.get(deterministicId) === singleSig && existingSingle?.planMeta?.singleReviewJobId) {
        continue;
      }
      reportedBatchSignaturesRef.current.set(deterministicId, singleSig);

      setMessages((current) => {
        const idx = current.findIndex(
          (m): m is AppChatMessage =>
            m.role === "app" && (m.planMeta?.singleReviewJobId === job.job_id || m.id === deterministicId),
        );
        if (idx >= 0) {
          const next = [...current];
          const prev = next[idx] as AppChatMessage;
          next[idx] = {
            ...prev,
            text: nextText,
            summary: nextText,
            outcome: nextText,
            status: nextStatus,
            collapsed: false,
            planMeta: { ...prev.planMeta, singleReviewJobId: job.job_id },
          };
          return next;
        }
        const msg: AppChatMessage = {
          id: deterministicId,
          role: "app",
          requestId: makeId("req"),
          userMessageId: "",
          text: nextText,
          mode: "track",
          normalizedQuery: job.query,
          command: "",
          timestamp: new Date().toISOString(),
          status: nextStatus,
          collapsed: false,
          summary: nextText,
          outcome: nextText,
          planMeta: { singleReviewJobId: job.job_id },
        };
        return [...current, msg];
      });
    }
  }, [downloadJobs, activeChatId, chatHydrationTick]);

  // Restore recent chats list, archived threads, and /chat/:id on mount
  useEffect(() => {
    if (engineMode === "api" && connection !== "connected") return;
    let cancelled = false;
    chatHydratedRef.current = false;
    const initialChatId = initialRouteChatIdRef.current;

    void Promise.all([
      engine.listChats({ limit: 8 }).catch(() => ({ items: [], nextCursor: null, total: 0 })),
      engine.getChatState().catch(() => ({ active: null, archived: [] })),
      initialChatId ? engine.getChat(initialChatId).catch(() => null) : Promise.resolve(null),
      initialChatId ? engine.listChatEvents(initialChatId).catch(() => null) : Promise.resolve(null),
    ])
      .then(([chatsRes, chatState, detail, eventsRes]) => {
        if (cancelled) return;
        setRecentChats(chatsRes.items);
        setTotalChats(chatsRes.total);
        setArchivedThreads(chatState.archived);

        if (initialChatId) {
          initialRouteChatIdRef.current = null;
          if (detail) {
            if (messagesRef.current.length === 0 && activeChatIdRef.current === null) {
              shouldPersistChatRef.current = false;
              activeChatIdRef.current = detail.session.id;
              setActiveChatId(detail.session.id);
              setActiveThreadId(detail.session.id);
              setMessages(restoreChatMessagesFromDetail(detail));
              if (eventsRes) {
                setChatEvents(eventsRes.items);
                setChatContext(eventsRes.context);
              }
            }
          } else if (messagesRef.current.length === 0 && activeChatIdRef.current === null) {
            activeChatIdRef.current = null;
            setActiveChatId(null);
            setMessages([]);
            pushChatUrl(null, true);
          }
        }
        chatHydratedRef.current = true;
        setChatHydrationTick((n) => n + 1);
      })
      .catch(() => {
        if (!cancelled) {
          chatHydratedRef.current = true;
          setChatHydrationTick((n) => n + 1);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [engine, engineMode, connection]);

  // Persist active thread and active chat session compactly whenever messages update
  useEffect(() => {
    if (!chatHydratedRef.current || !shouldPersistChatRef.current) return;
    if (engineMode === "api" && connection !== "connected") return;
    if (messages.length === 0) return;
    const firstUser = messages.find((m): m is UserChatMessage => m.role === "user");
    const title = firstUser ? generateChatTitle(firstUser.text) : "Conversa";
    const persisted = sanitizeMessagesForPersistence(messages);
    void engine
      .saveActiveThread({
        id: activeThreadId,
        title,
        messages: persisted,
      })
      .catch(() => undefined);

    const chatId = activeChatIdRef.current;
    if (chatId && engine.saveChatMessages) {
      void engine
        .saveChatMessages(chatId, persisted, title)
        .then(() => refreshRecentChats())
        .catch(() => undefined);
    }
  }, [messages, activeChatId, activeThreadId, engine, engineMode, connection, chatHydrationTick]);

  useEffect(() => {
    if (!liveEventsEnabled || (engineMode === "api" && connection !== "connected")) {
      setStreamState("inactive");
      return;
    }
    setStreamState("connecting");
    const receiveJob = (job: DownloadJob) => {
      if (!job?.job_id || job.job_id === "null") {
        return;
      }
      liveSessionJobIdsRef.current.add(job.job_id);
      hydratedJobSnapshotsRef.current.delete(job.job_id);
      const hasValidTitle = Boolean(job.query && job.query.trim() && job.query !== "null");
      setDownloadJobs((current) => {
        const existing = current.find((item) => item.job_id === job.job_id);
        if (!existing && !hasValidTitle) {
          return current;
        }
        const isTerminal = !isActiveJobStatus(job.status);
        const merged: DownloadJob = existing
          ? {
              ...existing,
              ...job,
              query: hasValidTitle ? job.query : existing.query,
              source_url: job.source_url || existing.source_url,
              batchId: job.batchId ?? existing.batchId,
              album_batch_id: job.album_batch_id ?? existing.album_batch_id,
              album_title: job.album_title ?? existing.album_title,
              album_artist: job.album_artist ?? existing.album_artist,
              track_number: job.track_number ?? existing.track_number,
              disc_number: job.disc_number ?? existing.disc_number,
              year: job.year ?? existing.year,
              coverRef: job.coverRef ?? existing.coverRef,
              chatId: job.chatId ?? existing.chatId,
              created_at: job.created_at ?? existing.created_at,
              trackId: job.trackId ?? existing.trackId,
              existingTrackId: job.existingTrackId ?? existing.existingTrackId,
              replaceTrackId: job.replaceTrackId ?? existing.replaceTrackId,
              replace_track_id: job.replace_track_id ?? existing.replace_track_id,
              musicbrainz_release_group_id:
                job.musicbrainz_release_group_id ?? existing.musicbrainz_release_group_id,
              musicbrainz_release_id:
                job.musicbrainz_release_id ?? existing.musicbrainz_release_id,
              musicbrainz_recording_id:
                job.musicbrainz_recording_id ?? existing.musicbrainz_recording_id,
              musicbrainz_duration_ms:
                job.musicbrainz_duration_ms ?? existing.musicbrainz_duration_ms,
              musicbrainz_duration_sec:
                job.musicbrainz_duration_sec ?? existing.musicbrainz_duration_sec,
              musicbrainz_duration_match:
                job.musicbrainz_duration_match ?? existing.musicbrainz_duration_match,
              progress_pct:
                !isTerminal && isActiveJobStatus(existing.status) && job.progress === null
                  ? Math.max(existing.progress_pct ?? 0, job.progress_pct ?? 0)
                  : job.progress_pct,
              stage: isTerminal ? undefined : job.stage,
              stageDetail: isTerminal ? null : (job.stageDetail ?? job.stage_detail ?? null),
              stage_detail: isTerminal ? null : (job.stage_detail ?? job.stageDetail ?? null),
              speed: isTerminal ? null : (job.speed ?? null),
              eta: isTerminal ? null : (job.eta ?? null),
            }
          : isTerminal
            ? {
                ...job,
                stage: undefined,
                stageDetail: null,
                stage_detail: null,
                speed: null,
                eta: null,
              }
            : job;
        const rest = current.filter((item) => item.job_id !== job.job_id);
        const sorted = [merged, ...rest].sort(
          (a, b) => downloadCreatedAt(b) - downloadCreatedAt(a),
        );
        const activeBatchIds = new Set<string>();
        for (const item of sorted) {
          const bid = getJobBatchId(item);
          if (bid && isActiveJobStatus(item.status)) {
            activeBatchIds.add(bid);
          }
        }
        const pinnedActive: DownloadJob[] = [];
        const nonPinned: DownloadJob[] = [];
        for (const item of sorted) {
          const bid = getJobBatchId(item);
          if (bid && activeBatchIds.has(bid)) {
            pinnedActive.push(item);
          } else {
            nonPinned.push(item);
          }
        }
        return [...pinnedActive, ...nonPinned.slice(0, 40)].sort(
          (a, b) => downloadCreatedAt(b) - downloadCreatedAt(a),
        );
      });
      if (job.status === "done") {
        setLibraryRefreshSignal((n) => n + 1);
        const replaceId = job.replaceTrackId ?? job.replace_track_id ?? null;
        if (replaceId) {
          const newId = job.trackId ?? null;
          if (newId && newId !== replaceId) {
            transferFavorite(replaceId, newId);
            setQueue((prev) =>
              prev.map((item) =>
                item.trackId === replaceId ? { ...item, trackId: newId } : item,
              ),
            );
            setPlayerState((prev) => ({
              ...prev,
              trackId: prev.trackId === replaceId ? newId : prev.trackId,
            }));
          }
          void engine.listActivity().then(setActivity).catch(() => undefined);
        }
        if (pageRef.current !== "chat" && pageRef.current !== "library") {
          void refreshActivePage(pageRef.current, true);
        }
        if (job.cover_warning && !warnedCoverJobIdsRef.current.has(job.job_id)) {
          warnedCoverJobIdsRef.current.add(job.job_id);
          notify.warning({
            id: `cover-warn:${job.job_id}`,
            title: "Download concluído sem capa",
            description: job.cover_warning,
          });
        }
      }
    };
    if (engineOverride) {
      setStreamState("connected");
      return engineOverride.subscribeDownloads(receiveJob);
    }
    if (engineMode === "api") {
      setStreamState("connected");
      return defaultTauriEngine.subscribeDownloads(receiveJob);
    }
    setStreamState("connected");
    return mockEngine.subscribeDownloads(receiveJob);
  }, [engineMode, connection, streamRevision, liveEventsEnabled, engineOverride]);

  useEffect(() => {
    let cancelled = false;
    if (typeof engine.listDownloads !== "function") return;
    void engine
      .listDownloads()
      .then((persisted) => {
        if (cancelled || !Array.isArray(persisted) || persisted.length === 0) return;
        for (const item of persisted) {
          if (item?.job_id && !liveSessionJobIdsRef.current.has(item.job_id)) {
            hydratedJobSnapshotsRef.current.set(item.job_id, String(item.status ?? ""));
          }
        }
        setDownloadJobs((current) => {
          const byId = new Map<string, DownloadJob>();
          for (const item of persisted) {
            if (item?.job_id) byId.set(item.job_id, item);
          }
          for (const item of current) {
            if (item?.job_id) byId.set(item.job_id, item);
          }
          return Array.from(byId.values()).sort(
            (a, b) => downloadCreatedAt(b) - downloadCreatedAt(a),
          );
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [engine]);

  useEffect(() => {
    if (isWideDesktop || !hasDownloads) setDownloadsDrawerOpen(false);
  }, [isWideDesktop, hasDownloads]);

  useEffect(() => {
    if (!downloadsDrawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setDownloadsDrawerOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [downloadsDrawerOpen]);

  function updateAppMessage(
    appMsgId: string,
    requestId: string,
    updater: (current: AppChatMessage) => AppChatMessage,
  ) {
    shouldPersistChatRef.current = true;
    setMessages((current) =>
      current.map((item) => {
        if (item.id === appMsgId && item.role === "app" && item.requestId === requestId) {
          return updater(item);
        }
        return item;
      }),
    );
  }

  function updateAppMessageById(appMsgId: string, updater: (current: AppChatMessage) => AppChatMessage) {
    shouldPersistChatRef.current = true;
    setMessages((current) =>
      current.map((item) => (item.id === appMsgId && item.role === "app" ? updater(item) : item)),
    );
  }

  function beginActionTiming(appMsgId: string, requestId: string): boolean {
    if (actionTimingByRequestRef.current.has(requestId)) return false;
    actionTimingByRequestRef.current.set(requestId, performance.now());
    updateAppMessageById(appMsgId, (msg) => msg.requestId !== requestId ? msg : {
      ...msg,
      loading: true,
      status: "pending",
      actionSummary: {
        chips: msg.actionSummary?.chips ?? [],
        steps: msg.actionSummary?.steps ?? [],
        explanationEvent: msg.actionSummary?.explanationEvent,
        durationMs: undefined,
      },
    });
    return true;
  }

  function finishActionTiming(appMsgId: string, requestId: string) {
    const startedAt = actionTimingByRequestRef.current.get(requestId);
    if (startedAt === undefined) return;
    actionTimingByRequestRef.current.delete(requestId);
    const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
    updateAppMessageById(appMsgId, (msg) => msg.requestId !== requestId || !msg.actionSummary ? msg : {
      ...msg,
      actionSummary: { ...msg.actionSummary, durationMs },
    });
  }

  function recordActionStep(appMsgId: string, requestId: string, step: { key: "intent" | "catalog" | "library" | "plan"; label: string; detail?: string; durationMs: number }) {
    updateAppMessage(appMsgId, requestId, (msg) => {
      const steps = msg.actionSummary?.steps ?? [];
      const nextSteps = [...steps, step];
      return { ...msg, actionSummary: { ...msg.actionSummary, chips: msg.actionSummary?.chips ?? [], steps: nextSteps, durationMs: msg.actionSummary?.durationMs } };
    });
  }

  function handleCorrectIntentChip(msg: AppChatMessage, key: string, value: string) {
    const cleanValue = value.trim();
    const chips = (msg.actionSummary?.chips ?? []).map((chip) => chip.key === key ? { ...chip, value: cleanValue } : chip);
    const query = chips.filter((chip) => ["artist", "track", "tracks", "album"].includes(chip.key) && chip.value.trim()).map((chip) => chip.value.trim()).join(" ");
    if (!query) return;
    abortAllInFlight();
    const nextReqId = makeId("req");
    const ctrl = new AbortController();
    inFlightControllersRef.current.set(nextReqId, ctrl);
    activeTurnRequestIdRef.current = nextReqId;
    const intentStep = msg.actionSummary?.steps.find((step) => step.key === "intent");
    updateAppMessageById(msg.id, (current) => ({ ...current, requestId: nextReqId, loading: true, status: "pending", errorMessage: undefined, actionSummary: { ...current.actionSummary, chips, steps: intentStep ? [intentStep] : [] } }));
    void runTrackSearchForMessage(msg.id, nextReqId, query, { signal: ctrl.signal, searchBaseQuery: query }).finally(() => inFlightControllersRef.current.delete(nextReqId));
  }

  function abortAllInFlight() {
    for (const ctrl of inFlightControllersRef.current.values()) {
      ctrl.abort();
    }
    inFlightControllersRef.current.clear();
  }

  function isAbortError(error: unknown): boolean {
    return (error instanceof DOMException || error instanceof Error) && error.name === "AbortError";
  }

  function isStaleTurn(requestId: string, signal?: AbortSignal): boolean {
    return (
      Boolean(signal?.aborted) ||
      (activeTurnRequestIdRef.current !== null && activeTurnRequestIdRef.current !== requestId)
    );
  }

  function chooseDemo() {
    demoChosenRef.current = true;
    setEngineMode("demo");
  }

  function extractErrorMessage(error: unknown, fallback: string): string {
    if (error instanceof Error && error.message.trim()) return error.message.trim();
    if (typeof error === "string" && error.trim()) return error.trim();
    if (error && typeof error === "object") {
      const rec = error as Record<string, unknown>;
      if (typeof rec.message === "string" && rec.message.trim()) return rec.message.trim();
      if (typeof rec.error === "string" && rec.error.trim()) return rec.error.trim();
    }
    return fallback;
  }

  function reportFailure(
    action: string,
    error: unknown,
    onRetry?: () => void,
    extraContext?: Record<string, unknown>,
  ) {
    if (isAbortError(error)) return;
    const rawDetail = error instanceof Error ? error.message : String(error || "Tente de novo.");
    const firstLine = rawDetail.split("\n")[0]?.trim() || "Tente de novo.";
    if (engineMode === "api" && !engineOverride && error instanceof TypeError) {
      connectionRef.current = "disconnected";
      setConnection("disconnected");
    }
    if (/track not found|faixa não encontrada/i.test(rawDetail)) {
      void refreshActivePage(pageRef.current, true);
      notify.info({
        id: "library:refreshed-missing",
        title: "Biblioteca atualizada",
        description: "A faixa não existe mais.",
      });
      return;
    }
    const cleanDescription = /failed to fetch|networkerror|load failed/i.test(firstLine)
      ? "Serviço local indisponível. Tente de novo."
      : firstLine;
    const errorLog = formatErrorLog(action, error, {
      page: pageRef.current,
      engineMode,
      ...(extraContext ?? {}),
    });
    notify.error({
      id: `err:${action}`,
      title: action,
      description: cleanDescription,
      errorLog,
      onRetry,
    });
  }

  async function refreshActivePage(targetPage: Page = pageRef.current, silent = false) {
    if (targetPage === "chat") return;
    if (engineMode === "api" && connectionRef.current !== "connected") return;
    if (!silent) setRefreshing(true);
    try {
      if (targetPage === "library") {
        await engine.refreshLibrary();
        setLibraryRefreshSignal((n) => n + 1);
      }
      if (targetPage === "duplicates") {
        const groups = await engine.listDuplicates();
        setDupes(groups);
      }
      if (targetPage === "history") {
        const [act, chatState] = await Promise.all([engine.listActivity(), engine.getChatState()]);
        setActivity(act);
        setArchivedThreads(chatState.archived);
      }
      if (targetPage === "settings") {
        setModelStatus(await engine.getModelStatus());
        if (engine.getCoverSettings) {
          const cfg = await engine.getCoverSettings().catch(() => null);
          if (cfg) setCoverSquareCrop(Boolean(cfg.square_crop));
        }
        if (playbackEngine && !isMobileViewport && capabilities.folderPicker !== "saf") {
          applyMpdSettingsSnapshot(await playbackEngine.getMpdSettings());
        }
      }
    } catch (error) {
      if (!silent) reportFailure(`Não foi possível atualizar ${targetPage}`, error, () => void refreshActivePage(targetPage));
    } finally {
      if (!silent) setRefreshing(false);
    }
  }

  async function prepareDuplicatePlan(group: DuplicateGroup) {
    setBusy(true);
    try {
      const targetIndices = Array.isArray(group.suggested_trash_indices)
        ? group.suggested_trash_indices
        : group.copies.map((c) => c.index).filter((idx) => idx !== group.rule_winner_index);
      if (targetIndices.length === 0) {
        throw new Error("Nenhuma ação segura recomendada para este grupo.");
      }
      const actions = targetIndices
        .map((targetIndex) => {
          const target = group.copies.find((copy) => copy.index === targetIndex);
          if (!target) return null;
          return {
            type: "move_to_trash",
            target_index: targetIndex,
            artist: target.artist,
            title: target.title,
            ...(target.track_id ? { trackId: target.track_id } : {}),
          } as DuplicateAction & { trackId?: string };
        })
        .filter((item): item is DuplicateAction & { trackId?: string } => item !== null);
      if (actions.length === 0) throw new Error("O grupo não informa uma cópia candidata válida.");
      const details = await engine.planDuplicatesApply(group.group_id, actions);
      setPlan({ type: "duplicates", details });
    } catch (error) {
      reportFailure("Não foi possível preparar o plano", error, () => void prepareDuplicatePlan(group));
    } finally {
      setBusy(false);
    }
  }

  async function handleClearInvalidAlbums(targets: Track[]) {
    if (targets.length === 0 || cleaningInvalidAlbums) return;
    setCleaningInvalidAlbums(true);
    try {
      let cleared = 0;
      for (const tr of targets) {
        await engine.updateTrackTags(tr.id, { album: "" });
        cleared += 1;
      }
      const clearedSet = new Set(targets.map((t) => t.id));
      setOrganizeAlbumTracks((prev) =>
        prev.map((t) => (clearedSet.has(t.id) ? { ...t, album: "" } : t)),
      );
      setLibraryRefreshSignal((n) => n + 1);
      notify.success({
        title: "Álbuns limpos",
        description: `${cleared} ${cleared === 1 ? "faixa movida" : "faixas movidas"} para Sem álbum.`,
      });
    } catch (error) {
      reportFailure("Não foi possível limpar os álbuns", error);
    } finally {
      setCleaningInvalidAlbums(false);
    }
  }

  async function handleNormalizeTitles(updates: Array<{ track: Track; title: string }>) {
    if (updates.length === 0 || normalizingTitles) return;
    setNormalizingTitles(true);
    try {
      const updatedMap = new Map<string, Track>();
      for (const { track, title } of updates) {
        const updated = await engine.updateTrackTags(track.id, { title });
        updatedMap.set(track.id, updated);
      }
      setOrganizeAlbumTracks((prev) =>
        prev.map((t) => updatedMap.get(t.id) ?? t),
      );
      setLibraryRefreshSignal((n) => n + 1);
      notify.success({
        title: "Títulos normalizados",
        description: `${updatedMap.size} ${updatedMap.size === 1 ? "título atualizado" : "títulos atualizados"}.`,
      });
    } catch (error) {
      reportFailure("Não foi possível normalizar os títulos", error);
    } finally {
      setNormalizingTitles(false);
    }
  }

  async function prepareTrashTracksPlan(tracks: Track[]) {
    const valid = tracks.filter((t) => t.status !== "missing");
    if (valid.length === 0) return;
    setBusy(true);
    try {
      const details = engine.planTrashTracks
        ? await engine.planTrashTracks(valid.map((t) => t.id))
        : {
            plan_id: `local-trash-${Date.now()}`,
            kind: "move_to_trash" as const,
            title: "Plano · mover para .trash",
            items: valid.map((t) => (t.artist ? `${t.artist} - ${t.title}` : t.title)),
            expires_at: new Date(Date.now() + 900_000).toISOString(),
          };
      if (valid.length === 0 || details.items.length !== valid.length || details.items.some((item) => !item.trim())) {
        throw new Error("O plano não identificou todos os arquivos; nada foi movido.");
      }
      setPlan({ type: "trash_tracks", details, tracks: valid });
    } catch (error) {
      reportFailure("Não foi possível preparar a remoção", error);
    } finally {
      setBusy(false);
    }
  }

  async function prepareCoverBackfillPlan() {
    if (!engine.planCoverBackfill) return;
    setBusy(true);
    try {
      const details = await engine.planCoverBackfill();
      if (details.items.length === 0) {
        notify.info({
          title: "Todas as faixas já têm capa",
          description: "Nenhuma faixa pendente para atualizar.",
        });
        return;
      }
      setPlan({ type: "embed_covers", details });
    } catch (error) {
      reportFailure("Não foi possível preparar a atualização de capas", error);
    } finally {
      setBusy(false);
    }
  }

  const syncTracksEverywhere = useCallback((updatedTracks: Track[]) => {
    if (updatedTracks.length === 0) return;
    mergeTracksIntoCache(updatedTracks);
    const byId = new Map(updatedTracks.map((t) => [t.id, t]));
    setQueue((prev) => {
      let changed = false;
      const next = prev.map((item) => {
        if (!item.trackId) return item;
        const updated = byId.get(item.trackId);
        if (!updated) return item;
        if (item.title === updated.title && item.artist === updated.artist) {
          return item;
        }
        changed = true;
        return { ...item, title: updated.title, artist: updated.artist };
      });
      return changed ? next : prev;
    });
    setLibraryTrackPatches((prev) => ({ version: prev.version + 1, tracks: updatedTracks }));
  }, [mergeTracksIntoCache]);

  async function handleSaveTrackTags(trackId: string, patch: TrackTagsPatch) {
    const updated = await engine.updateTrackTags(trackId, patch);
    syncTracksEverywhere([updated]);
    const acts = await engine.listActivity().catch(() => []);
    const latest = acts[0];
    notify.success({
      title: "Tags atualizadas",
      description: updated.title,
      ...(latest && latest.action === "write_tags" && !latest.undone
        ? {
            retryLabel: "Desfazer",
            onRetry: async () => {
              await engine.undoActivity(latest.id);
              bumpCoverVersion([trackId]);
              if (engine.getTracksByIds) {
                const restored = await engine.getTracksByIds([trackId]).catch(() => []);
                if (restored.length > 0) {
                  syncTracksEverywhere(restored);
                } else {
                  setLibraryRefreshSignal((n) => n + 1);
                }
              } else {
                setLibraryRefreshSignal((n) => n + 1);
              }
              playbackEngine?.getQueue().then(setQueue).catch(() => {});
              notify.info({ title: "Edição desfeita", description: updated.title });
            },
          }
        : {}),
    });
    return latest && latest.action === "write_tags" && !latest.undone ? latest.id : null;
  }

  async function handleUndoTrackTags(activityId: string) {
    await engine.undoActivity(activityId);
    bumpCoverVersion();
    playbackEngine?.getQueue().then(setQueue).catch(() => {});
    setLibraryRefreshSignal((n) => n + 1);
    notify.info({ title: "Edição desfeita", description: "Os valores anteriores e a capa foram restaurados." });
  }

  async function confirmPlan() {
    if (!plan) return;
    if (plan.type === "trash_tracks" && (plan.tracks.length === 0 || plan.details.items.length !== plan.tracks.length || plan.details.items.some((item) => !item.trim()))) {
      reportFailure("Plano de limpeza inválido", new Error("O plano não identifica todos os arquivos."));
      return;
    }
    if (plan.type === "clear_history") {
      setBusy(true);
      try {
        await engine.clearActivity?.();
        setActivity([]);
        setArchivedThreads([]);
        setExpandedArchivedId(null);
        setPlan(null);
        notify.info({
          title: "Histórico limpo",
          description: "Os registros do histórico local foram removidos.",
        });
      } catch (error) {
        reportFailure("Não foi possível limpar o histórico", error);
      } finally {
        setBusy(false);
      }
      return;
    }
    if (plan.type === "clear_chat") {
      setBusy(true);
      try {
        abortAllInFlight();
        const chatToDelete = activeChatIdRef.current;
        await engine.clearActiveThread();
        if (chatToDelete) {
          await engine.deleteChat(chatToDelete).catch(() => undefined);
        }
        activeChatIdRef.current = null;
        setActiveChatId(null);
        shouldPersistChatRef.current = false;
        setMessages([]);
        setActiveThreadId(makeId("thread"));
        setPlan(null);
        setReplaceTarget(null);
        setAlbumPlan(null);
        setTrackBatchPlan(null);
        setPage("chat");
        pushChatUrl(null);
        void refreshRecentChats();
        notify.info({ title: "Conversa limpa", description: "O histórico atual foi removido." });
      } catch (error) {
        reportFailure("Não foi possível limpar a conversa", error);
      } finally {
        setBusy(false);
      }
      return;
    }

    if ((plan.type === "download" || plan.type === "retry") && plan.messageId && plan.requestId) {
      const targetMsg = messagesRef.current.find(
        (m): m is AppChatMessage => m.id === plan.messageId && m.role === "app",
      );
      if (!targetMsg || targetMsg.requestId !== plan.requestId || targetMsg.status !== "pending") {
        setPlan(null);
        notify.info({
          id: "plan:stale",
          title: "Plano expirado",
          description: "Este plano expirou. Abra novamente para confirmar.",
        });
        return;
      }
    }

    if (plan.type === "download" || plan.type === "retry") {
      setPlan(null);
      void navigate("downloads");
    }

    setBusy(true);
    try {
      let summary = "Plano confirmado";
      if (plan.type === "duplicates") {
        await engine.applyDuplicatesPlan(plan.details.plan_id);
        await refreshActivePage("duplicates", true);
        setLibraryRefreshSignal((n) => n + 1);
        summary = "Limpeza aplicada · movido para .trash";
        notify.success({
          title: "Movido para .trash",
          description: engineMode === "demo" ? "Item movido na demonstração." : "Item movido para .trash.",
        });
      } else if (plan.type === "trash_tracks") {
        if (!engine.executeTrashTracks) {
          throw new Error("Execução de lixeira indisponível.");
        }
        const entry = await engine.executeTrashTracks(plan.details.plan_id);
        const removedIds = new Set(plan.tracks.map((t) => t.id));
        removeTracksFromCache(removedIds);
        setLibraryRefreshSignal((n) => n + 1);
        setActivity((current) => [entry, ...current]);
        const count = plan.tracks.length;
        summary =
          count === 1
            ? `Movida para .trash · ${plan.tracks[0].title}`
            : `${count} faixas movidas para .trash`;
        notify.success({
          title: count === 1 ? "Movida para a lixeira" : "Movidas para a lixeira",
          description: "Você pode desfazer em Histórico/Atividade por até 30 dias.",
          retryLabel: "Desfazer",
          onRetry: async () => {
            const undone = await engine.undoActivity(entry.id);
            setActivity((current) => current.map((item) => (item.id === undone.id ? undone : item)));
            setLibraryRefreshSignal((n) => n + 1);
            notify.info({ title: "Remoção desfeita" });
          },
        });
      } else if (plan.type === "embed_covers") {
        if (!engine.executeCoverBackfill) {
          throw new Error("Atualização de capas indisponível.");
        }
        const res = await engine.executeCoverBackfill(plan.details.plan_id);
        setLibraryRefreshSignal((n) => n + 1);
        const acts = await engine.listActivity().catch(() => null);
        if (acts) setActivity(acts);
        const parts: string[] = [
          res.updated === 1 ? "1 capa atualizada" : `${res.updated} capas atualizadas`,
        ];
        if (res.skipped_no_source.length > 0) {
          parts.push(`${res.skipped_no_source.length} sem fonte`);
        }
        if (res.failed.length > 0) {
          parts.push(res.failed.length === 1 ? "1 falha" : `${res.failed.length} falhas`);
        }
        summary = `Capas atualizadas · ${parts.join(" · ")}`;
        const activityId = res.activity_id ?? null;
        notify.success({
          title: "Capas atualizadas",
          description: parts.join(" · "),
          ...(activityId
            ? {
                retryLabel: "Desfazer",
                onRetry: async () => {
                  const undone = await engine.undoActivity(activityId);
                  setActivity((current) => {
                    const exists = current.some((item) => item.id === undone.id);
                    return exists
                      ? current.map((item) => (item.id === undone.id ? undone : item))
                      : [undone, ...current];
                  });
                  setLibraryRefreshSignal((n) => n + 1);
                  notify.info({ title: "Capas revertidas" });
                },
              }
            : {}),
        });
      } else if (plan.type === "remove_index") {
        await engine.removeTrackFromIndex(plan.track.id);
        removeTracksFromCache([plan.track.id]);
        setLibraryRefreshSignal((n) => n + 1);
        summary = `Removida do índice · ${plan.track.title}`;
        notify.success({
          title: "Removida do índice",
          description: plan.track.title,
        });
      } else if (plan.type === "bulk_edit") {
        const res = await engine.bulkUpdateTags(plan.bulkPlan);
        syncTracksEverywhere(res.updated);
        const failedFiles: Array<{ trackId: string; title?: string; path?: string; error: string }> =
          "failed_files" in res && Array.isArray(res.failed_files) ? res.failed_files : [];
        summary =
          failedFiles.length > 0
            ? `Tags atualizadas em ${res.updated.length} faixas (${failedFiles.length} falharam)`
            : `Tags atualizadas em ${res.updated.length} faixas`;
        if (res.updated.length > 0) {
          notify.success({
            title: "Tags atualizadas em lote",
            description: `${res.updated.length} faixas editadas.`,
            retryLabel: "Desfazer",
            onRetry: async () => {
              const ids = res.updated.map((t) => t.id);
              await engine.undoActivity(res.activityId);
              bumpCoverVersion(ids);
              if (engine.getTracksByIds && ids.length > 0) {
                const restored = await engine.getTracksByIds(ids).catch(() => []);
                if (restored.length > 0) {
                  syncTracksEverywhere(restored);
                } else {
                  setLibraryRefreshSignal((n) => n + 1);
                }
              } else {
                setLibraryRefreshSignal((n) => n + 1);
              }
              playbackEngine?.getQueue().then(setQueue).catch(() => {});
              notify.info({ title: "Edição em lote desfeita" });
            },
          });
        }
        if (failedFiles.length > 0) {
          const failedSummary = failedFiles
            .slice(0, 3)
            .map((f) => (f.title ? `${f.title}: ${f.error}` : f.error))
            .join(" · ");
          const extraCount = failedFiles.length > 3 ? ` (+${failedFiles.length - 3})` : "";
          notify.warning({
            title: `${failedFiles.length} arquivo(s) falharam ao gravar tags`,
            description: `${failedSummary}${extraCount}`,
          });
        }
      } else if (plan.type === "cancel_batch") {
        const updated = await engine.cancelBatch(plan.batchId);
        setDownloadJobs((current) => {
          const byId = new Map(updated.map((j) => [j.job_id, j]));
          return current.map((j) => byId.get(j.job_id) ?? j);
        });
        summary = `Lote cancelado · ${plan.title}`;
        notify.info({ title: "Lote cancelado", description: "Os downloads pendentes deste lote foram cancelados." });
      } else if (plan.type === "retry") {
        const job = await runWithMusicFolderGuard(`a repetição de ${plan.job.query}`, () =>
          engine.retryDownload(plan.job.job_id),
        );
        setDownloadJobs((current) =>
          [job, ...current.filter((item) => item.job_id !== job.job_id)]
            .sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a))
            .slice(0, 40),
        );
        summary = `Repetindo ${job.query}`;
        notify.success({
          title: "Na fila",
          description: `${job.query} · ${(job.format || "m4a").toUpperCase()}`,
        });
      } else {
        const targetReplace = plan.replaceTarget ?? replaceTarget ?? null;
        const job = await runWithMusicFolderGuard(
          targetReplace ? `substituir ${targetReplace.title}` : `o download de ${plan.result.title}`,
          () =>
            engine.startDownload({
              query: plan.result.title,
              source_url: plan.result.url,
              ...(plan.result.candidate_id || plan.result.id
                ? { candidate_id: plan.result.candidate_id ?? plan.result.id }
                : {}),
              title: plan.result.title,
              format: preferredFormat,
              chatId: activeChatIdRef.current,
              ...(targetReplace ? { replaceTrackId: targetReplace.trackId } : {}),
            }),
        );
        setDownloadJobs((current) =>
          [job, ...current.filter((item) => item.job_id !== job.job_id)].slice(0, 40),
        );
        if (job.status === "done" || String(job.status) === "completed") {
          setLibraryRefreshSignal((n) => n + 1);
        }
        if (targetReplace) {
          setReplaceTarget(null);
        }
        summary = targetReplace
          ? `Substituindo ${targetReplace.title} por ${plan.result.title}`
          : `Baixando ${plan.result.title}`;
        notify.success({
          title: "Na fila",
          description: `${job.query} · ${(job.format || "m4a").toUpperCase()}`,
        });
      }

      if ((plan.type === "download" || plan.type === "retry") && plan.messageId && plan.requestId) {
        const chosenPos =
          plan.type === "download"
            ? (messagesRef.current
                .find((m): m is AppChatMessage => m.id === plan.messageId && m.role === "app")
                ?.results?.findIndex((r) => r.id === plan.result.id) ?? 0)
            : 0;
        if (plan.type === "download" && activeChatIdRef.current) {
          await engine.recordCandidateSelected?.(activeChatIdRef.current, plan.result, Math.max(0, chosenPos), plan.messageId);
          void refreshChatEvents(activeChatIdRef.current);
        }
        updateAppMessage(plan.messageId, plan.requestId, (msg) => ({
          ...msg,
          status: "confirmed",
          collapsed: true,
          canReopen: false,
          summary,
          outcome: summary,
          chosenCandidateId: plan.type === "download" ? plan.result.id : msg.chosenCandidateId,
          results: plan.type === "download" ? msg.results : undefined,
          irrelevantResults: undefined,
        }));
      }
      setPlan(null);
    } catch (error) {
      if (!isFolderRecoveryCancelledError(error)) {
        reportFailure("Algo deu errado", error, () => void confirmPlan());
      }
    } finally {
      setBusy(false);
    }
  }

  function cancelActivePlan() {
    if (plan?.type === "clear_chat" || plan?.type === "clear_history") {
      setPlan(null);
      return;
    }
    const targetMsgId =
      albumPlan?.messageId ??
      trackBatchPlan?.messageId ??
      (plan && (plan.type === "download" || plan.type === "retry") ? plan.messageId : undefined);
    const targetReqId =
      albumPlan?.requestId ??
      trackBatchPlan?.requestId ??
      (plan && (plan.type === "download" || plan.type === "retry") ? plan.requestId : undefined);
    const targetMsg =
      targetMsgId && targetReqId
        ? messagesRef.current.find(
            (m): m is AppChatMessage =>
              m.id === targetMsgId && m.role === "app" && m.requestId === targetReqId,
          )
        : undefined;
    const preserveAlbumList = Boolean(
      albumPlan && ((targetMsg?.albumCandidates?.length ?? 0) > 0 || (targetMsg?.albumOtherCandidates?.length ?? 0) > 0),
    );
    if (targetMsgId && targetReqId && !preserveAlbumList) {
      updateAppMessage(targetMsgId, targetReqId, (msg) => ({
        ...msg,
        status: "cancelled",
        collapsed: true,
        canReopen: false,
        summary: "Plano cancelado",
        outcome: "Plano cancelado",
        results: undefined,
        albumCandidates: undefined,
        artistCandidates: undefined,
        artistFuzzyFallback: undefined,
      }));
    }
    setPlan(null);
    setAlbumPlan(null);
    setTrackBatchPlan(null);
    setTrackBatchArtistDraft("");
  }

  async function cancelDownloadJob(job: DownloadJob) {
    setJobActionId(job.job_id);
    try {
      const updated = await engine.cancelDownload(job.job_id);
      setDownloadJobs((current) =>
        [updated, ...current.filter((item) => item.job_id !== updated.job_id)]
          .sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a))
          .slice(0, 40),
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes("Job não encontrado") || msg.includes("not found")) {
        setDownloadJobs((current) => current.filter((item) => item.job_id !== job.job_id));
      } else {
        reportFailure("Não foi possível cancelar o download", error, () => void cancelDownloadJob(job));
      }
    } finally {
      setJobActionId(null);
    }
  }

  async function copyText(label: string, text: string, id: string, setter: (value: string | null) => void) {
    if (!text || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(text);
      setter(id);
      window.setTimeout(() => setter(null), 1800);
    } catch {
      reportFailure(`Não foi possível copiar ${label}`, new Error("Área de transferência indisponível"));
    }
  }

  async function retrySingleDownloadJob(job: DownloadJob) {
    setJobActionId(job.job_id);
    setDownloadJobs((current) =>
      current.map((item) =>
        item.job_id === job.job_id
          ? {
              ...item,
              status: "queued" as const,
              stage: "queued" as const,
              progress: 0,
              progress_pct: 0,
              error: null,
              error_message: null,
              errorMessage: null,
            }
          : item,
      ),
    );
    try {
      const updated = await runWithMusicFolderGuard(`a repetição de ${job.query}`, () =>
        engine.retryJob(job.job_id),
      );
      if (updated) {
        setDownloadJobs((current) =>
          [updated, ...current.filter((item) => item.job_id !== updated.job_id)]
            .sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a))
            .slice(0, 40),
        );
      }
      notify.success({
        title: "Na fila",
        description: `${job.query} · ${(job.format || "m4a").toUpperCase()}`,
      });
    } catch (error) {
      if (isFolderRecoveryCancelledError(error)) {
        setDownloadJobs((current) =>
          current.map((item) => (item.job_id === job.job_id ? job : item)),
        );
      } else {
        reportFailure("Não foi possível tentar o download novamente", error, () => void retrySingleDownloadJob(job));
      }
    } finally {
      setJobActionId((current) => (current === job.job_id ? null : current));
    }
  }

  useEffect(() => {
    return registerOnlineAutoRetry(
      () => downloadJobsRef.current,
      async (jobId) => {
        const updated = await runWithMusicFolderGuardRef.current("a retomada automática do download", () =>
          engine.retryJob(jobId),
        );
        if (updated) {
          setDownloadJobs((current) =>
            [updated, ...current.filter((item) => item.job_id !== updated.job_id)]
              .sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a))
              .slice(0, 40),
          );
        }
        return updated;
      },
    );
  }, [engine]);

  async function retryAllFailedDownloads() {
    setBusy(true);
    try {
      const updated = await runWithMusicFolderGuard("tentar novamente as falhas", () =>
        engine.retryAllFailedDownloads
          ? engine.retryAllFailedDownloads()
          : (async () => {
              const targets = downloadJobsRef.current.filter((j) =>
                ["failed", "error", "interrupted"].includes(j.status),
              );
              const results: DownloadJob[] = [];
              for (const target of targets) {
                results.push(await engine.retryJob(target.job_id));
              }
              return results;
            })(),
      );
      if (updated.length > 0) {
        setDownloadJobs((current) => {
          const byId = new Map(updated.map((j) => [j.job_id, j]));
          return [
            ...updated,
            ...current.filter((j) => !byId.has(j.job_id)),
          ].sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a));
        });
        notify.success({
          title: "Falhas reenfileiradas",
          description: `${updated.length} ${updated.length === 1 ? "faixa" : "faixas"} na fila (máximo 3 simultâneas).`,
        });
      }
    } catch (error) {
      if (!isFolderRecoveryCancelledError(error)) {
        reportFailure(
          "Não foi possível repetir as falhas",
          error,
          () => void retryAllFailedDownloads(),
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function retryBatchJobs(batchId: string, messageId?: string) {
    if (messageId) {
      updateAppMessageById(messageId, (msg) => ({
        ...msg,
        text: "Tentando novamente...",
        batchOutcome: msg.batchOutcome ? { ...msg.batchOutcome, status: "running" } : msg.batchOutcome,
      }));
    }
    setBusy(true);
    try {
      const updated = await runWithMusicFolderGuard("a repetição das falhas", () =>
        engine.retryFailed(batchId),
      );
      setDownloadJobs((current) => {
        const updatedIds = new Set(updated.map((j) => j.job_id));
        return [...updated, ...current.filter((j) => !updatedIds.has(j.job_id))]
          .sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a))
          .slice(0, 40);
      });
      notify.success({
        title: "Faixas reenfileiradas",
        description: `${updated.length} ${updated.length === 1 ? "item" : "itens"} em fila.`,
      });
    } catch (error) {
      if (!isFolderRecoveryCancelledError(error)) {
        reportFailure("Não foi possível repetir as falhas", error, () => void retryBatchJobs(batchId, messageId));
      }
    } finally {
      setBusy(false);
    }
  }

  async function skipBatchJobs(batchId: string, jobIds: string[], messageId?: string) {
    setBusy(true);
    try {
      const skippedList = await Promise.all(jobIds.map((id) => engine.skipJob(id)));
      setDownloadJobs((current) => {
        const byId = new Map(skippedList.map((j) => [j.job_id, j]));
        return current.map((j) => byId.get(j.job_id) ?? j);
      });
      if (messageId) {
        updateAppMessageById(messageId, (msg) => ({
          ...msg,
          batchOutcome: msg.batchOutcome
            ? { ...msg.batchOutcome, failed: 0, failedJobs: [], skipped: msg.batchOutcome.skipped + skippedList.length }
            : msg.batchOutcome,
        }));
      }
    } catch (error) {
      reportFailure("Não foi possível ignorar as faixas", error, () => void skipBatchJobs(batchId, jobIds, messageId));
    } finally {
      setBusy(false);
    }
  }

  async function handleResolveReview(jobId: string, action: ReviewAction) {
    if (!engine.resolveReview) return;
    setResolvingReviewJobIds((prev) => {
      if (prev.has(jobId)) return prev;
      const next = new Set(prev);
      next.add(jobId);
      return next;
    });
    try {
      const updated = await engine.resolveReview(jobId, action);
      setDownloadJobs((current) =>
        [updated, ...current.filter((item) => item.job_id !== updated.job_id)]
          .sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a))
          .slice(0, 40),
      );
      if (activeChatIdRef.current) {
        void refreshChatEvents(activeChatIdRef.current);
      }
      if (action.type === "keep_existing") {
        notify.info({ title: "Mantida a faixa da biblioteca", description: updated.query });
      } else if (action.type === "skip") {
        notify.info({ title: "Faixa ignorada", description: updated.query });
      } else if (action.type === "none_of_these") {
        notify.info({ title: "Novas opções carregadas", description: updated.query });
      } else if (updated.status === "needs_review") {
        notify.info({ title: "Opções atualizadas", description: updated.query });
      } else {
        notify.success({ title: "Na fila", description: updated.query });
      }
    } catch (error) {
      reportFailure("Não foi possível resolver a revisão", error, () => void handleResolveReview(jobId, action));
    } finally {
      setResolvingReviewJobIds((prev) => {
        if (!prev.has(jobId)) return prev;
        const next = new Set(prev);
        next.delete(jobId);
        return next;
      });
    }
  }

  async function handleGoToChatMessage(
    chatId: string | null | undefined,
    batchId: string | null | undefined,
    jobId: string,
  ) {
    setDownloadsDrawerOpen(false);
    if (pageRef.current !== "chat") {
      setPage("chat");
    }
    if (chatId && chatId !== activeChatIdRef.current) {
      await openExistingChat(chatId);
    }
    const scrollTarget = () => {
      const selectors = batchId
        ? [`[data-testid="batch-outcome-${batchId}"]`, `[data-testid="review-job-${jobId}"]`]
        : [`[data-testid="review-job-${jobId}"]`, `[data-review-job-id="${jobId}"]`];
      for (const selector of selectors) {
        const el = document.querySelector<HTMLElement>(selector);
        if (el && typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          return true;
        }
      }
      return false;
    };
    if (!scrollTarget()) {
      window.setTimeout(() => {
        scrollTarget();
      }, 40);
    }
  }

  async function clearDownloadLogs() {
    setBusy(true);
    try {
      await engine.clearDownloadLogs();
      setDownloadJobs((current) =>
        current.filter(
          (item) =>
            !["done", "error", "failed", "interrupted", "needs_review", "canceled", "skipped"].includes(
              item.status,
            ),
        ),
      );
    } catch (error) {
      reportFailure("Não foi possível limpar os logs de download", error, () => void clearDownloadLogs());
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!menuOpen) {
      if (menuWasOpenRef.current) {
        menuWasOpenRef.current = false;
        menuButtonRef.current?.focus();
      }
      return;
    }
    menuWasOpenRef.current = true;
    document.querySelector<HTMLButtonElement>("#primary-navigation button")?.focus();
    const handleMenuKeys = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMenuOpen(false);
        return;
      }
      if (event.key !== "Tab" || !sidebarRef.current) return;
      const focusable = [...sidebarRef.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)')];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && (document.activeElement === first || !sidebarRef.current.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !sidebarRef.current.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleMenuKeys);
    return () => window.removeEventListener("keydown", handleMenuKeys);
  }, [menuOpen]);

  useEffect(() => {
    if (!plan) return;
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    dialogTitleRef.current?.focus();
    const handleDialogKeys = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelActivePlan();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>("button:not(:disabled)")];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          document.activeElement === dialogRef.current ||
          document.activeElement === dialogTitleRef.current)
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last ||
          document.activeElement === dialogRef.current ||
          document.activeElement === dialogTitleRef.current)
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleDialogKeys);
    return () => {
      window.removeEventListener("keydown", handleDialogKeys);
      returnFocusRef.current?.focus();
    };
  }, [plan]);

  function applyCommandToSelection(
    allPositions: number[],
    currentSelected: number[],
    manualPositions: Record<number, boolean>,
    patch: { include?: number[] | null; exclude?: number[] | null; range?: [number, number] | null; count?: number | null },
  ): number[] {
    const selectedSet = new Set(currentSelected);
    const sorted = [...allPositions].sort((a, b) => a - b);
    if (patch.range && patch.range.length === 2) {
      const [start, end] = patch.range;
      for (const pos of sorted) {
        if (manualPositions[pos]) continue;
        if (pos >= start && pos <= end) selectedSet.add(pos);
        else selectedSet.delete(pos);
      }
    } else if (typeof patch.count === "number" && patch.count > 0) {
      const allowed = new Set(sorted.slice(0, patch.count));
      for (const pos of sorted) {
        if (manualPositions[pos]) continue;
        if (allowed.has(pos)) selectedSet.add(pos);
        else selectedSet.delete(pos);
      }
    }
    if (patch.include?.length) {
      for (const pos of patch.include) {
        if (!manualPositions[pos] && sorted.includes(pos)) selectedSet.add(pos);
      }
    }
    if (patch.exclude?.length) {
      for (const pos of patch.exclude) {
        if (!manualPositions[pos]) selectedSet.delete(pos);
      }
    }
    return sorted.filter((pos) => selectedSet.has(pos));
  }

  async function openAlbumPlan(
    candidate: AlbumCandidate & { release_group_id?: string },
    opts?: {
      messageId?: string;
      requestId?: string;
      releaseId?: string;
      include?: number[];
      exclude?: number[];
      range?: [number, number];
      inferredSlots?: string[];
      proposalSource?: "mode" | "rules" | "llm" | "default";
      albumOverride?: string;
      artistOverride?: string;
      signal?: AbortSignal;
    },
  ) {
    const releaseGroupId = (candidate.id || candidate.release_group_id || "").trim();
    const effectiveTitle = (opts?.albumOverride ?? candidate.title ?? "").trim();
    const effectiveArtist = (opts?.artistOverride ?? candidate.artist ?? "").trim();
    const normalizedCandidate: AlbumCandidate = {
      ...candidate,
      id: releaseGroupId,
      title: effectiveTitle || candidate.title,
      artist: effectiveArtist || candidate.artist,
    };
    const failureContext: Record<string, unknown> = {
      album: effectiveTitle || undefined,
      artist: effectiveArtist || undefined,
      release_group_id: releaseGroupId || undefined,
      release_id: opts?.releaseId || undefined,
    };

    const ownsTiming = opts?.messageId && opts.requestId
      ? beginActionTiming(opts.messageId, opts.requestId)
      : false;
    setBusy(true);
    try {
      if (!releaseGroupId && !opts?.releaseId) {
        throw new Error("Álbum sem identificador do MusicBrainz para planejar.");
      }
      const tracksPromise = (() => {
        const startedAt = performance.now();
        return engine.getAlbumTracks(releaseGroupId, opts?.releaseId, false, opts?.signal).then((result) => {
          if (opts?.messageId && opts.requestId && !isStaleTurn(opts.requestId, opts.signal)) {
            recordActionStep(opts.messageId, opts.requestId, {
              key: "catalog",
              label: "Consultei as edições e faixas",
              detail: `${result.editions.length} ${result.editions.length === 1 ? "edição" : "edições"}`,
              durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
            });
          }
          return result;
        });
      })();
      const planPromise = (() => {
        const startedAt = performance.now();
        return engine.planAlbum({
          release_group_id: releaseGroupId,
          release_id: opts?.releaseId,
          title: effectiveTitle,
          artist: effectiveArtist,
          year: candidate.year ?? null,
          include: opts?.include,
          exclude: opts?.exclude,
          range: opts?.range,
          audio_format: preferredFormat,
        } as Parameters<typeof engine.planAlbum>[0]).then((result) => {
          if (opts?.messageId && opts.requestId && !isStaleTurn(opts.requestId, opts.signal)) {
            recordActionStep(opts.messageId, opts.requestId, {
              key: "plan",
              label: "Montei um plano",
              detail: `${result.total_count} ${result.total_count === 1 ? "faixa" : "faixas"}`,
              durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
            });
          }
          return result;
        });
      })();

      const [tracksSettled, planSettled] = await Promise.allSettled([tracksPromise, planPromise]);
      if (opts?.requestId ? isStaleTurn(opts.requestId, opts.signal) : Boolean(opts?.signal?.aborted)) {
        return;
      }
      if (planSettled.status === "rejected") {
        throw planSettled.reason;
      }
      const planRes = planSettled.value;
      const planEditions = (planRes as AlbumPlanResponse & { editions?: AlbumEdition[] }).editions ?? [];
      const tracksEditions = tracksSettled.status === "fulfilled" ? tracksSettled.value.editions : [];
      const editions = tracksEditions.length > 0 ? tracksEditions : planEditions;
      const includeSet = opts?.include && opts.include.length > 0 ? new Set(opts.include) : null;
      const selectedPositions = planRes.tracks
        .filter((t) => {
          if (t.in_library) return false;
          if (includeSet) return includeSet.has(t.position);
          return t.selected !== false;
        })
        .map((t) => t.position);

      if (opts?.messageId && opts?.requestId) {
        updateAppMessage(opts.messageId, opts.requestId, (msg) => ({
          ...msg,
          loading: false,
          planKind: "album",
          planTitle: planRes.title,
          sources: appendChatSource(msg.sources, {
            id: "musicbrainz-album-tracks",
            provider: "musicbrainz",
            label: `Faixas de “${planRes.title}”`,
            detail: `${planRes.total_count} ${planRes.total_count === 1 ? "faixa" : "faixas"}`,
          }),
          summary: msg.collapsed ? `Plano pendente · ${planRes.title}` : msg.summary,
          canReopen: true,
        }));
        // Only pop the modal if this turn is still the active (non-collapsed) latest turn
        const currentTurn = messagesRef.current.find((m) => m.id === opts.messageId);
        if (currentTurn && currentTurn.role === "app" && (currentTurn.collapsed || currentTurn.requestId !== opts.requestId)) {
          return;
        }
      }
      setAlbumPlan({
        mode: "album",
        messageId: opts?.messageId,
        requestId: opts?.requestId,
        plan: planRes,
        editions,
        inferredSlots: opts?.inferredSlots ?? [],
        proposalSource: opts?.proposalSource,
        selectedPositions,
        manualPositions: {},
      });
    } catch (error) {
      if (
        isAbortError(error) ||
        (opts?.requestId ? isStaleTurn(opts.requestId, opts.signal) : Boolean(opts?.signal?.aborted))
      ) {
        return;
      }
      const messageText = error instanceof Error ? error.message : "Não foi possível carregar o álbum.";
      if (opts?.messageId && opts?.requestId) {
        updateAppMessage(opts.messageId, opts.requestId, (msg) => ({
          ...msg,
          loading: false,
          status: "failed",
          errorMessage: messageText,
        }));
      }
      reportFailure(
        "Não foi possível carregar o álbum",
        error,
        () => void openAlbumPlan(normalizedCandidate, opts),
        failureContext,
      );
    } finally {
      setBusy(false);
      if (ownsTiming && opts?.messageId && opts.requestId) finishActionTiming(opts.messageId, opts.requestId);
    }
  }

  async function openLatestPlan(
    artist: ArtistCandidate,
    kind: "tracks" | "albums",
    count: number,
    inferredSlots: string[] = [],
    proposalSource?: "mode" | "rules" | "llm" | "default",
    turnBinding?: { messageId: string; requestId: string; signal?: AbortSignal },
  ) {
    const ownsTiming = turnBinding
      ? beginActionTiming(turnBinding.messageId, turnBinding.requestId)
      : false;
    const isStale = () =>
      turnBinding ? isStaleTurn(turnBinding.requestId, turnBinding.signal) : false;
    setBusy(true);
    try {
      const catalogStartedAt = performance.now();
      const latest = await engine.getArtistLatest(artist.id, count, kind, false, false, turnBinding?.signal);
      if (isStale()) return;
      const latestIsAlbums = kind === "albums" || latest.kind === "albums";
      const latestResultCount = latestIsAlbums ? latest.albums?.length ?? 0 : latest.tracks.length;
      if (turnBinding) {
        recordActionStep(turnBinding.messageId, turnBinding.requestId, {
          key: "catalog",
          label: "Consultei o catálogo de lançamentos",
          detail: `${latestResultCount} ${latestIsAlbums
            ? latestResultCount === 1 ? "álbum" : "álbuns"
            : latestResultCount === 1 ? "faixa" : "faixas"}`,
          durationMs: Math.max(0, Math.round(performance.now() - catalogStartedAt)),
        });
      }
      if (kind === "albums" || latest.kind === "albums") {
        if (turnBinding) {
          updateAppMessage(turnBinding.messageId, turnBinding.requestId, (msg) => ({
            ...msg,
            mode: "album",
            albumCandidates: latest.albums ?? [],
            albumOtherCandidates: [],
            albumArtists: [],
            artistCandidates: undefined,
            artistFuzzyFallback: undefined,
            normalizedQuery: latest.artist.name,
            command: `Últimos álbuns de “${latest.artist.name}”`,
            pendingLatestChoice: null,
            loading: false,
            sources: appendChatSource(msg.sources, {
              id: "musicbrainz-artist-latest",
              provider: "musicbrainz",
              label: `Lançamentos de ${latest.artist.name}`,
              detail: `${latest.albums?.length ?? 0} ${(latest.albums?.length ?? 0) === 1 ? "álbum" : "álbuns"}`,
            }),
            canReopen: true,
          }));
        }
        return;
      }
      const planStartedAt = performance.now();
      const planRes = await engine.planAlbum({
        artist: latest.artist.name,
        title: latest.title,
        tracks: latest.tracks,
        audio_format: preferredFormat,
      });
      if (isStale()) return;
      if (turnBinding) {
        recordActionStep(turnBinding.messageId, turnBinding.requestId, {
          key: "plan",
          label: "Montei um plano",
          detail: `${planRes.total_count} ${planRes.total_count === 1 ? "faixa" : "faixas"}`,
          durationMs: Math.max(0, Math.round(performance.now() - planStartedAt)),
        });
        updateAppMessage(turnBinding.messageId, turnBinding.requestId, (msg) => ({
          ...msg,
          loading: false,
          artistCandidates: undefined,
          artistFuzzyFallback: undefined,
          planKind: "latest",
          planTitle: planRes.title,
          sources: appendChatSource(msg.sources, {
            id: "musicbrainz-artist-latest",
            provider: "musicbrainz",
            label: `Lançamentos de ${latest.artist.name}`,
            detail: `${latest.tracks.length} ${latest.tracks.length === 1 ? "faixa" : "faixas"}`,
          }),
          summary: msg.collapsed ? `Plano pendente · ${planRes.title}` : msg.summary,
          canReopen: true,
        }));
        const currentTurn = messagesRef.current.find((m) => m.id === turnBinding.messageId);
        if (currentTurn && currentTurn.role === "app" && (currentTurn.collapsed || currentTurn.requestId !== turnBinding.requestId)) {
          return;
        }
      }
      setAlbumPlan({
        mode: "latest",
        messageId: turnBinding?.messageId,
        requestId: turnBinding?.requestId,
        plan: planRes,
        editions: [],
        inferredSlots,
        proposalSource,
        selectedPositions: planRes.tracks.filter((t) => !t.in_library && t.selected !== false).map((t) => t.position),
        manualPositions: {},
        artistInfo: latest.artist,
        latestKind: latest.kind,
        latestCount: latest.count,
        catalogNote: latest.catalog_note || undefined,
        youtubeFallbackQuery: latest.youtube_fallback_query || undefined,
      });
    } catch (error) {
      if (isAbortError(error) || isStale()) return;
      if (turnBinding) {
        updateAppMessage(turnBinding.messageId, turnBinding.requestId, (msg) => ({
          ...msg,
          loading: false,
          status: "failed",
          errorMessage: error instanceof Error ? error.message : "Não foi possível buscar os últimos lançamentos.",
        }));
      }
      reportFailure(
        "Não foi possível buscar os últimos lançamentos",
        error,
        () => void openLatestPlan(artist, kind, count, inferredSlots, proposalSource, turnBinding),
      );
    } finally {
      setBusy(false);
      if (ownsTiming && turnBinding) finishActionTiming(turnBinding.messageId, turnBinding.requestId);
    }
  }

  async function runTrackBatchFlowForMessage(
    appMsgId: string,
    requestId: string,
    tracks: string[],
    signal?: AbortSignal,
    meta?: { sharedArtist?: string | null; artistInferred?: boolean },
  ) {
    const ownsTiming = beginActionTiming(appMsgId, requestId);
    if (engineMode === "api" && connectionRef.current !== "connected") {
      if (isStaleTurn(requestId, signal)) return;
      updateAppMessage(appMsgId, requestId, (msg) => ({
        ...msg,
        loading: false,
        status: "failed",
        errorMessage: "Busca indisponível: conecte a API local ou escolha a demonstração em Configurações.",
      }));
      if (ownsTiming) finishActionTiming(appMsgId, requestId);
      return;
    }

    if (!engine.planTrackBatch) {
      await runTrackSearchForMessage(appMsgId, requestId, tracks.join(" "), { signal });
      if (ownsTiming) finishActionTiming(appMsgId, requestId);
      return;
    }

    setBusy(true);
    try {
      const planStartedAt = performance.now();
      const planRes = await engine.planTrackBatch({
        queries: tracks,
        audio_format: preferredFormat,
      });
      if (isStaleTurn(requestId, signal)) return;
      recordActionStep(appMsgId, requestId, {
        key: "plan",
        label: "Montei um plano",
        detail: `${planRes.items.length} ${planRes.items.length === 1 ? "faixa" : "faixas"}`,
        durationMs: Math.max(0, Math.round(performance.now() - planStartedAt)),
      });

      updateAppMessage(appMsgId, requestId, (msg) => ({
        ...msg,
        loading: false,
        normalizedQuery: tracks.join(", "),
        command: `Planejar ${planRes.items.length} ${planRes.items.length === 1 ? "faixa" : "faixas"}`,
        planKind: "album",
        planTitle: planRes.title,
        sources: appendChatSource(msg.sources, {
          id: "youtube-track-batch",
          provider: "youtube",
          label: `Plano de faixas (${planRes.items.length})`,
          detail: "Preparado para busca de áudio",
        }),
        summary: msg.collapsed ? `Plano pendente · ${planRes.title}` : msg.summary,
        canReopen: true,
      }));

      const currentTurn = messagesRef.current.find((m) => m.id === appMsgId);
      if (currentTurn && currentTurn.role === "app" && (currentTurn.collapsed || currentTurn.requestId !== requestId)) {
        return;
      }

      const sharedArtist = meta?.sharedArtist?.trim() || undefined;
      const artistInferred = Boolean(meta?.artistInferred);
      setTrackBatchArtistDraft(sharedArtist ?? "");
      setTrackBatchPlan({
        messageId: appMsgId,
        requestId,
        plan: planRes,
        selectedPositions: planRes.items.filter((it) => it.selected !== false).map((it) => it.position),
        sharedArtist,
        artistInferred,
      });
    } catch (error) {
      if (isAbortError(error) || isStaleTurn(requestId, signal)) return;
      const msgText = error instanceof Error ? error.message : "Não foi possível montar o plano das faixas.";
      updateAppMessage(appMsgId, requestId, (msg) => ({
        ...msg,
        loading: false,
        status: "failed",
        errorMessage: msgText,
      }));
      reportFailure("Não foi possível planejar as faixas", error, () => {
        abortAllInFlight();
        const nextReqId = makeId("req");
        const ctrl = new AbortController();
        inFlightControllersRef.current.set(nextReqId, ctrl);
        activeTurnRequestIdRef.current = nextReqId;
        updateAppMessageById(appMsgId, (m) => ({
          ...m,
          requestId: nextReqId,
          loading: true,
          status: "pending",
          errorMessage: undefined,
        }));
        void runTrackBatchFlowForMessage(appMsgId, nextReqId, tracks, ctrl.signal, meta).finally(() => {
          inFlightControllersRef.current.delete(nextReqId);
        });
      });
    } finally {
      setBusy(false);
      if (ownsTiming) finishActionTiming(appMsgId, requestId);
    }
  }

  async function applySharedArtistToTrackBatch() {
    if (!trackBatchPlan || !engine.planTrackBatch) return;
    const nextArtist = trackBatchArtistDraft.trim();
    if (!nextArtist) return;

    const priorArtist = trackBatchPlan.sharedArtist;
    const unselected = new Set(
      trackBatchPlan.plan.items
        .filter((it) => !trackBatchPlan.selectedPositions.includes(it.position))
        .map((it) => it.position),
    );
    const nextQueries = trackBatchPlan.plan.items.map((item) =>
      rewriteTrackBatchQueryWithArtist(item, nextArtist, priorArtist),
    );

    setBusy(true);
    try {
      const planRes = await engine.planTrackBatch({
        queries: nextQueries,
        audio_format: preferredFormat,
      });
      const nextSelected = planRes.items
        .filter((it) => !unselected.has(it.position) && it.selected !== false)
        .map((it) => it.position);
      setTrackBatchPlan((current) =>
        current
          ? {
              ...current,
              plan: planRes,
              selectedPositions: nextSelected,
              sharedArtist: nextArtist,
              artistInferred: false,
            }
          : null,
      );
      setTrackBatchArtistDraft(nextArtist);
      if (trackBatchPlan.messageId && trackBatchPlan.requestId) {
        updateAppMessage(trackBatchPlan.messageId, trackBatchPlan.requestId, (msg) => ({
          ...msg,
          normalizedQuery: nextQueries.join(", "),
        }));
      }
    } catch (error) {
      reportFailure("Não foi possível atualizar o artista das faixas", error);
    } finally {
      setBusy(false);
    }
  }

  async function runTrackSearchForMessage(
    appMsgId: string,
    requestId: string,
    normalizedQuery: string,
    opts?: { refresh?: boolean; signal?: AbortSignal; searchBaseQuery?: string; refinementSuffix?: string; limit?: number; skipRelevanceFilter?: boolean },
  ) {
    const ownsTiming = beginActionTiming(appMsgId, requestId);
    if (engineMode === "api" && connectionRef.current !== "connected") {
      if (isStaleTurn(requestId, opts?.signal)) return;
      updateAppMessage(appMsgId, requestId, (msg) => ({
        ...msg,
        loading: false,
        status: "failed",
        errorMessage: "Busca indisponível: conecte a API local ou escolha a demonstração em Configurações.",
      }));
      if (ownsTiming) finishActionTiming(appMsgId, requestId);
      return;
    }

    try {
      const effectiveQuery = applyChatContextToQuery(normalizedQuery, chatContextRef.current);
      if (!activeChatIdRef.current && creatingChatPromiseRef.current) {
        await creatingChatPromiseRef.current;
        if (isStaleTurn(requestId, opts?.signal)) return;
      }
      const catalogStartedAt = performance.now();
      let timeoutId: number | undefined;
      const found = await Promise.race([
        engine.search(effectiveQuery, opts?.limit ?? 3, opts?.signal, opts?.refresh, activeChatIdRef.current),
        new Promise<never>((_, reject) => {
          timeoutId = window.setTimeout(() => {
            reject(new Error("A busca demorou demais (tempo limite de 25 s). Tente de novo."));
          }, 25_000);
        }),
      ]).finally(() => {
        if (timeoutId !== undefined) window.clearTimeout(timeoutId);
      });
      if (isStaleTurn(requestId, opts?.signal)) return;
      recordActionStep(appMsgId, requestId, {
        key: "catalog",
        label: "Consultei o catálogo de faixas",
        detail: `${found.length} ${found.length === 1 ? "resultado" : "resultados"}`,
        durationMs: Math.max(0, Math.round(performance.now() - catalogStartedAt)),
      });
      const libraryStartedAt = performance.now();
      const libraryMatchCount = found.filter((item) => item.similar_in_library).length;
      recordActionStep(appMsgId, requestId, {
        key: "library",
        label: "Comparei com a biblioteca",
        detail: `${libraryMatchCount} ${libraryMatchCount === 1 ? "resultado tem" : "resultados têm"} correspondência parecida`,
        durationMs: Math.max(0, Math.round(performance.now() - libraryStartedAt)),
      });
      if (activeChatIdRef.current) void refreshChatEvents(activeChatIdRef.current);
      const { relevant, irrelevant } = opts?.skipRelevanceFilter
        ? { relevant: found, irrelevant: [] as SearchResult[] }
        : filterRelevantResults(effectiveQuery, found, relevanceThreshold);
      const realCount = relevant.length;
      const totalFound = found.length;
      const cmd = `Buscar ${realCount} ${realCount === 1 ? "resultado" : "resultados"} para “${effectiveQuery}”`;

      updateAppMessage(appMsgId, requestId, (msg) => ({
        ...msg,
        loading: false,
        status: "pending",
        normalizedQuery: effectiveQuery,
        planMeta: {
          ...msg.planMeta,
          searchBaseQuery: opts?.searchBaseQuery ?? normalizedQuery,
          searchRefinementSuffix: opts?.refinementSuffix ?? "",
        },
        command: cmd,
        results: relevant,
        irrelevantResults: irrelevant,
        showAnyway: false,
        canReopen: true,
        sources: appendChatSource(msg.sources, {
          id: "youtube-search",
          provider: "youtube",
          label: `Busca de faixas para “${effectiveQuery}”`,
          detail:
            totalFound === 0
              ? "Nenhum resultado"
              : `${totalFound} ${totalFound === 1 ? "opção" : "opções"}`,
        }),
        summary: msg.collapsed
          ? `${realCount} ${realCount === 1 ? "resultado" : "resultados"} para “${effectiveQuery}”`
          : msg.summary,
      }));
    } catch (error) {
      if (isAbortError(error) || isStaleTurn(requestId, opts?.signal)) return;
      const msgText = extractErrorMessage(error, "A busca falhou.");
      updateAppMessage(appMsgId, requestId, (msg) => ({
        ...msg,
        loading: false,
        status: "failed",
        errorMessage: msgText,
      }));
      reportFailure("A busca falhou", error, () => {
        abortAllInFlight();
        const nextReqId = makeId("req");
        const ctrl = new AbortController();
        inFlightControllersRef.current.set(nextReqId, ctrl);
        activeTurnRequestIdRef.current = nextReqId;
        updateAppMessageById(appMsgId, (m) => ({ ...m, requestId: nextReqId, loading: true, status: "pending", errorMessage: undefined }));
        void runTrackSearchForMessage(appMsgId, nextReqId, normalizedQuery, {
          refresh: true,
          signal: ctrl.signal,
          searchBaseQuery: opts?.searchBaseQuery,
          refinementSuffix: opts?.refinementSuffix,
        }).finally(() => {
          inFlightControllersRef.current.delete(nextReqId);
        });
      });
    }
    finally {
      if (ownsTiming) finishActionTiming(appMsgId, requestId);
      setBusy(false);
    }
  }

  async function runAlbumFlowForMessage(
    appMsgId: string,
    requestId: string,
    albumText: string,
    artistText?: string,
    slotOverrides?: {
      exclude?: number[];
      include?: number[];
      range?: [number, number];
      inferred?: string[];
      diagId?: string;
      source?: "mode" | "rules" | "llm" | "default";
      refresh?: boolean;
      signal?: AbortSignal;
    },
  ) {
    const ownsTiming = beginActionTiming(appMsgId, requestId);
    try {
      const effectiveArtist = artistText?.trim() || undefined;
      const catalogStartedAt = performance.now();
      const res = await engine.searchAlbums(
        albumText.trim(),
        effectiveArtist,
        Boolean(slotOverrides?.refresh),
        false,
        5,
        slotOverrides?.signal,
      );
      if (isStaleTurn(requestId, slotOverrides?.signal)) return;
      const catalogMatches = res.candidates.length + (res.other_candidates?.length ?? 0);
      recordActionStep(appMsgId, requestId, {
        key: "catalog",
        label: "Consultei o catálogo de álbuns",
        detail: `${catalogMatches} ${catalogMatches === 1 ? "resultado" : "resultados"}`,
        durationMs: Math.max(0, Math.round(performance.now() - catalogStartedAt)),
      });
      const primary = res.candidates.slice(0, 5);
      const other = res.other_candidates ?? [];
      const cleanAlbum = res.query.album || albumText.trim();
      const totalMatches = primary.length + other.length;

      if (primary.length === 1 && other.length === 0 && res.can_auto_pick !== false) {
        updateAppMessage(appMsgId, requestId, (msg) => ({
          ...msg,
          normalizedQuery: cleanAlbum,
          command: `Buscar álbum “${cleanAlbum}” (1 candidato)`,
          albumCandidates: primary,
          albumOtherCandidates: [],
          albumArtists: res.artists,
          intentSlotsHint: slotOverrides,
          planTitle: primary[0].title,
          sources: appendChatSource(msg.sources, {
            id: "musicbrainz-album-search",
            provider: "musicbrainz",
            label: `Catálogo de álbuns para “${cleanAlbum}”`,
            detail: "1 álbum",
          }),
          canReopen: true,
        }));
        await openAlbumPlan(primary[0], {
          messageId: appMsgId,
          requestId,
          exclude: slotOverrides?.exclude,
          include: slotOverrides?.include,
          range: slotOverrides?.range,
          inferredSlots: slotOverrides?.inferred,
          proposalSource: slotOverrides?.source,
          signal: slotOverrides?.signal,
        });
        return;
      }

      const timeoutOrPartialNotice = res.timed_out
        ? "A busca no MusicBrainz expirou. Exibindo resultados parciais — tente novamente ou refine o nome."
        : res.partial
          ? "Resultados parciais do MusicBrainz (algumas consultas não concluíram). Tente novamente se necessário."
          : undefined;

      if (timeoutOrPartialNotice) {
        notify.warning({
          title: res.timed_out ? "Busca demorou mais que o esperado" : "Resultados parciais",
          description: timeoutOrPartialNotice,
        });
      }

      updateAppMessage(appMsgId, requestId, (msg) => ({
        ...msg,
        loading: false,
        normalizedQuery: cleanAlbum,
        command: `Buscar álbum “${cleanAlbum}” (${primary.length} ${primary.length === 1 ? "candidato" : "candidatos"})`,
        albumCandidates: primary,
        albumOtherCandidates: other,
        albumArtists: res.artists,
        showOtherTypes: false,
        intentSlotsHint: slotOverrides,
        suggestedQuery: res.suggested_query ?? undefined,
        ...(timeoutOrPartialNotice ? { errorMessage: timeoutOrPartialNotice } : {}),
        sources: appendChatSource(msg.sources, {
          id: "musicbrainz-album-search",
          provider: "musicbrainz",
          label: `Catálogo de álbuns para “${cleanAlbum}”`,
          detail:
            timeoutOrPartialNotice ??
            (totalMatches === 0
              ? "Nenhum álbum encontrado"
              : `${totalMatches} ${totalMatches === 1 ? "álbum" : "álbuns"}`),
        }),
        canReopen: primary.length > 0 || other.length > 0,
        summary: msg.collapsed
          ? `${primary.length} álbuns para “${cleanAlbum}”`
          : msg.summary,
      }));
    } catch (error) {
      if (isAbortError(error) || isStaleTurn(requestId, slotOverrides?.signal)) return;
      const rawDetail = error instanceof Error ? error.message : "Não foi possível consultar o MusicBrainz.";
      updateAppMessage(appMsgId, requestId, (msg) => ({
        ...msg,
        loading: false,
        status: "failed",
        errorMessage: /failed to fetch|networkerror|load failed/i.test(rawDetail)
          ? "Serviço local indisponível. Tente de novo."
          : rawDetail,
      }));
      reportFailure("Falha ao buscar álbum", error);
    } finally {
      if (ownsTiming) finishActionTiming(appMsgId, requestId);
    }
  }

  async function runLatestFlowForMessage(
    appMsgId: string,
    requestId: string,
    artistText: string,
    kind: "tracks" | "albums" | null | undefined,
    count: number | null | undefined,
    inferredSlots: string[],
    needsChoice: string[],
    proposalSource?: "mode" | "rules" | "llm" | "default",
    signal?: AbortSignal,
  ) {
    const ownsTiming = beginActionTiming(appMsgId, requestId);
    try {
      const catalogStartedAt = performance.now();
      const res = await engine.searchArtists(artistText.trim(), false, signal);
      if (isStaleTurn(requestId, signal)) return;
      recordActionStep(appMsgId, requestId, {
        key: "catalog",
        label: "Consultei o catálogo de artistas",
        detail: `${res.artists.length} ${res.artists.length === 1 ? "artista" : "artistas"}`,
        durationMs: Math.max(0, Math.round(performance.now() - catalogStartedAt)),
      });
      const artistSource: AppChatSource = {
        id: "musicbrainz-artist-search",
        provider: "musicbrainz",
        label: `Artistas para “${artistText.trim()}”`,
        detail:
          res.artists.length === 0
            ? "Nenhum artista encontrado"
            : `${res.artists.length} ${res.artists.length === 1 ? "artista" : "artistas"}`,
      };
      if (res.artists.length === 0) {
        updateAppMessage(appMsgId, requestId, (msg) => ({
          ...msg,
          loading: false,
          status: "failed",
          sources: appendChatSource(msg.sources, artistSource),
          errorMessage: `Artista “${artistText.trim()}” não encontrado. Confira a grafia ou busque a música diretamente.`,
        }));
        return;
      }
      const needsKindChoice = needsChoice.includes("kind") || kind == null;
      const resolvedKind = kind ?? "tracks";
      const resolvedCount = count ?? 5;
      const isFuzzyFallback = Boolean(res.fuzzy_fallback);

      if (res.artists.length === 1 && !needsKindChoice && !isFuzzyFallback) {
        updateAppMessage(appMsgId, requestId, (msg) => ({
          ...msg,
          normalizedQuery: artistText.trim(),
          command: `${resolvedKind === "albums" ? "Últimos álbuns" : "Últimas músicas"} de “${res.artists[0].name}”`,
          artistCandidates: [],
          artistFuzzyFallback: false,
          pendingLatestChoice: null,
          sources: appendChatSource(msg.sources, artistSource),
          canReopen: true,
        }));
        await openLatestPlan(res.artists[0], resolvedKind, resolvedCount, inferredSlots, proposalSource, {
          messageId: appMsgId,
          requestId,
          signal,
        });
        return;
      }

      if (res.artists.length === 1 && !isFuzzyFallback) {
        updateAppMessage(appMsgId, requestId, (msg) => ({
          ...msg,
          loading: false,
          normalizedQuery: artistText.trim(),
          artistCandidates: [],
          artistFuzzyFallback: false,
          pendingLatestChoice: {
            artist: res.artists[0],
            kind: resolvedKind,
            count: resolvedCount,
            inferredSlots,
            proposalSource,
          },
          sources: appendChatSource(msg.sources, artistSource),
          canReopen: true,
        }));
        return;
      }

      const displayedArtists = isFuzzyFallback ? res.artists.slice(0, 3) : res.artists;
      updateAppMessage(appMsgId, requestId, (msg) => ({
        ...msg,
        loading: false,
        normalizedQuery: artistText.trim(),
        artistCandidates: displayedArtists,
        artistFuzzyFallback: isFuzzyFallback,
        pendingLatestChoice: null,
        planMeta: {
          resolvedKind,
          resolvedCount,
          needsKindChoice,
        },
        intentSlotsHint: { inferred: inferredSlots, source: proposalSource },
        sources: appendChatSource(msg.sources, artistSource),
        canReopen: true,
      }));
    } catch (error) {
      if (isAbortError(error) || isStaleTurn(requestId, signal)) return;
      updateAppMessage(appMsgId, requestId, (msg) => ({
        ...msg,
        loading: false,
        status: "failed",
        errorMessage: error instanceof Error ? error.message : "Falha ao buscar artista.",
      }));
      reportFailure("Falha ao buscar artista", error);
    } finally {
      if (ownsTiming) finishActionTiming(appMsgId, requestId);
    }
  }

  async function executeTurnForMessage(
    appMsgId: string,
    requestId: string,
    raw: string,
    activeMode: IntentMode | null,
    typedArtist: string,
    opts?: {
      refresh?: boolean;
      signal?: AbortSignal;
      directTrackSearch?: boolean;
      searchBaseQuery?: string;
      refinementSuffix?: string;
    },
  ) {
    const ownsTiming = beginActionTiming(appMsgId, requestId);
    try {
      await executeTurnForMessageBody(appMsgId, requestId, raw, activeMode, typedArtist, opts);
    } finally {
      if (ownsTiming) finishActionTiming(appMsgId, requestId);
    }
  }

  async function executeTurnForMessageBody(
    appMsgId: string,
    requestId: string,
    raw: string,
    activeMode: IntentMode | null,
    typedArtist: string,
    opts?: {
      refresh?: boolean;
      signal?: AbortSignal;
      directTrackSearch?: boolean;
      searchBaseQuery?: string;
      refinementSuffix?: string;
    },
  ) {
    // 1. Check implemented mode before sending any search request
    if (activeMode && !implementedModeSet.has(activeMode)) {
      updateAppMessage(appMsgId, requestId, (msg) => ({
        ...msg,
        loading: false,
        status: "failed",
        unsupportedModeMessage: `Modo ${MODE_LABELS[activeMode]} ainda não está disponível`,
      }));
      return;
    }

    // 2. Strip command words before searching; ask user what to search if nothing remains
    const stripped = stripCommandWords(raw);
    if (!stripped) {
      updateAppMessage(appMsgId, requestId, (msg) => ({
        ...msg,
        loading: false,
        status: "failed",
        emptyQueryPrompt: true,
        text: "O que você quer buscar? Digite o nome da música, álbum ou artista.",
      }));
      return;
    }

    if (opts?.directTrackSearch) {
      await runTrackSearchForMessage(appMsgId, requestId, stripped, {
        refresh: opts.refresh,
        signal: opts.signal,
        searchBaseQuery: opts.searchBaseQuery,
        refinementSuffix: opts.refinementSuffix,
      });
      inFlightControllersRef.current.delete(requestId);
      return;
    }

    if (activeIntentMode === "quick" && activeMode !== "album" && activeMode !== "latest") {
      recordActionStep(appMsgId, requestId, {
        key: "intent",
        label: "Busca direta (modo Quick)",
        durationMs: 0,
      });
      await runTrackSearchForMessage(appMsgId, requestId, stripped, {
        refresh: opts?.refresh,
        signal: opts?.signal,
        searchBaseQuery: opts?.searchBaseQuery ?? stripped,
        refinementSuffix: opts?.refinementSuffix,
        limit: 5,
      });
      inFlightControllersRef.current.delete(requestId);
      return;
    }

    try {
      const intentStartedAt = performance.now();
      const proposal = await engine.parseIntent(
        {
          text: raw,
          mode: activeMode,
          has_active_plan: false,
          artist_context: chatContextRef.current.artist ?? null,
          language: intentExplanationLocale,
        },
        opts?.signal,
      );
      if (isStaleTurn(requestId, opts?.signal)) return;
      const chips = buildIntentSummaryChips(proposal);
      updateAppMessage(appMsgId, requestId, (msg) => ({
        ...msg,
        actionSummary: { chips, explanationEvent: proposal.explanation_event, steps: msg.actionSummary?.steps ?? [], durationMs: msg.actionSummary?.durationMs },
      }));
      recordActionStep(appMsgId, requestId, {
        key: "intent",
        label: proposal.source === "llm" ? "Interpretei com o modelo local" : proposal.source === "rules" ? "Interpretei com regras locais" : "Interpretei pelo modo selecionado",
        durationMs: Math.max(0, Math.round(performance.now() - intentStartedAt)),
      });
      if (proposal.fallback_notice) {
        notify.info({
          id: "intent:llm-fallback",
          title: "Busca direta",
          description: proposal.fallback_notice,
        });
      }

      if (proposal.fallback_source === "youtube_top3" && (proposal.fallback_candidates?.length ?? 0) > 0) {
        const fallbackCandidates = proposal.fallback_candidates!.slice(0, 3);
        const normalizedQuery = stripped;
        const cmd = `Buscar ${fallbackCandidates.length} ${fallbackCandidates.length === 1 ? "resultado" : "resultados"} para “${normalizedQuery}”`;
        updateAppMessage(appMsgId, requestId, (msg) => ({
          ...msg,
          loading: false,
          status: "pending",
          normalizedQuery,
          command: cmd,
          results: fallbackCandidates,
          irrelevantResults: [],
          showAnyway: false,
          canReopen: true,
          sources: appendChatSource(msg.sources, {
            id: "youtube-fallback-top3",
            provider: "youtube",
            label: `Top ${fallbackCandidates.length} no YouTube para “${normalizedQuery}”`,
            detail: "Sugestão direta após fallback",
          }),
          text: "Não ficou claro — aqui estão as 3 opções mais próximas no YouTube para você escolher:",
          summary: msg.collapsed
            ? `${fallbackCandidates.length} ${fallbackCandidates.length === 1 ? "resultado" : "resultados"} para “${normalizedQuery}”`
            : msg.summary,
        }));
        return;
      }

      if (proposal.intent === "other" && proposal.needs_choice.includes("query")) {
        updateAppMessage(appMsgId, requestId, (msg) => ({
          ...msg,
          loading: false,
          status: "failed",
          emptyQueryPrompt: true,
          text: "O que você quer buscar? Digite o nome da música, álbum ou artista.",
        }));
        return;
      }

      const clarificationOptions = proposal.clarification_options ?? [];
      const distinctClarificationLabels = new Set(
        clarificationOptions
          .map((opt) => opt.label?.trim().toLowerCase() ?? "")
          .filter(Boolean),
      );
      if (
        proposal.clarification &&
        clarificationOptions.length >= 2 &&
        distinctClarificationLabels.size >= 2
      ) {
        const hasArtistCheck = clarificationOptions.some((opt) => opt.id === "artist_latest");
        updateAppMessage(appMsgId, requestId, (msg) => ({
          ...msg,
          loading: false,
          status: "pending",
          pendingClarification: {
            question: proposal.clarification!,
            options: clarificationOptions,
            originalText: raw,
            type: proposal.clarification_type ?? undefined,
          },
          ...(hasArtistCheck
            ? {
                sources: appendChatSource(msg.sources, {
                  id: "musicbrainz-artist-check",
                  provider: "musicbrainz",
                  label: `Verificação de artista para “${stripped}”`,
                  detail: "Correspondência exata no catálogo",
                }),
              }
            : {}),
        }));
        return;
      }

      const effectiveMode: IntentMode =
        activeMode ??
        (proposal.intent === "download_album"
          ? "album"
          : proposal.intent === "download_latest"
            ? "latest"
            : "track");

      if (!implementedModeSet.has(effectiveMode)) {
        updateAppMessage(appMsgId, requestId, (msg) => ({
          ...msg,
          loading: false,
          status: "failed",
          unsupportedModeMessage: `Modo ${MODE_LABELS[effectiveMode]} ainda não está disponível`,
        }));
        return;
      }

      if (effectiveMode === "album") {
        const albumName = proposal.slots.album || proposal.slots.track || stripped;
        const rangeSlot =
          proposal.slots.range ??
          (proposal.slots.count ? ([1, proposal.slots.count] as [number, number]) : undefined);
        await runAlbumFlowForMessage(appMsgId, requestId, albumName, proposal.slots.artist ?? (typedArtist || undefined), {
          exclude: proposal.slots.exclude ?? undefined,
          include: proposal.slots.include ?? undefined,
          range: rangeSlot,
          inferred: proposal.inferred_slots,
          diagId: proposal.diagnostic_id,
          source: proposal.source,
          refresh: opts?.refresh,
          signal: opts?.signal,
        });
        return;
      }

      if (effectiveMode === "latest") {
        const artistName = proposal.slots.artist || stripped;
        await runLatestFlowForMessage(
          appMsgId,
          requestId,
          artistName,
          proposal.slots.kind === "albums" || proposal.slots.kind === "tracks" ? proposal.slots.kind : null,
          proposal.slots.count,
          proposal.inferred_slots,
          proposal.needs_choice,
          proposal.source,
          opts?.signal,
        );
        return;
      }

      if (proposal.intent === "download_tracks" && (proposal.slots.tracks?.length ?? 0) >= 2) {
        await runTrackBatchFlowForMessage(appMsgId, requestId, proposal.slots.tracks!, opts?.signal, {
          sharedArtist: proposal.slots.artist,
          artistInferred: proposal.inferred_slots.includes("artist"),
        });
        return;
      }

      const normalizedTrackQuery = stripped;
      await runTrackSearchForMessage(appMsgId, requestId, normalizedTrackQuery, {
        refresh: opts?.refresh,
        signal: opts?.signal,
      });
    } catch (error) {
      if (isAbortError(error) || isStaleTurn(requestId, opts?.signal)) return;
      updateAppMessage(appMsgId, requestId, (msg) => ({
        ...msg,
        loading: false,
        status: "failed",
        errorMessage: error instanceof Error ? error.message : "Não foi possível interpretar o pedido.",
      }));
      reportFailure("Não foi possível interpretar o pedido", error);
    } finally {
      inFlightControllersRef.current.delete(requestId);
    }
  }

  async function handleSelectClarificationOption(msg: AppChatMessage, option: ClarificationOption) {
    if (!msg.pendingClarification || msg.status !== "pending" || msg.collapsed) return;
    abortAllInFlight();
    const nextReqId = makeId("req");
    const ctrl = new AbortController();
    inFlightControllersRef.current.set(nextReqId, ctrl);
    activeTurnRequestIdRef.current = nextReqId;
    updateAppMessageById(msg.id, (current) => ({
      ...current,
      requestId: nextReqId,
      pendingClarification: null,
      loading: true,
    }));

    try {
      if (option.intent === "download_tracks" && (option.tracks?.length ?? 0) >= 2) {
        await runTrackBatchFlowForMessage(msg.id, nextReqId, option.tracks!, ctrl.signal, {
          sharedArtist: option.artist,
        });
        return;
      }

      if (option.intent === "download_album") {
        await runAlbumFlowForMessage(
          msg.id,
          nextReqId,
          option.album || option.query || msg.normalizedQuery,
          option.artist ?? undefined,
          { signal: ctrl.signal },
        );
        return;
      }

      if (option.intent === "download_latest") {
        await runLatestFlowForMessage(
          msg.id,
          nextReqId,
          option.artist || option.query || msg.normalizedQuery,
          option.kind === "albums" || option.kind === "tracks" ? option.kind : null,
          option.count ?? null,
          [],
          [],
          "llm",
          ctrl.signal,
        );
        return;
      }

      await runTrackSearchForMessage(msg.id, nextReqId, option.query || msg.normalizedQuery, {
        signal: ctrl.signal,
      });
    } finally {
      inFlightControllersRef.current.delete(nextReqId);
    }
  }

  async function handleComposerSubmit(
    overrideText?: string,
    overrideMode?: IntentMode | null,
    opts?: {
      refresh?: boolean;
      directTrackSearch?: boolean;
      preservePrior?: boolean;
      searchBaseQuery?: string;
      refinementSuffix?: string;
    },
  ) {
    isComposingRef.current = false;
    const raw = (overrideText ?? draft).trim();
    if (!raw) return;
    if (isMobileViewport || overrideText === undefined) {
      if (isMobileViewport) composerInputRef.current?.blur();
      if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    }

    const now = Date.now();
    if (
      overrideText === undefined &&
      now - doubleSubmitRef.current.stamp < 250 &&
      doubleSubmitRef.current.text === raw
    ) {
      return;
    }
    doubleSubmitRef.current = { stamp: now, text: raw };

    const activeMode = overrideMode !== undefined ? overrideMode : inputMode;
    const typedArtist = artistInput.trim();
    const userMsgId = makeId("usr");
    const appMsgId = makeId("app");
    const requestId = makeId("req");
    const ts = new Date().toISOString();
    const initialNormalized = stripCommandWords(raw) || raw;

    abortAllInFlight();
    const controller = new AbortController();
    inFlightControllersRef.current.set(requestId, controller);
    activeTurnRequestIdRef.current = requestId;

    const userMsg: UserChatMessage = {
      id: userMsgId,
      role: "user",
      text: raw,
      mode: activeMode,
      timestamp: ts,
    };

    const pendingAppMsg: AppChatMessage = {
      id: appMsgId,
      role: "app",
      requestId,
      userMessageId: userMsgId,
      text: `Buscando “${initialNormalized}”…`,
      mode: activeMode ?? "track",
      normalizedQuery: initialNormalized,
      command: "",
      timestamp: ts,
      status: "pending",
      collapsed: false,
      loading: true,
      summary: "",
      actionSummary: { chips: [], steps: [] },
    };

    // Snapshot open modals before closing unconfirmed modals
    const openAlbumSnapshot = albumPlan;
    const openTrackBatchSnapshot = trackBatchPlan;

    // Clear draft immediately, preserve focus, reset mode chip unless pinned
    setDraft("");
    setArtistInput("");
    setPlan(null);
    setAlbumPlan(null);
    setTrackBatchPlan(null);
    if (!modePinned && overrideMode === undefined) {
      setInputMode(null);
    }
    setPage("chat");
    shouldPersistChatRef.current = true;

    // Collapse any older pending app cards to 1-line summaries and append the new turn
    setMessages((current) => [
      ...(opts?.preservePrior
        ? current
        : current.map((m) => {
          if (m.role === "app" && m.status === "pending" && !m.collapsed) {
            return {
              ...m,
              loading: false,
              collapsed: true,
              canReopen: Boolean(m.normalizedQuery || m.planTitle) && !m.emptyQueryPrompt && !m.unsupportedModeMessage,
              summary: summarizePendingAppMessage(m, openAlbumSnapshot, openTrackBatchSnapshot),
            };
          }
          return m;
        })),
      userMsg,
      pendingAppMsg,
    ]);

    if (!isMobileViewport) {
      composerInputRef.current?.focus();
      window.requestAnimationFrame(() => composerInputRef.current?.focus());
    }

    if (!activeChatIdRef.current && !creatingChatPromiseRef.current) {
      const generatedTitle = generateChatTitle(raw);
      creatingChatPromiseRef.current = engine
        .createChat({ title: generatedTitle, firstMessage: raw })
        .then(async (session) => {
          if (activeChatIdRef.current === null && messagesRef.current.length > 0) {
            activeChatIdRef.current = session.id;
            setActiveChatId(session.id);
            setActiveThreadId(session.id);
            pushChatUrl(session.id);
            void refreshChatEvents(session.id);
            if (engine.saveChatMessages) {
              await engine.saveChatMessages(
                session.id,
                sanitizeMessagesForPersistence(messagesRef.current),
                generatedTitle,
              );
            }
            void refreshRecentChats();
          }
          return session.id;
        })
        .catch(() => null)
        .finally(() => {
          creatingChatPromiseRef.current = null;
        });
    }

    await executeTurnForMessage(appMsgId, requestId, raw, activeMode, typedArtist, {
      refresh: opts?.refresh,
      directTrackSearch: opts?.directTrackSearch,
      searchBaseQuery: opts?.searchBaseQuery,
      refinementSuffix: opts?.refinementSuffix,
      signal: controller.signal,
    });
  }

  function startTrackSubstitution(target: ReplaceTarget) {
    setDownloadsDrawerOpen(false);
    setReplaceTarget(target);
    void navigate("chat");
    const searchQuery =
      [target.artist.trim(), target.title.trim()].filter(Boolean).join(" - ") ||
      target.title.trim();
    void handleComposerSubmit(searchQuery, "track", {
      refresh: true,
      directTrackSearch: true,
    });
  }

  function handleReopenMessage(msg: AppChatMessage) {
    abortAllInFlight();
    const newReqId = makeId("req");
    const ctrl = new AbortController();
    inFlightControllersRef.current.set(newReqId, ctrl);
    activeTurnRequestIdRef.current = newReqId;

    const userTurn = messagesRef.current.find(
      (m): m is UserChatMessage => m.id === msg.userMessageId && m.role === "user",
    );
    const rawQuery = userTurn?.text || msg.normalizedQuery;
    const modeToUse = userTurn?.mode ?? msg.mode;

    const openAlbumSnapshot = albumPlan;
    const openTrackBatchSnapshot = trackBatchPlan;
    setPlan(null);
    setAlbumPlan(null);
    setTrackBatchPlan(null);
    shouldPersistChatRef.current = true;
    setMessages((current) =>
      current.map((item) => {
        if (item.role === "app" && item.id === msg.id) {
          return {
            ...item,
            requestId: newReqId,
            status: "pending",
            collapsed: false,
            loading: true,
            errorMessage: undefined,
            results: undefined,
            irrelevantResults: undefined,
            albumCandidates: undefined,
            artistCandidates: undefined,
            artistFuzzyFallback: undefined,
            reasoning: undefined,
            reasoningDurationMs: undefined,
            sources: undefined,
          };
        }
        if (item.role === "app" && item.status === "pending" && !item.collapsed) {
          return {
            ...item,
            loading: false,
            collapsed: true,
            canReopen: Boolean(item.normalizedQuery || item.planTitle),
            summary: summarizePendingAppMessage(item, openAlbumSnapshot, openTrackBatchSnapshot),
          };
        }
        return item;
      }),
    );

    void executeTurnForMessage(msg.id, newReqId, rawQuery, modeToUse, "", {
      refresh: true,
      signal: ctrl.signal,
    });
  }

  async function confirmTrackBatchPlan() {
    if (!trackBatchPlan || !engine.confirmTrackBatch) return;
    if (trackBatchPlan.messageId && trackBatchPlan.requestId) {
      const targetMsg = messagesRef.current.find(
        (m): m is AppChatMessage => m.id === trackBatchPlan.messageId && m.role === "app",
      );
      if (!targetMsg || targetMsg.requestId !== trackBatchPlan.requestId || targetMsg.status !== "pending") {
        setTrackBatchPlan(null);
        setTrackBatchArtistDraft("");
        notify.info({
          id: "plan:stale-track-batch",
          title: "Plano expirado",
          description: "Este plano expirou. Abra novamente para confirmar.",
        });
        return;
      }
    }

    setBusy(true);
    try {
      const confirmTrackBatchFn = engine.confirmTrackBatch;
      const res = await runWithMusicFolderGuard(
        `o lote ${trackBatchPlan.plan.title}`,
        () =>
          confirmTrackBatchFn({
            plan_id: trackBatchPlan.plan.plan_id,
            selected_positions: trackBatchPlan.selectedPositions,
            format: preferredFormat,
            chat_id: activeChatIdRef.current,
          }),
      );
      setDownloadJobs((current) => {
        const ids = new Set(res.jobs.map((j) => j.job_id));
        return [...res.jobs, ...current.filter((j) => !ids.has(j.job_id))]
          .sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a))
          .slice(0, 40);
      });
      const count = res.jobs.length;
      const summary = `Baixando ${trackBatchPlan.plan.title} · ${count} ${count === 1 ? "faixa" : "faixas"}`;
      if (trackBatchPlan.messageId && trackBatchPlan.requestId) {
        updateAppMessage(trackBatchPlan.messageId, trackBatchPlan.requestId, (msg) => ({
          ...msg,
          status: "confirmed",
          collapsed: true,
          canReopen: false,
          summary,
          outcome: summary,
        }));
      }
      const planTitle = trackBatchPlan.plan.title;
      setTrackBatchPlan(null);
      setTrackBatchArtistDraft("");
      notify.success({
        title: "Lote na fila",
        description: `${count} ${count === 1 ? "faixa" : "faixas"} · ${planTitle}`,
      });
    } catch (error) {
      if (!isFolderRecoveryCancelledError(error)) {
        reportFailure("Não foi possível iniciar o lote", error, () => void confirmTrackBatchPlan());
      }
    } finally {
      setBusy(false);
    }
  }

  async function confirmAlbumPlan() {
    if (!albumPlan) return;
    const currentPlan = albumPlan;
    if (currentPlan.messageId && currentPlan.requestId) {
      const targetMsg = messagesRef.current.find(
        (m): m is AppChatMessage => m.id === currentPlan.messageId && m.role === "app",
      );
      if (!targetMsg || targetMsg.requestId !== currentPlan.requestId || targetMsg.status !== "pending") {
        setAlbumPlan(null);
        notify.info({
          id: "plan:stale-album",
          title: "Plano expirado",
          description: "Este plano expirou. Abra novamente para confirmar.",
        });
        return;
      }
    }

    setAlbumPlan(null);
    void navigate("downloads");
    setBusy(true);
    try {
      const res = await runWithMusicFolderGuard(
        `o download do álbum ${currentPlan.plan.title}`,
        () =>
          engine.confirmAlbum({
            plan_id: currentPlan.plan.plan_id,
            selected_positions: currentPlan.selectedPositions,
            candidate_overrides:
              currentPlan.candidateOverrides && Object.keys(currentPlan.candidateOverrides).length > 0
                ? currentPlan.candidateOverrides
                : undefined,
            embed_cover: currentPlan.embedCover ?? true,
            audio_format: preferredFormat,
            chat_id: activeChatIdRef.current,
          }),
      );
      setDownloadJobs((current) => {
        const ids = new Set(res.jobs.map((j) => j.job_id));
        return [...res.jobs, ...current.filter((j) => !ids.has(j.job_id))]
          .sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a))
          .slice(0, 40);
      });
      const summary = `Baixando ${res.album_title} · ${res.total_tracks} ${res.total_tracks === 1 ? "faixa" : "faixas"}`;
      if (currentPlan.messageId && currentPlan.requestId) {
        updateAppMessage(currentPlan.messageId, currentPlan.requestId, (msg) => ({
          ...msg,
          status: "confirmed",
          collapsed: true,
          canReopen: false,
          summary,
          outcome: summary,
          albumCandidates: undefined,
          artistCandidates: undefined,
          artistFuzzyFallback: undefined,
        }));
      }
      notify.success({
        title: "Álbum na fila",
        description: `${res.total_tracks} ${res.total_tracks === 1 ? "faixa" : "faixas"} · ${res.album_title}`,
      });
    } catch (error) {
      if (isFolderRecoveryCancelledError(error)) {
        setAlbumPlan(currentPlan);
      } else {
        const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
        if (code === "PLAN_EXPIRED") {
          notify.error({ title: "Plano expirado", description: "Refaça o plano do álbum para continuar." });
        } else if (code === "YOUTUBE_AUTH_REQUIRED") {
          notify.error({ title: "Autenticação do YouTube necessária", description: "Conclua a autenticação e tente confirmar novamente." });
        } else {
          reportFailure("Não foi possível iniciar o lote", error, () => void confirmAlbumPlan());
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function startNewConversation(opts?: { skipPushState?: boolean }) {
    abortAllInFlight();
    activeTurnRequestIdRef.current = null;
    setPage("chat");
    setMenuOpen(false);
    setPlan(null);
    setReplaceTarget(null);
    setAlbumPlan(null);
    setTrackBatchPlan(null);
    setDraft("");
    setArtistInput("");
    setInputMode(null);
    setModePinned(false);
    setChatEvents([]);
    setChatContext({});
    reportedBatchSignaturesRef.current.clear();
    creatingChatPromiseRef.current = null;
    const hadMessages = messagesRef.current.length > 0;
    shouldPersistChatRef.current = false;
    activeChatIdRef.current = null;
    setActiveChatId(null);
    setMessages([]);
    setActiveThreadId(makeId("thread"));
    if (!opts?.skipPushState) {
      pushChatUrl(null);
    }
    composerInputRef.current?.focus();

    if (hadMessages && (engineMode === "demo" || connectionRef.current === "connected")) {
      try {
        const archived = await engine.archiveActiveThread();
        if (archived) {
          setArchivedThreads((current) => [archived, ...current.filter((t) => t.id !== archived.id)]);
        }
      } catch { /* ignore archive errors */ }
    }
  }

  const handleLibraryViewModeChange = (nextMode: LibraryViewMode) => {
    setLibraryViewMode(nextMode);
    savePersistedLibraryView(nextMode);
  };

  const handleNavigateNewDownload = () => {
    void startNewConversation();
    window.requestAnimationFrame(() => composerInputRef.current?.focus());
  };

  async function refreshChatEvents(chatId: string | null) {
    if (!chatId) return;
    try {
      const res = await engine.listChatEvents(chatId);
      if (activeChatIdRef.current === chatId) {
        setChatEvents(res.items);
        setChatContext(res.context);
      }
    } catch { /* ignore */ }
  }

  async function updateChatContext(nextCtx: ChatContext) {
    const chatId = activeChatIdRef.current;
    setChatContext(nextCtx);
    if (!chatId) return;
    try {
      const saved = await engine.setChatContext(chatId, nextCtx);
      setChatContext(saved);
      void refreshChatEvents(chatId);
    } catch (error) {
      reportFailure("Não foi possível atualizar o contexto", error);
    }
  }

  const RETRY_TAG_SUFFIX_RE = /\s+(?:official\s+audio|audio|visualizer|lyrics|ao\s+vivo)$/i;

  function stripTrailingRetryTag(query: string): string {
    let current = (query ?? "").trim();
    while (RETRY_TAG_SUFFIX_RE.test(current)) {
      current = current.replace(RETRY_TAG_SUFFIX_RE, "").trim();
    }
    return current;
  }

  async function handleRejectCandidates(msg: AppChatMessage, shownResults: SearchResult[], tag?: string) {
    const recordedBaseQuery = msg.planMeta?.searchBaseQuery;
    const baseQuery = typeof recordedBaseQuery === "string" && recordedBaseQuery.trim()
      ? recordedBaseQuery.trim()
      : stripTrailingRetryTag(msg.normalizedQuery);
    const refinementSuffix = tag?.trim() ?? "";
    const nextQuery = [baseQuery, refinementSuffix].filter(Boolean).join(" ");
    const effectiveNextQuery = applyChatContextToQuery(nextQuery, chatContextRef.current);
    const chatId = activeChatIdRef.current;
    if (chatId && shownResults.length > 0) {
      await engine.rejectCandidates?.(
        chatId,
        shownResults.map((r) => r.id),
        msg.id,
        effectiveNextQuery,
      );
      void refreshChatEvents(chatId);
    }
    await handleComposerSubmit(nextQuery, msg.mode, {
      refresh: true,
      directTrackSearch: true,
      preservePrior: true,
      searchBaseQuery: baseQuery,
      refinementSuffix,
    });
  }

  async function openExistingChat(chatId: string, opts?: { skipPushState?: boolean }) {
    abortAllInFlight();
    activeTurnRequestIdRef.current = null;
    setPage("chat");
    setMenuOpen(false);
    setPlan(null);
    setReplaceTarget(null);
    setAlbumPlan(null);
    setTrackBatchPlan(null);
    setDraft("");
    setArtistInput("");
    creatingChatPromiseRef.current = null;
    reportedBatchSignaturesRef.current.clear();
    shouldPersistChatRef.current = false;
    activeChatIdRef.current = chatId;
    setActiveChatId(chatId);
    setActiveThreadId(chatId);
    if (!opts?.skipPushState) {
      pushChatUrl(chatId);
    }
    try {
      const [detail, eventsRes] = await Promise.all([
        engine.getChat(chatId),
        engine.listChatEvents(chatId).catch(() => null),
      ]);
      if (activeChatIdRef.current !== chatId) return;
      if (!detail) {
        activeChatIdRef.current = null;
        setActiveChatId(null);
        setMessages([]);
        setChatEvents([]);
        setChatContext({});
        pushChatUrl(null, true);
        return;
      }
      shouldPersistChatRef.current = false;
      setMessages(restoreChatMessagesFromDetail(detail));
      if (eventsRes) {
        setChatEvents(eventsRes.items);
        setChatContext(eventsRes.context);
      }
    } catch (error) {
      reportFailure("Não foi possível abrir a conversa", error);
    }
  }

  async function handleRenameChat(chatId: string, newTitle: string) {
    try {
      const updated = await engine.renameChat(chatId, newTitle);
      setRecentChats((current) => current.map((item) => (item.id === chatId ? updated : item)));
      void refreshRecentChats();
      notify.success({ title: "Conversa renomeada", description: updated.title });
    } catch (error) {
      reportFailure("Não foi possível renomear a conversa", error);
    }
  }

  async function handleDeleteChat(chatId: string) {
    try {
      await engine.deleteChat(chatId);
      setRecentChats((current) => current.filter((item) => item.id !== chatId));
      setTotalChats((count) => Math.max(0, count - 1));
      if (activeChatIdRef.current === chatId) {
        abortAllInFlight();
        activeTurnRequestIdRef.current = null;
        shouldPersistChatRef.current = false;
        activeChatIdRef.current = null;
        setActiveChatId(null);
        setMessages([]);
        setPlan(null);
        setReplaceTarget(null);
        setAlbumPlan(null);
        setTrackBatchPlan(null);
        setPage("chat");
        pushChatUrl(null);
      }
      void refreshRecentChats();
      notify.info({ title: "Conversa excluída" });
    } catch (error) {
      reportFailure("Não foi possível excluir a conversa", error);
    }
  }

  async function navigate(next: Page, opts?: { skipPushState?: boolean }) {
    if (next === "chat") {
      setPage("chat");
      setMenuOpen(false);
      if (!opts?.skipPushState) {
        pushChatUrl(activeChatIdRef.current);
      }
      return;
    }
    setPage(next);
    setMenuOpen(false);
    if (next === "player") {
      setQueueDrawerOpen(false);
    }
    if (!opts?.skipPushState) {
      pushPageUrl(next);
    }
    if (next === "player") {
      if (playbackEngine) {
        void playbackEngine.getPlayerState().then(receivePlayerState).catch(() => undefined);
        void playbackEngine.getQueue().then(setQueue).catch(() => undefined);
      }
      return;
    }
    if (engineMode === "api" && connectionRef.current !== "connected") {
      notify.error({
        id: "err:nav-offline",
        title: "API local desconectada",
        description: "Reconecte ou escolha a demonstração em Configurações.",
        onRetry: () => void retryConnection(true),
      });
      return;
    }
    setBusy(true);
    try {
      if (next === "duplicates") {
        setDupes(await engine.listDuplicates());
      }
      if (next === "history") {
        const [act, chatState] = await Promise.all([engine.listActivity(), engine.getChatState()]);
        setActivity(act);
        setArchivedThreads(chatState.archived);
      }
      if (next === "settings") {
        setModelStatus(await engine.getModelStatus());
        if (engine.getCoverSettings) {
          const cfg = await engine.getCoverSettings().catch(() => null);
          if (cfg) setCoverSquareCrop(Boolean(cfg.square_crop));
        }
        if (playbackEngine && !isMobileViewport && capabilities.folderPicker !== "saf") {
          applyMpdSettingsSnapshot(await playbackEngine.getMpdSettings());
        }
      }
    } catch (error) {
      reportFailure(`Não foi possível abrir ${next}`, error);
    } finally {
      setBusy(false);
    }
  }

  const popStateHandlersRef = useRef({
    navigate,
    openExistingChat,
    startNewConversation,
  });
  popStateHandlersRef.current = {
    navigate,
    openExistingChat,
    startNewConversation,
  };

  useEffect(() => {
    const onPopState = () => {
      const next = parseLocationState();
      if (hasOpenOverlay()) {
        window.dispatchEvent(new CustomEvent("udeck:close-sheets"));
        if (next.page === pageRef.current || next.page === "chat") {
          return;
        }
      }
      setMenuOpen(false);
      setPlan(null);
      setAlbumPlan(null);
      setTrackBatchPlan(null);
      if (next.page !== "chat") {
        void popStateHandlersRef.current.navigate(next.page, { skipPushState: true });
        return;
      }
      if (next.chatId) {
        void popStateHandlersRef.current.openExistingChat(next.chatId, { skipPushState: true });
        return;
      }
      void popStateHandlersRef.current.startNewConversation({ skipPushState: true });
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const onFocus = () => {
      if (pageRef.current === "chat") return;
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < 10_000) return;
      lastFocusRefreshRef.current = now;
      void refreshActivePage(pageRef.current, true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [engineMode, connection]);

  const destinations: { id: Page; label: string; icon: React.ReactNode; count?: string }[] = [
    { id: "history", label: "Histórico", icon: <History /> },
    { id: "library", label: "Biblioteca", icon: <Library /> },
    { id: "player", label: "Player", icon: <Headphones /> },
    { id: "duplicates", label: "Duplicados", icon: <Copy />, count: dupes.length > 0 ? String(dupes.length) : undefined },
  ];

  const downloadPanelProps = {
    jobs: downloadJobs,
    busy,
    hasOpenPlan: Boolean(plan || albumPlan || trackBatchPlan),
    jobActionId,
    onClearLogs: () => void clearDownloadLogs(),
    onCancelJob: (job: DownloadJob) => void cancelDownloadJob(job),
    onRetryJob: (job: DownloadJob) => void retrySingleDownloadJob(job),
    onRetryAllFailed: () => void retryAllFailedDownloads(),
    onRequestCancelBatch: (batchId: string, title: string, activeCount: number) =>
      setPlan({ type: "cancel_batch", batchId, title, activeCount }),
    onCopyText: (label: string, text: string, id: string, setter: (value: string | null) => void) =>
      void copyText(label, text, id, setter),
    onGoToChatMessage: (chatId: string | null | undefined, batchId: string | null | undefined, jobId: string) =>
      void handleGoToChatMessage(chatId, batchId, jobId),
    onOpenCookiesSettings: () => {
      setDownloadsDrawerOpen(false);
      setYtdlpCookiesGuideOpen(true);
      setPage("settings");
      window.setTimeout(() => {
        const el = ytdlpCookiesSectionRef.current;
        if (el && typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }, 60);
    },
    onConnectYoutubeAndRetry: engine.connectYoutubeCookies
      ? (job: DownloadJob) => {
          void (async () => {
            setYtdlpCookiesBusy(true);
            setYtdlpCookiesError(null);
            try {
              const next = await engine.connectYoutubeCookies!();
              await finalizeCookiesImport(next, {
                successTitle: "YouTube conectado",
                priorityJobId: job.job_id,
              });
            } catch (error) {
              const msg = error instanceof Error ? error.message : String(error);
              setYtdlpCookiesError(msg);
              reportFailure("Falha ao conectar conta do YouTube", error);
            } finally {
              setYtdlpCookiesBusy(false);
            }
          })();
        }
      : undefined,
    onReplaceJob: (job: DownloadJob) => {
      if (!job.trackId) return;
      const libTrack = trackCache.get(job.trackId);
      if (libTrack) {
        startTrackSubstitution({
          trackId: libTrack.id,
          title: libTrack.title,
          artist: libTrack.artist,
          album: libTrack.album || undefined,
        });
        return;
      }
      const parts = job.query.split(/\s+[-–—]\s+/, 2);
      const artist = parts.length === 2 ? parts[0].trim() : (job.album_artist?.trim() ?? "");
      const title = parts.length === 2 ? parts[1].trim() : job.query.trim();
      startTrackSubstitution({
        trackId: job.trackId,
        title,
        artist,
        album: job.album_title?.trim() || undefined,
      });
    },
  };

  async function handlePlayTracks(trackIds: string[], startIndex = 0, chatId: string | null = null) {
    if (!playbackEngine || trackIds.length === 0) return;
    setPlaybackAttempted(true);
    try {
      const next = await playbackEngine.play(trackIds, startIndex, chatId ? { chatId } : undefined);
      receivePlayerState(next);
      const updatedQueue = await playbackEngine.getQueue().catch(() => null);
      if (updatedQueue) setQueue(updatedQueue);
      if (chatId) void refreshChatEvents(chatId);
      if (next.errorCode === "LIBRARY_OUTSIDE_MPD") {
        notify.error({
          id: "mpd:outside",
          title: "Biblioteca fora do music_directory do MPD",
          description: "Configure o caminho do music_directory em Configurações.",
        });
      } else if (next.status === "offline" || next.errorCode === "MPD_OFFLINE") {
        notify.error({
          id: "mpd:offline",
          title: "MPD indisponível",
          description: "Verifique a conexão com o MPD em Configurações.",
        });
      }
    } catch (error) {
      reportFailure("Não foi possível iniciar a reprodução", error);
    }
  }

  async function handleEnqueueTracks(
    trackIds: string[],
    mode: EnqueueMode = "end",
    chatId: string | null = null,
  ) {
    if (!playbackEngine || trackIds.length === 0) return;
    const { toAdd, duplicateCount } = partitionDuplicateEnqueueIds(
      trackIds,
      queue,
      playerState.trackId ?? clock.trackId ?? null,
    );
    if (toAdd.length === 0) {
      const singleTrackTitle =
        trackIds.length === 1 ? tracksById.get(trackIds[0])?.title?.trim() : undefined;
      notify.info({
        title: trackIds.length === 1 ? "Essa música já está na fila" : "Essas músicas já estão na fila",
        description:
          trackIds.length === 1
            ? singleTrackTitle || "A faixa já está na fila de reprodução."
            : `${trackIds.length} faixas selecionadas já estão na fila.`,
      });
      return;
    }
    setPlaybackAttempted(true);
    try {
      const updatedQueue = await playbackEngine.enqueue(toAdd, mode, chatId ? { chatId } : undefined);
      setQueue(updatedQueue);
      if (chatId) void refreshChatEvents(chatId);
      const skippedText =
        duplicateCount > 0
          ? ` (${duplicateCount} ${duplicateCount === 1 ? "já estava" : "já estavam"} na fila)`
          : "";
      notify.success({
        title: mode === "next" ? "Adicionada a seguir" : "Adicionada à fila",
        description: `${toAdd.length} ${toAdd.length === 1 ? "faixa" : "faixas"} na fila.${skippedText}`,
      });
    } catch (error) {
      reportFailure("Não foi possível adicionar à fila", error);
    }
  }

  async function handleTogglePlayPause() {
    if (!playbackEngine) return;
    setPlaybackAttempted(true);
    try {
      const next =
        clock.isPlaying ? await playbackEngine.pause() : await playbackEngine.resume();
      receivePlayerState(next);
    } catch (error) {
      reportFailure("Falha ao controlar a reprodução", error);
    }
  }

  async function handleNextTrack() {
    if (!playbackEngine) return;
    setPlaybackAttempted(true);
    try {
      receivePlayerState(await playbackEngine.next());
    } catch (error) {
      reportFailure("Não foi possível avançar a faixa", error);
    }
  }

  async function handlePrevTrack() {
    if (!playbackEngine) return;
    setPlaybackAttempted(true);
    try {
      receivePlayerState(await playbackEngine.prev());
    } catch (error) {
      reportFailure("Não foi possível voltar a faixa", error);
    }
  }

  async function handleSeekTrack(elapsedSec: number) {
    if (!playbackEngine) return;
    try {
      receivePlayerState(await playbackEngine.seek(elapsedSec));
    } catch (error) {
      reportFailure("Não foi possível ajustar a posição", error);
    }
  }

  async function handleSetVolume(volume: number) {
    if (!playbackEngine) return;
    try {
      receivePlayerState(await playbackEngine.setVolume(volume));
    } catch (error) {
      reportFailure("Não foi possível ajustar o volume", error);
    }
  }

  async function handleToggleRepeat() {
    if (!playbackEngine) return;
    try {
      const repeat = Boolean(playerState.repeat);
      const single = Boolean(playerState.single);
      const next = !repeat
        ? { repeat: true, single: false }
        : !single
          ? { repeat: true, single: true }
          : { repeat: false, single: false };
      receivePlayerState(
        await playbackEngine.setOptions({
          random: Boolean(playerState.random),
          consume: Boolean(playerState.consume),
          ...next,
        }),
      );
    } catch (error) {
      reportFailure("Não foi possível alterar o modo repetir", error);
    }
  }

  async function handleToggleRandom() {
    if (!playbackEngine) return;
    try {
      const nextRandom = !playerState.random;
      receivePlayerState(
        await playbackEngine.setOptions({
          random: nextRandom,
          repeat: Boolean(playerState.repeat),
          single: Boolean(playerState.single),
          consume: Boolean(playerState.consume),
        }),
      );
      if (nextRandom) {
        setShuffleAnimSeq((s) => s + 1);
      }
      setQueue(await playbackEngine.getQueue());
    } catch (error) {
      reportFailure("Não foi possível alterar o modo aleatório", error);
    }
  }

  async function handleRestoreQueueOrder() {
    if (!playbackEngine || typeof playbackEngine.restoreQueueOrder !== "function") return;
    try {
      receivePlayerState(await playbackEngine.restoreQueueOrder());
      setQueue(await playbackEngine.getQueue());
    } catch (error) {
      reportFailure("Não foi possível restaurar a ordem da fila", error);
    }
  }

  async function handleToggleConsume() {
    if (!playbackEngine) return;
    try {
      receivePlayerState(
        await playbackEngine.setOptions({
          random: Boolean(playerState.random),
          repeat: Boolean(playerState.repeat),
          single: Boolean(playerState.single),
          consume: !playerState.consume,
        }),
      );
    } catch (error) {
      reportFailure("Não foi possível alterar o modo consumir", error);
    }
  }

  async function handlePlayQueueIndex(index: number) {
    if (!playbackEngine || queue.length === 0) return;
    const ids = queue.map((item) => item.trackId).filter((id): id is string => Boolean(id));
    if (ids.length === 0) return;
    await handlePlayTracks(ids, index, null);
  }

  async function handleMoveQueueItem(fromPosition: number, toPosition: number) {
    if (!playbackEngine) return;
    try {
      setQueue(await playbackEngine.moveQueueItem(fromPosition, toPosition));
    } catch (error) {
      reportFailure("Não foi possível reordenar a fila", error);
    }
  }

  async function handleRemoveQueueItem(position: number) {
    if (!playbackEngine) return;
    try {
      setQueue(await playbackEngine.removeQueueItem(position));
    } catch (error) {
      reportFailure("Não foi possível remover a faixa da fila", error);
    }
  }

  async function handleClearQueue() {
    if (!playbackEngine) return;
    try {
      setQueue(await playbackEngine.clearQueue());
      const nextState = await playbackEngine.getPlayerState().catch(() => null);
      if (nextState) receivePlayerState(nextState);
    } catch (error) {
      reportFailure("Não foi possível limpar a fila", error);
    }
  }

  async function handleSelectMpdMode(nextMode: "external" | "managed") {
    if (!playbackEngine || nextMode === mpdMode) return;
    setMpdMode(nextMode);
    setMpdTestResult(null);
    setMpdHostError(null);
    setMpdPortError(null);
    if (nextMode === "managed" && !mpdManagedAvailable) {
      notify.warning({
        title: "MPD interno indisponível",
        description: "Binário mpd não encontrado no sistema.",
      });
      return;
    }
    setMpdSaving(true);
    try {
      const saved = await playbackEngine.saveMpdSettings({ mode: nextMode });
      applyMpdSettingsSnapshot(saved);
      notify.success({
        title: nextMode === "managed" ? "MPD interno ativado" : "MPD externo ativado",
        description:
          nextMode === "managed"
            ? saved.managedRunning
              ? "Rodando."
              : "Pronto para iniciar."
            : saved.socketPath
              ? "Socket Unix configurado."
              : `${saved.host}:${saved.port}`,
      });
    } catch (error) {
      reportFailure("Não foi possível alterar o modo do MPD", error);
    } finally {
      setMpdSaving(false);
    }
  }

  async function handleSaveMpdSettings(event?: React.FormEvent) {
    event?.preventDefault();
    if (!playbackEngine) return;
    if (mpdMode === "managed") {
      if (!mpdManagedAvailable) {
        notify.warning({
          title: "MPD interno indisponível",
          description: "Binário mpd não encontrado no sistema.",
        });
        return;
      }
      setMpdSaving(true);
      try {
        const saved = await playbackEngine.saveMpdSettings({ mode: "managed" });
        applyMpdSettingsSnapshot(saved);
        setMpdTestResult(null);
        notify.success({
          title: "Configurações do MPD salvas",
          description: saved.managedRunning ? "MPD interno rodando." : "MPD interno pronto para iniciar.",
        });
      } catch (error) {
        reportFailure("Não foi possível salvar as configurações do MPD", error);
      } finally {
        setMpdSaving(false);
      }
      return;
    }
    const trimmedHost = mpdHost.trim();
    const parsedPort = Number.parseInt(mpdPort.trim(), 10);
    let hasErr = false;
    if (!isLoopbackHost(trimmedHost)) {
      setMpdHostError("Host do MPD deve usar apenas loopback (127.0.0.1, localhost ou ::1).");
      hasErr = true;
    } else {
      setMpdHostError(null);
    }
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setMpdPortError("Informe uma porta válida entre 1 e 65535.");
      hasErr = true;
    } else {
      setMpdPortError(null);
    }
    if (hasErr) return;

    setMpdSaving(true);
    try {
      const patch: MpdSettingsPatch = {
        mode: "external",
        socketPath: mpdSocketPath.trim() || null,
        host: trimmedHost,
        port: parsedPort,
        ...(mpdPassword.length > 0 ? { password: mpdPassword } : {}),
        ...(mpdMusicDirDirty ? { musicDirectory: mpdMusicDir.trim() || null } : {}),
      };
      const saved = await playbackEngine.saveMpdSettings(patch);
      applyMpdSettingsSnapshot(saved);
      setMpdTestResult(null);
      notify.success({
        title: "Configurações do MPD salvas",
        description: saved.socketPath ? "Socket Unix configurado." : `${saved.host}:${saved.port}`,
      });
    } catch (error) {
      reportFailure("Não foi possível salvar as configurações do MPD", error);
    } finally {
      setMpdSaving(false);
    }
  }

  async function handleClearMpdPassword() {
    if (!playbackEngine) return;
    setMpdSaving(true);
    try {
      const saved = await playbackEngine.saveMpdSettings({ password: null });
      applyMpdSettingsSnapshot(saved);
      notify.info({ title: "Senha do MPD removida" });
    } catch (error) {
      reportFailure("Não foi possível remover a senha do MPD", error);
    } finally {
      setMpdSaving(false);
    }
  }

  async function handleTestMpdConnection() {
    if (!playbackEngine) return;
    setMpdTesting(true);
    try {
      const result = await playbackEngine.testMpdConnection();
      setMpdTestResult(result);
      if (result.ok) {
        notify.success({
          title: "Conexão com MPD confirmada",
          description: result.banner || result.endpointLabel || "MPD pronto para reprodução.",
        });
      } else {
        notify.error({
          title: "Falha ao conectar ao MPD",
          description: result.errorMessage || "Verifique as configurações do MPD.",
        });
      }
    } catch (error) {
      reportFailure("Não foi possível testar a conexão com o MPD", error);
    } finally {
      setMpdTesting(false);
    }
  }

  async function updateIntentMode(next: IntentEngineMode) {
    setLlmBusy(true);
    try {
      const updated = engine.setIntentMode
        ? await engine.setIntentMode(next)
        : await engine.setLlmIntentEnabled(next !== "quick");
      setModelStatus(updated);
      const meta = INTENT_MODE_OPTIONS[next];
      notify.success({
        title: meta.notifyTitle,
        description: meta.notifyDescription,
      });
    } catch (error: unknown) {
      reportFailure("Não foi possível salvar a preferência", error);
    } finally {
      setLlmBusy(false);
    }
  }

  async function updateIntentLlmEnabled(next: boolean) {
    await updateIntentMode(next ? "hybrid" : "quick");
  }

  async function handleIntentModeChange(next: IntentEngineMode) {
    if (llmBusy || next === activeIntentMode) return;
    if (next === "quick") {
      await updateIntentMode("quick");
      return;
    }
    const isModelReady = Boolean(
      modelStatus?.installed &&
      modelStatus?.llama_server_available !== false &&
      modelStatus?.can_load !== false,
    );
    if (isModelReady || engineMode === "demo") {
      await updateIntentMode(next);
      return;
    }
    const description = !modelStatus
      ? 'Status do modelo local indisponível. Verifique Configurações na seção "Modelo local (opcional)".'
      : modelStatus.installed && modelStatus.llama_server_available === false
        ? 'O binário llama-server não foi encontrado. Instale-o em Configurações na seção "Modelo local (opcional)".'
        : modelStatus.installed && modelStatus.can_load === false
          ? "RAM livre insuficiente para carregar o modelo local. O modo Quick continua ativo normalmente."
          : `O modelo local não está instalado. Abra Configurações e clique em "Baixar modelo" para ativar o modo ${INTENT_MODE_OPTIONS[next].label}.`;
    notify.info({
      id: "intent-mode:model-unavailable",
      title: "Modo Quick ativo (modelo local indisponível)",
      description,
    });
  }

  function resolveBatchTrackIds(batchId: string): string[] {
    const doneJobs = downloadJobs
      .filter((j) => (j.batchId ?? j.album_batch_id) === batchId && j.status === "done")
      .sort((a, b) => (a.track_number ?? 0) - (b.track_number ?? 0));
    const cachedTracks = Array.from(trackCache.values());
    const ids: string[] = [];
    for (const job of doneJobs) {
      if (job.trackId) {
        ids.push(job.trackId);
        continue;
      }
      const match = findLibraryTrackForTitle(job.query, cachedTracks, job.output_path);
      if (match?.id) {
        ids.push(match.id);
      }
    }
    return ids;
  }

  function resolveMessageTrackIds(msg: AppChatMessage): string[] {
    if (msg.status !== "confirmed") return [];
    const chosen = msg.chosenCandidateId ? msg.results?.find((r) => r.id === msg.chosenCandidateId) : undefined;
    const candidates = [
      chosen?.similar_track_title,
      chosen?.title,
      msg.planTitle,
      msg.normalizedQuery,
    ].filter((v): v is string => Boolean(v && v.trim()));

    const cachedTracks = Array.from(trackCache.values());
    for (const title of candidates) {
      const libMatch = findLibraryTrackForTitle(title, cachedTracks);
      if (libMatch) return [libMatch.id];
    }

    const doneJob = downloadJobs.find((job) => {
      if (job.status !== "done") return false;
      const qNorm = normalizeText(job.query);
      return candidates.some((c) => {
        const cNorm = normalizeText(c);
        return cNorm.length >= 3 && (qNorm === cNorm || qNorm.includes(cNorm) || cNorm.includes(qNorm));
      });
    });
    if (doneJob) {
      return [doneJob.output_path || doneJob.query || doneJob.job_id];
    }
    return [];
  }

  const tracksById = trackCache;

  useEffect(() => {
    if (engineMode === "api" && connection !== "connected") return;
    if (!engine.getTracksByIds) return;
    const missingIds = new Set<string>();
    for (const item of queue) {
      if (item.trackId && !trackCache.has(item.trackId)) missingIds.add(item.trackId);
    }
    for (const grp of dupes) {
      for (const copy of grp.copies) {
        if (copy.track_id && !trackCache.has(copy.track_id)) missingIds.add(copy.track_id);
      }
    }
    for (const job of downloadJobs) {
      if (job.trackId && !trackCache.has(job.trackId)) missingIds.add(job.trackId);
    }
    if (missingIds.size === 0) return;
    let cancelled = false;
    void engine
      .getTracksByIds([...missingIds])
      .then((fetched) => {
        if (!cancelled) mergeTracksIntoCache(fetched);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [engine, engineMode, connection, queue, dupes, downloadJobs, trackCache, mergeTracksIntoCache]);

  useEffect(() => {
    if (engineMode === "api" && connection !== "connected") return;
    const queries = new Set<string>();
    for (const msg of messages) {
      if (msg.role !== "app" || msg.status !== "confirmed") continue;
      if (resolveMessageTrackIds(msg).length > 0) continue;
      const chosen = msg.chosenCandidateId ? msg.results?.find((r) => r.id === msg.chosenCandidateId) : undefined;
      const rawQ = (msg.normalizedQuery ?? chosen?.similar_track_title ?? msg.planTitle ?? chosen?.title ?? "").trim();
      const q = rawQ.split(/\s*[—–-]\s*/)[0].trim() || rawQ;
      if (q) queries.add(q);
    }
    if (queries.size === 0) return;
    let cancelled = false;
    void Promise.all(
      [...queries].map((q) =>
        engine
          .queryLibrary({ q }, { limit: 5 })
          .then((res) => res.items)
          .catch(() => [] as Track[]),
      ),
    ).then((batches) => {
      if (cancelled) return;
      const flat = batches.flat();
      if (flat.length > 0) mergeTracksIntoCache(flat);
    });
    return () => {
      cancelled = true;
    };
  }, [engine, engineMode, connection, messages, trackCache, downloadJobs, mergeTracksIntoCache]);

  const displayQueue = useMemo(
    () =>
      queue.map((item) => {
        if (!item.trackId) return item;
        const cached = tracksById.get(item.trackId);
        if (!cached) return item;
        if (cached.title === item.title && cached.artist === item.artist) return item;
        return { ...item, title: cached.title, artist: cached.artist };
      }),
    [queue, tracksById],
  );

  const matchedQueueEntry =
    (clock.songId ? queue.find((item) => getQueueItemSongId(item) === clock.songId) : undefined) ??
    (clock.trackId ? queue.find((item) => item.trackId === clock.trackId) : undefined) ??
    (!clock.songId && !clock.trackId ? queue[0] : undefined);
  const activeTrackId = matchedQueueEntry?.trackId ?? clock.trackId ?? playerState.trackId ?? null;
  const matchedLibraryTrack = activeTrackId ? tracksById.get(activeTrackId) : undefined;
  const currentPlayingTrack = matchedLibraryTrack
    ? {
        title: matchedLibraryTrack.title,
        artist: matchedLibraryTrack.artist,
        coverRef: matchedLibraryTrack.coverRef ?? null,
        durationSec: matchedLibraryTrack.duration_sec ?? matchedQueueEntry?.durationSec ?? null,
      }
    : matchedQueueEntry
      ? {
          title: matchedQueueEntry.title,
          artist: matchedQueueEntry.artist,
          coverRef: null,
          durationSec: matchedQueueEntry.durationSec ?? null,
        }
      : null;

  useCoverPalette(currentPlayingTrack?.coverRef ?? null);

  useMediaSession({
    enabled: Boolean(playbackEngine) && enableMediaSession,
    status: clock.state,
    track: currentPlayingTrack
      ? {
          title: currentPlayingTrack.title,
          artist: currentPlayingTrack.artist,
          album: matchedLibraryTrack?.album ?? null,
          coverRef: currentPlayingTrack.coverRef,
        }
      : null,
    onPlay: () => {
      if (!playbackEngine) return;
      setPlaybackAttempted(true);
      void playbackEngine.resume().then(receivePlayerState).catch((error: unknown) =>
        reportFailure("Falha ao retomar a reprodução", error),
      );
    },
    onPause: () => {
      if (!playbackEngine) return;
      void playbackEngine.pause().then(receivePlayerState).catch((error: unknown) =>
        reportFailure("Falha ao pausar a reprodução", error),
      );
    },
    onNext: () => void handleNextTrack(),
    onPrev: () => void handlePrevTrack(),
    onSeek: (sec) => void handleSeekTrack(sec),
  });

  const togglePlayPauseRef = useRef(handleTogglePlayPause);
  togglePlayPauseRef.current = handleTogglePlayPause;

  useEffect(() => {
    if (page !== "player" || !playbackEngine) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== " " && event.code !== "Space") return;
      if (event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          tag === "BUTTON" ||
          tag === "A" ||
          target.isContentEditable ||
          target.closest('[contenteditable="true"]')
        ) {
          return;
        }
      }
      const hasActiveQueue = Boolean(activeTrackId) || queue.length > 0;
      if (!hasActiveQueue || clock.state === "offline") return;
      event.preventDefault();
      void togglePlayPauseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [page, playbackEngine, activeTrackId, clock.state, queue.length]);

  const hasTrackOrQueue = Boolean(activeTrackId) || queue.length > 0;
  const hasActionablePlayerError =
    playerState.errorCode === "LIBRARY_OUTSIDE_MPD" ||
    (playbackAttempted && clock.state === "offline");
  const showNowPlayingBar =
    !isMobileViewport && page !== "player" && Boolean(playbackEngine) && (hasTrackOrQueue || hasActionablePlayerError);
  const showMobileMiniPlayer =
    isMobileViewport &&
    page !== "player" &&
    !mobileFullPlayerOpen &&
    Boolean(playbackEngine) &&
    (hasTrackOrQueue || hasActionablePlayerError);
  const isSidebarCollapsed = isMobileViewport ? !menuOpen : sidebarCollapsed;

  useEffect(() => {
    if (!isMobileViewport) {
      setMobileFullPlayerOpen(false);
      setMobileQueueSheetOpen(false);
      if (page === "downloads") {
        setPage("chat");
      }
    }
  }, [isMobileViewport, page]);

  useEffect(() => {
    if (
      page === "chat" ||
      page === "library" ||
      page === "downloads" ||
      page === "duplicates" ||
      page === "history"
    ) {
      previousMobilePageRef.current = page;
    }
  }, [page]);

  const incompleteLibraryTracks = mobileIncompleteTracks;
  const invalidAlbumEntries = useMemo(
    () => findInvalidAlbumTracks(organizeAlbumTracks),
    [organizeAlbumTracks],
  );
  const normalizableEntries = useMemo(
    () => findNormalizableTracks(organizeAlbumTracks),
    [organizeAlbumTracks],
  );

  const mobileHeaderTitle =
    page === "chat"
      ? "Chat"
      : page === "library"
        ? "Biblioteca"
        : page === "downloads"
          ? "Downloads"
          : page === "duplicates"
            ? "Organizar"
            : page === "history"
              ? "Histórico"
              : page === "settings"
                ? "Configurações"
                : page === "notifications"
                  ? "Notificações"
                  : "Player";

  const mobileHeaderAction: MobileHeaderAction | null =
    page === "library"
      ? {
          label: "Sincronizar biblioteca",
          icon: "sync",
          busy: refreshing,
          onClick: () => void refreshActivePage("library"),
        }
      : page === "chat"
        ? {
            label: "Nova conversa",
            icon: "new-chat",
            onClick: () => void startNewConversation(),
          }
        : null;

  const mobileActiveNavTab: MobileNavTab | null =
    page === "chat" ||
    page === "library" ||
    page === "downloads" ||
    page === "duplicates" ||
    page === "history"
      ? page
      : null;

  const handleMobileNavigate = useCallback((tab: MobileNavTab) => {
    if (tab === "downloads") {
      setPage("downloads");
      setMenuOpen(false);
      return;
    }
    void navigate(tab);
  }, []);

  const handleLibraryViewModeChangeMobile = useCallback((next: LibraryViewMode) => {
    handleLibraryViewModeChange(next);
  }, []);

  const handleNavigateOrganizeTags = useCallback(() => {
    setOrganizeSubTab("tags");
    void navigate("duplicates");
  }, []);

  const libraryActionsRef = useRef({
    engine,
    preferredFormat,
    navigate,
    openAlbumPlan,
    handleTogglePlayPause,
    handleNavigateNewDownload,
    handleSaveTrackTags,
    handleUndoTrackTags,
    prepareTrashTracksPlan,
    startTrackSubstitution,
    handleComposerSubmit,
    prepareCoverBackfillPlan,
    handlePlayTracks,
    handleEnqueueTracks,
    runWithMusicFolderGuard,
  });
  libraryActionsRef.current = {
    engine,
    preferredFormat,
    navigate,
    openAlbumPlan,
    handleTogglePlayPause,
    handleNavigateNewDownload,
    handleSaveTrackTags,
    handleUndoTrackTags,
    prepareTrashTracksPlan,
    startTrackSubstitution,
    handleComposerSubmit,
    prepareCoverBackfillPlan,
    handlePlayTracks,
    handleEnqueueTracks,
    runWithMusicFolderGuard,
  };

  const libraryQueryFn = useCallback(
    (flt: Parameters<typeof engine.queryLibrary>[0], opts: Parameters<typeof engine.queryLibrary>[1]) =>
      libraryActionsRef.current.engine.queryLibrary(flt, opts),
    [],
  );
  const libraryTrackIdsFn = useCallback(
    (flt?: Parameters<typeof engine.queryLibrary>[0], opts?: { signal?: AbortSignal }) => {
      const eng = libraryActionsRef.current.engine;
      if (eng.queryLibraryTrackIds) return eng.queryLibraryTrackIds(flt, opts);
      return eng.queryLibrary(flt, { limit: 500, signal: opts?.signal }).then((r) => r.items.map((t) => t.id));
    },
    [],
  );
  const librarySuggestMetadataFn = useCallback(
    (field: Parameters<typeof engine.suggestMetadata>[0], q: string) =>
      libraryActionsRef.current.engine.suggestMetadata(field, q),
    [],
  );
  const librarySuggestMbFn = useCallback(
    (
      trackId: string,
      overrides?: { title?: string; artist?: string; album?: string; forceRefresh?: boolean },
    ) => libraryActionsRef.current.engine.suggestMusicBrainzMetadata(trackId, overrides),
    [],
  );
  const librarySaveTagsFn = useCallback(
    (trackId: string, patch: TrackTagsPatch) =>
      libraryActionsRef.current.handleSaveTrackTags(trackId, patch),
    [],
  );
  const libraryUndoTagsFn = useCallback(
    (activityId: string) => libraryActionsRef.current.handleUndoTrackTags(activityId),
    [],
  );
  const libraryBulkPlanFn = useCallback((bulkPlan: BulkEditPlan, tracks: Track[]) => {
    setPlan({ type: "bulk_edit", bulkPlan, tracks });
  }, []);
  const libraryTrashTracksFn = useCallback((tracks: Track[]) => {
    void libraryActionsRef.current.prepareTrashTracksPlan(tracks);
  }, []);
  const libraryReplaceTrackFn = useCallback((track: Track) => {
    libraryActionsRef.current.startTrackSubstitution({
      trackId: track.id,
      title: track.title,
      artist: track.artist,
      album: track.album || undefined,
    });
  }, []);
  const libraryRedownloadMissingFn = useCallback((track: Track) => {
    void libraryActionsRef.current.handleComposerSubmit(`${track.artist} ${track.title}`.trim(), "track");
  }, []);
  const libraryRemoveMissingFn = useCallback((track: Track) => {
    setPlan({ type: "remove_index", track });
  }, []);
  const libraryCoverBackfillFn = useCallback(() => {
    void libraryActionsRef.current.prepareCoverBackfillPlan();
  }, []);
  const libraryPlayTracksFn = useCallback((trackIds: string[], startIndex?: number) => {
    void libraryActionsRef.current.handlePlayTracks(trackIds, startIndex ?? 0);
  }, []);
  const libraryEnqueueTracksFn = useCallback((trackIds: string[], mode: EnqueueMode) => {
    void libraryActionsRef.current.handleEnqueueTracks(trackIds, mode);
  }, []);
  const libraryNavigateNewDownloadFn = useCallback(() => {
    libraryActionsRef.current.handleNavigateNewDownload();
  }, []);
  const libraryTogglePlayPauseFn = useCallback(() => {
    void libraryActionsRef.current.handleTogglePlayPause();
  }, []);
  const libraryOpenFullPlayerFn = useCallback(() => {
    setMobileFullPlayerOpen(true);
  }, []);
  const libraryImportSearchFn = useCallback(
    async (entry: { artist: string; title: string }) => {
      const q = `${entry.artist} ${entry.title}`.trim();
      return libraryActionsRef.current.engine.search(
        q,
        5,
        undefined,
        false,
        activeChatIdRef.current,
      );
    },
    [],
  );
  const libraryImportStartDownloadFn = useCallback(
    async (payload: { artist: string; title: string; videoId: string }) => {
      const actions = libraryActionsRef.current;
      const job = await actions.runWithMusicFolderGuard(
        `a importação de ${payload.title}`,
        () =>
          actions.engine.startDownload({
            query: `${payload.artist} - ${payload.title}`.trim(),
            source_url: `https://www.youtube.com/watch?v=${payload.videoId}`,
            title: payload.title,
            artist: payload.artist,
            format: actions.preferredFormat,
            chatId: activeChatIdRef.current,
          }),
      );
      setDownloadJobs((current) =>
        [job, ...current.filter((item) => item.job_id !== job.job_id)].slice(0, 40),
      );
      if (job.status === "done" || String(job.status) === "completed") {
        setLibraryRefreshSignal((n) => n + 1);
      }
      return job;
    },
    [],
  );
  const libraryDownloadMissingTracksFn = useCallback(
    (candidate: AlbumCandidate, releaseId: string | null, missingPositions: number[]) => {
      const actions = libraryActionsRef.current;
      const rawCand = candidate as AlbumCandidate & { release_group_id?: string };
      const rgId = (rawCand.id || rawCand.release_group_id || "").trim();
      const normalizedCand: AlbumCandidate = {
        ...rawCand,
        id: rgId,
      };
      const userMsgId = makeId("user");
      const appMsgId = makeId("app");
      const reqId = makeId("req");
      const albumLabel = normalizedCand.title || "álbum";
      const artistSuffix = normalizedCand.artist ? ` — ${normalizedCand.artist}` : "";
      activeTurnRequestIdRef.current = reqId;
      shouldPersistChatRef.current = true;
      const nowIso = new Date().toISOString();
      setMessages((prev) => [
        ...prev.map((m) => (m.role === "app" ? { ...m, collapsed: true } : m)),
        {
          id: userMsgId,
          role: "user",
          text: `Baixar faltantes de “${albumLabel}”${artistSuffix}`,
          mode: "album",
          timestamp: nowIso,
        },
        {
          id: appMsgId,
          role: "app",
          requestId: reqId,
          userMessageId: userMsgId,
          command: `Baixar faltantes de “${albumLabel}”${artistSuffix}`,
          text: "",
          rawQuery: `Baixar faltantes de “${albumLabel}”${artistSuffix}`,
          normalizedQuery: albumLabel,
          mode: "album",
          status: "pending",
          collapsed: false,
          intentSlotsHint: {
            album: albumLabel,
            artist: normalizedCand.artist || undefined,
          },
          loading: true,
          planKind: "album",
          planTitle: albumLabel,
          summary: `Planejando ${missingPositions.length} ${missingPositions.length === 1 ? "faixa faltante" : "faixas faltantes"} de “${albumLabel}”`,
          timestamp: nowIso,
        },
      ]);
      void actions.navigate("chat");
      void actions.openAlbumPlan(normalizedCand, {
        messageId: appMsgId,
        requestId: reqId,
        releaseId: releaseId ?? undefined,
        include: missingPositions,
        albumOverride: normalizedCand.title,
        artistOverride: normalizedCand.artist,
      });
    },
    [],
  );

  const resizeMobileTextarea = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
  }, []);

  useEffect(() => {
    if (!isMobileViewport || page !== "chat") return;
    const el = composerInputRef.current;
    if (el && el instanceof HTMLTextAreaElement) {
      resizeMobileTextarea(el);
    }
  }, [draft, isMobileViewport, page, resizeMobileTextarea]);

  const isAppReady =
    !(engineMode === "api" && !engineOverride && connection === "connecting") &&
    musicFolderChecked &&
    (!musicFolderStatus || musicFolderStatus.valid);
  const entrance = useAppEntrance(isAppReady);
  const entranceActive = entrance.staggerActive;

  if (engineMode === "api" && !engineOverride && connection === "connecting" && entrance.phase === "done") {
    return <BootLoadingScreen label="Conectando ao motor…" />;
  }

  if (!musicFolderChecked && typeof engine.getMusicFolderStatus === "function") {
    return <BootLoadingScreen label="Verificando pasta de músicas…" />;
  }

  if (musicFolderStatus && !musicFolderStatus.valid) {
    return (
      <MusicFolderSetupScreen
        mode="onboarding"
        status={musicFolderStatus}
        onPickFolder={async () => {
          if (typeof engine.pickMusicFolder !== "function") {
            return null;
          }
          return engine.pickMusicFolder();
        }}
        onConfirmDefault={
          !musicFolderStatus.isSaf && typeof engine.confirmMusicFolder === "function"
            ? async () => engine.confirmMusicFolder!(null)
            : undefined
        }
        onCompleted={async (folderPath) => {
          await completeMusicFolderSetup(folderPath);
        }}
      />
    );
  }

  return (
    <>
    <AppEntranceSplash phase={entrance.phase} statusLabel={entrance.statusLabel} />
    <div
      className={`app-shell${entrance.isReadyClass ? " app-ready" : ""}${isSidebarCollapsed ? " sidebar-collapsed" : ""}${isMobileViewport ? " is-mobile" : ""}${showMobileMiniPlayer ? " has-mobile-miniplayer" : ""}${playerFocusMode && page === "player" && !isMobileViewport ? " player-focus-mode" : ""}`}
    >
      {!isMobileViewport && (
        <>
          <AmbientBackdrop fixed />
          <aside
        ref={sidebarRef}
        id="primary-sidebar"
        className={`sidebar${entranceActive ? " enter-el" : ""}${menuOpen ? " mobile-open" : ""}${isSidebarCollapsed ? " collapsed" : ""}`}
        style={entranceActive ? ({ "--ex": "-16px", "--ey": "0px", "--ed": "0ms" } as Record<string, string>) : undefined}
        role={menuOpen ? "dialog" : undefined}
        aria-modal={menuOpen || undefined}
        aria-label={menuOpen ? "Menu principal" : undefined}
      >
        <div className="sidebar-head">
          <a
            className="brand"
            href="#home"
            onClick={(e) => {
              e.preventDefault();
              void startNewConversation();
            }}
          >
            <UdeckLogo size={23} showWordmark={!isSidebarCollapsed} playing={clock.isPlaying} />
            <span className="sidebar-beta-tag hide-col">{engineMode === "demo" ? "DEMO" : "BETA"}</span>
          </a>
          <button
            type="button"
            className="sidebar-collapse-btn"
            aria-label={isSidebarCollapsed ? "Expandir barra lateral" : "Recolher barra lateral"}
            title={isSidebarCollapsed ? "Expandir barra lateral" : "Recolher barra lateral"}
            aria-expanded={!isSidebarCollapsed}
            onClick={() => {
              if (isMobileViewport) {
                setMenuOpen((current) => !current);
              } else {
                setSidebarCollapsed((current) => !current);
              }
            }}
          >
            {!isSidebarCollapsed ? <PanelLeftClose size={17} aria-hidden="true" /> : <PanelLeftOpen size={17} aria-hidden="true" />}
          </button>
        </div>
        <nav id="primary-navigation" aria-label="Navegação principal">
          <button
            type="button"
            className={`primary-button sidebar-new-chat-btn ${page === "chat" && activeChatId === null ? "active" : ""}`}
            aria-label="Nova conversa"
            title="Nova conversa"
            aria-current={page === "chat" && activeChatId === null ? "page" : undefined}
            onClick={() => void startNewConversation()}
          >
            <MessageSquarePlus size={18} />
            <span>Nova conversa</span>
          </button>
          {destinations.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${page === item.id ? "active" : ""}`}
              aria-label={item.label}
              title={item.label}
              aria-current={page === item.id ? "page" : undefined}
              onClick={() => void navigate(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.id === "player" && clock.isPlaying && (
                <span className="eq-bars" role="img" aria-label="Tocando">
                  <i />
                  <i />
                  <i />
                </span>
              )}
              {item.count && <small>{item.count}</small>}
            </button>
          ))}
          {!isWideDesktop && (
            <button
              type="button"
              className={`nav-item ${downloadsDrawerOpen ? "active" : ""}`}
              data-testid="sidebar-downloads-item"
              aria-label="Downloads"
              title="Downloads"
              onClick={() => {
                setDownloadsDrawerOpen(true);
                setMenuOpen(false);
              }}
            >
              <Download />
              <span>Downloads</span>
              {activeDownloadCount > 0 && <span className="status-dot" aria-label="Downloads em andamento" />}
              {topLevelDownloadCount > 0 && <small>{topLevelDownloadCount}</small>}
            </button>
          )}
        </nav>
        <ChatSidebarSection
          chats={recentChats}
          totalChats={totalChats}
          activeChatId={activeChatId}
          isChatPage={page === "chat"}
          onSelectChat={(chatId) => void openExistingChat(chatId)}
          onRenameChat={handleRenameChat}
          onDeleteChat={handleDeleteChat}
          onLoadAllChats={async () => {
            const res = await engine.listChats({ limit: 200 });
            return res.items;
          }}
        />
        <div className="sidebar-bottom">
          <button
            type="button"
            className={`nav-item ${page === "settings" ? "active" : ""}`}
            aria-label="Configurações"
            title="Configurações"
            onClick={() => void navigate("settings")}
          >
            <Settings />
            <span>Configurações</span>
            {availableAppUpdate && (
              <span
                data-testid="settings-update-badge"
                aria-label="Atualização disponível"
                className="ml-auto inline-block h-2 w-2 shrink-0 rounded-full bg-accent"
              />
            )}
          </button>
          <div className="local-status">
            <div className="local-status-row">
              <span className="status-dot" />
              <span className="flex-1">
                {engineMode === "demo"
                  ? "Dados simulados"
                  : connection === "connected"
                    ? "API local conectada"
                    : connection === "connecting"
                      ? "Conectando à API local"
                      : "API local desconectada"}
              </span>
            </div>
            <div className="local-status-privacy">
              <ShieldCheck size={12} aria-hidden="true" />
              <span>Arquivos ficam no dispositivo</span>
            </div>
          </div>
          {engineMode === "api" && connection === "disconnected" && (
            <button
              type="button"
              className="secondary-button w-full mt-2 min-h-[44px] text-[12px]"
              onClick={() => void retryConnection(true)}
            >
              Reconectar API
            </button>
          )}
          {engineMode === "demo" && (
            <small className="demo-hint block mt-2 text-[11px] text-text-muted px-2">
              Dica: pesquise “falha simulada” para testar nova tentativa.
            </small>
          )}
        </div>
      </aside>
          {menuOpen && <div className="scrim" aria-hidden="true" onClick={() => setMenuOpen(false)} />}
        </>
      )}

      <main className="main-area">
        {isMobileViewport ? (
          <MobileHeader
            title={mobileHeaderTitle}
            showBack={page === "settings" || page === "notifications"}
            onBack={() => void navigate(previousMobilePageRef.current)}
            showNotifications={page !== "notifications"}
            unreadNotifications={unreadNotificationCount}
            onOpenNotifications={() => {
              notify.markAllRead();
              void navigate("notifications");
            }}
            showSettings={page !== "settings"}
            hasAppUpdate={Boolean(availableAppUpdate)}
            onOpenSettings={() => void navigate("settings")}
            action={mobileHeaderAction}
            playing={clock.isPlaying}
            engineMode={page === "chat" && capabilities.llm ? activeIntentMode : undefined}
            engineBusy={llmBusy}
            onToggleEngine={
              page === "chat" && capabilities.llm
                ? () => void handleIntentModeChange(activeIntentMode === "quick" ? "hybrid" : "quick")
                : undefined
            }
          />
        ) : (
          <header className="topbar">
            <span className="topbar-note ml-auto">
              <ShieldCheck size={15} /> Seus arquivos ficam no dispositivo
            </span>
          </header>
        )}

        <div className="workspace-body">
          <div className="workspace-main">
            {page === "chat" && (
              <section className="chat-page" aria-label="Conversa">
                {replaceTarget && (
                  <div
                    className="w-[min(720px,calc(100%-48px))] mx-auto mt-3 mb-1 px-3.5 py-2 rounded-[10px] border border-accent bg-surface flex items-center justify-between gap-3 shrink-0"
                    role="status"
                    data-testid="replace-target-banner"
                  >
                    <span className="text-[13px] text-text truncate">
                      Substituindo:{" "}
                      <strong>
                        {replaceTarget.artist
                          ? `${replaceTarget.artist} — ${replaceTarget.title}`
                          : replaceTarget.title}
                      </strong>
                    </span>
                    <button
                      type="button"
                      className="secondary-button min-h-[44px] px-3 text-[12px] shrink-0"
                      onClick={() => setReplaceTarget(null)}
                    >
                      Cancelar
                    </button>
                  </div>
                )}
                {messages.length === 0 ? (
                  <div className="conversation">
                    <div className="welcome">
                      <div className="welcome-icon-wrap">
                        <span className="welcome-icon-glow" aria-hidden="true" />
                        <div className="welcome-icon glass-card">
                          <UdeckLogo size={28} showWordmark={false} playing={clock.isPlaying} />
                        </div>
                      </div>
                      <p className="eyebrow">Sua música, organizada</p>
                      <h1>O que vamos ouvir?</h1>
                      <p className="welcome-copy">
                        Busque uma música, encontre um álbum completo ou peça as últimas faixas de um artista.
                      </p>
                      <div className="suggestions">
                        <button type="button" className="sug-card glass-card" onClick={() => void handleComposerSubmit("Under Pressure Queen")}>
                          <span className="sug-top">
                            <span className="sug-label"><Search size={13} aria-hidden="true" /> Buscar</span>
                            <ArrowUpRight size={14} className="sug-arrow" aria-hidden="true" />
                          </span>
                          <small>“Under Pressure Queen”</small>
                        </button>
                        <button
                          type="button"
                          className="sug-card glass-card"
                          onClick={() => void handleComposerSubmit("baixar álbum Fear of the Dark de Iron Maiden", "album")}
                        >
                          <span className="sug-top">
                            <span className="sug-label"><Disc3 size={13} aria-hidden="true" /> Álbum</span>
                            <ArrowUpRight size={14} className="sug-arrow" aria-hidden="true" />
                          </span>
                          <small>“Álbum Fear of the Dark”</small>
                        </button>
                        <button type="button" className="sug-card glass-card" onClick={() => void navigate("library")}>
                          <span className="sug-top">
                            <span className="sug-label"><Library size={13} aria-hidden="true" /> Biblioteca</span>
                            <ArrowUpRight size={14} className="sug-arrow" aria-hidden="true" />
                          </span>
                          <small>“O que eu já tenho?”</small>
                        </button>
                        <button type="button" className="sug-card glass-card" onClick={() => void navigate("duplicates")}>
                          <span className="sug-top">
                            <span className="sug-label"><Copy size={13} aria-hidden="true" /> Organizar</span>
                            <ArrowUpRight size={14} className="sug-arrow" aria-hidden="true" />
                          </span>
                          <small>“Revisar duplicados”</small>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <ChatMessageList
                    messages={messages}
                    busy={busy}
                    expandedCommands={expandedCommands}
                    onToggleStepCommand={(id) =>
                      setExpandedCommands((current) => ({ ...current, [id]: !current[id] }))
                    }
                    onRetrySearch={(msg) => {
                      abortAllInFlight();
                      const nextReqId = makeId("req");
                      const ctrl = new AbortController();
                      inFlightControllersRef.current.set(nextReqId, ctrl);
                      activeTurnRequestIdRef.current = nextReqId;
                      updateAppMessageById(msg.id, (m) => ({
                        ...m,
                        requestId: nextReqId,
                        status: "pending",
                        loading: true,
                        errorMessage: undefined,
                        reasoning: undefined,
                        reasoningDurationMs: undefined,
                        sources: undefined,
                      }));
                      void executeTurnForMessage(msg.id, nextReqId, msg.normalizedQuery, msg.mode, "", {
                        refresh: true,
                        signal: ctrl.signal,
                      });
                    }}
                    onShowAnyway={(msg) => {
                      updateAppMessage(msg.id, msg.requestId, (m) => ({
                        ...m,
                        showAnyway: true,
                      }));
                    }}
                    onDownloadResult={(msg, result) => {
                      if (msg.status !== "pending" || msg.collapsed) return;
                      setPlan({
                        type: "download",
                        result,
                        messageId: msg.id,
                        requestId: msg.requestId,
                        ...(replaceTarget ? { replaceTarget } : {}),
                      });
                    }}
                    onReopenMessage={handleReopenMessage}
                    onRetryLive={(msg, tag) => {
                      void handleRejectCandidates(msg, msg.results ?? [], tag);
                    }}
                    onSelectAlbumArtist={(msg, artistName) => {
                      abortAllInFlight();
                      const nextReqId = makeId("req");
                      const ctrl = new AbortController();
                      inFlightControllersRef.current.set(nextReqId, ctrl);
                      activeTurnRequestIdRef.current = nextReqId;
                      updateAppMessageById(msg.id, (m) => ({
                        ...m,
                        requestId: nextReqId,
                        loading: true,
                      }));
                      void runAlbumFlowForMessage(msg.id, nextReqId, msg.normalizedQuery, artistName, {
                        ...msg.intentSlotsHint,
                        signal: ctrl.signal,
                      }).finally(() => {
                        inFlightControllersRef.current.delete(nextReqId);
                      });
                    }}
                    onToggleOtherAlbumTypes={(msgId) => {
                      updateAppMessageById(msgId, (m) => ({ ...m, showOtherTypes: !m.showOtherTypes }));
                    }}
                    onSelectAlbumCandidate={(msg, cand) => {
                      if (msg.status !== "pending" || msg.collapsed) return;
                      void openAlbumPlan(cand, {
                        messageId: msg.id,
                        requestId: msg.requestId,
                        exclude: msg.intentSlotsHint?.exclude,
                        include: msg.intentSlotsHint?.include,
                        range: msg.intentSlotsHint?.range,
                        inferredSlots: msg.intentSlotsHint?.inferred,
                        proposalSource: msg.intentSlotsHint?.source,
                      });
                    }}
                    onUpdateEmptyAlbumArtist={(msgId, artist) => {
                      updateAppMessageById(msgId, (m) => ({
                        ...m,
                        intentSlotsHint: {
                          ...(m.intentSlotsHint ?? {}),
                          artist: artist.trim() || undefined,
                        },
                      }));
                    }}
                    onRetryEmptyAlbumSearch={(msg, artist) => {
                      abortAllInFlight();
                      const nextReqId = makeId("req");
                      const ctrl = new AbortController();
                      inFlightControllersRef.current.set(nextReqId, ctrl);
                      activeTurnRequestIdRef.current = nextReqId;
                      updateAppMessageById(msg.id, (m) => ({
                        ...m,
                        requestId: nextReqId,
                        loading: true,
                      }));
                      void runAlbumFlowForMessage(msg.id, nextReqId, msg.normalizedQuery, artist, {
                        ...msg.intentSlotsHint,
                        refresh: true,
                        signal: ctrl.signal,
                      }).finally(() => {
                        inFlightControllersRef.current.delete(nextReqId);
                      });
                    }}
                    activeIntentMode={activeIntentMode}
                    onClearChat={() => void startNewConversation()}
                    onRetryWithHybrid={(msg) => {
                      void handleIntentModeChange("hybrid").then(() => {
                        abortAllInFlight();
                        const nextReqId = makeId("req");
                        const ctrl = new AbortController();
                        inFlightControllersRef.current.set(nextReqId, ctrl);
                        activeTurnRequestIdRef.current = nextReqId;
                        updateAppMessageById(msg.id, (m) => ({
                          ...m,
                          requestId: nextReqId,
                          status: "pending",
                          loading: true,
                          errorMessage: undefined,
                        }));
                        if (msg.mode === "album") {
                          void runAlbumFlowForMessage(
                            msg.id,
                            nextReqId,
                            msg.normalizedQuery,
                            msg.intentSlotsHint?.artist ?? "",
                            { ...msg.intentSlotsHint, refresh: true, signal: ctrl.signal },
                          ).finally(() => inFlightControllersRef.current.delete(nextReqId));
                        } else {
                          void executeTurnForMessage(msg.id, nextReqId, msg.normalizedQuery, msg.mode, "", {
                            refresh: true,
                            signal: ctrl.signal,
                          });
                        }
                      });
                    }}
                    onRetryEditedQuery={(msg, query, artist) => {
                      abortAllInFlight();
                      const nextReqId = makeId("req");
                      const ctrl = new AbortController();
                      inFlightControllersRef.current.set(nextReqId, ctrl);
                      activeTurnRequestIdRef.current = nextReqId;
                      updateAppMessageById(msg.id, (m) => ({
                        ...m,
                        requestId: nextReqId,
                        normalizedQuery: query,
                        status: "pending",
                        loading: true,
                        errorMessage: undefined,
                      }));
                      if (msg.mode === "album") {
                        void runAlbumFlowForMessage(msg.id, nextReqId, query, artist ?? "", {
                          ...msg.intentSlotsHint,
                          refresh: true,
                          signal: ctrl.signal,
                        }).finally(() => inFlightControllersRef.current.delete(nextReqId));
                      } else {
                        void executeTurnForMessage(msg.id, nextReqId, query, msg.mode, "", {
                          refresh: true,
                          signal: ctrl.signal,
                        });
                      }
                    }}
                    onSelectArtistCandidate={(msg, artist) => {
                      if (msg.status !== "pending" || msg.collapsed) return;
                      const needsKindChoice = Boolean(msg.planMeta?.needsKindChoice);
                      const resolvedKind = (msg.planMeta?.resolvedKind as "tracks" | "albums" | undefined) ?? "tracks";
                      const resolvedCount = Number(msg.planMeta?.resolvedCount ?? 5);
                      if (needsKindChoice) {
                        updateAppMessage(msg.id, msg.requestId, (m) => ({
                          ...m,
                          artistCandidates: [],
                          artistFuzzyFallback: false,
                          pendingLatestChoice: {
                            artist,
                            kind: resolvedKind,
                            count: resolvedCount,
                            inferredSlots: m.intentSlotsHint?.inferred ?? [],
                            proposalSource: m.intentSlotsHint?.source,
                          },
                        }));
                      } else {
                        void openLatestPlan(
                          artist,
                          resolvedKind,
                          resolvedCount,
                          msg.intentSlotsHint?.inferred ?? [],
                          msg.intentSlotsHint?.source,
                          { messageId: msg.id, requestId: msg.requestId },
                        );
                      }
                    }}
                    onSelectLatestChoice={(msg, kind) => {
                      if (!msg.pendingLatestChoice || msg.status !== "pending" || msg.collapsed) return;
                      const c = msg.pendingLatestChoice;
                      const targetCount =
                        (kind === "albums" || kind === "tracks") && (!c.count || c.count <= 1)
                          ? 5
                          : (c.count ?? 5);
                      void openLatestPlan(c.artist, kind, targetCount, c.inferredSlots, c.proposalSource, {
                        messageId: msg.id,
                        requestId: msg.requestId,
                      });
                    }}
                    onSelectClarificationOption={(msg, option) => void handleSelectClarificationOption(msg, option)}
                    onRetryBatchFailed={(batchId, msgId) => void retryBatchJobs(batchId, msgId)}
                    onRetryJob={(job) => void retrySingleDownloadJob(job)}
                    onSkipBatchFailed={(batchId, jobIds, msgId) => void skipBatchJobs(batchId, jobIds, msgId)}
                    onSearchAnotherVersion={(q) => void handleComposerSubmit(q, "track")}
                    onConnectYoutubeAndRetry={downloadPanelProps.onConnectYoutubeAndRetry}
                    downloadJobs={downloadJobs}
                    resolvingReviewJobIds={resolvingReviewJobIds}
                    onResolveReview={(jobId, action) => void handleResolveReview(jobId, action)}
                    chatEvents={chatEvents}
                    onPinArtist={(artist) => void updateChatContext({ ...chatContextRef.current, artist })}
                    onRejectCandidates={(msg, shown, tag) => void handleRejectCandidates(msg, shown, tag)}
                    onPlayTracks={
                      playbackEngine
                        ? (trackIds, startIndex) => void handlePlayTracks(trackIds, startIndex ?? 0, activeChatIdRef.current)
                        : undefined
                    }
                    onEnqueueTracks={
                      playbackEngine
                        ? (trackIds, mode) => void handleEnqueueTracks(trackIds, mode, activeChatIdRef.current)
                        : undefined
                    }
                    resolveBatchTrackIds={resolveBatchTrackIds}
                    resolveMessageTrackIds={resolveMessageTrackIds}
                    getCandidateAudioPreview={getCandidateAudioPreview}
                    getCandidateEmbed={getCandidateEmbed}
                    onCorrectIntentChip={handleCorrectIntentChip}
                    replaceTarget={replaceTarget}
                  />
                )}

                <div className="composer-wrap">
                  {(chatContext.artist || chatContext.album || chatContext.year || chatContext.preferLive) && (
                    <div className="flex flex-wrap items-center gap-2 mb-2" aria-label="Contexto da conversa">
                      {chatContext.artist && (
                        <button
                          type="button"
                          className="active-filter-chip"
                          aria-label={`Remover contexto artista ${chatContext.artist}`}
                          onClick={() => void updateChatContext({ ...chatContext, artist: null })}
                        >
                          <span>Artista: {chatContext.artist}</span>
                          <X size={14} aria-hidden="true" />
                        </button>
                      )}
                      {chatContext.album && (
                        <button
                          type="button"
                          className="active-filter-chip"
                          aria-label={`Remover contexto álbum ${chatContext.album}`}
                          onClick={() => void updateChatContext({ ...chatContext, album: null })}
                        >
                          <span>Álbum: {chatContext.album}</span>
                          <X size={14} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  )}
                  {!isMobileViewport ? (
                    <>
                      <form
                        className="composer"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleComposerSubmit();
                        }}
                      >
                        <input
                          ref={composerInputRef as React.RefObject<HTMLInputElement>}
                          aria-label="Mensagem"
                          placeholder={
                            inputMode === "album"
                              ? "Nome do álbum (ex: Fear of the Dark)…"
                              : inputMode === "latest"
                                ? "Nome do artista (ex: Polyphia)…"
                                : "Busque uma música, álbum ou novidades de um artista…"
                          }
                          value={draft}
                          onCompositionStart={() => {
                            isComposingRef.current = true;
                          }}
                          onCompositionEnd={() => {
                            isComposingRef.current = false;
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && (e.nativeEvent.isComposing || isComposingRef.current)) {
                              e.preventDefault();
                            }
                          }}
                          onChange={(e) => setDraft(e.target.value)}
                        />
                        {inputMode === "album" && (
                          <input
                            aria-label="Artista (opcional)"
                            placeholder="Artista (opcional)"
                            value={artistInput}
                            onChange={(e) => setArtistInput(e.target.value)}
                            className="mt-2 border-t border-border pt-2 text-[14px]"
                          />
                        )}
                        <div className="flex items-center gap-2 flex-wrap pt-2" role="group" aria-label="Modo do pedido">
                          {([
                            { id: "track", label: "Música" },
                            ...(implementedModeSet.has("album") ? [{ id: "album" as const, label: "Álbum" }] : []),
                            { id: "latest", label: "Últimas" },
                          ] as const).map((chip) => {
                            const active = inputMode === chip.id;
                            return (
                              <button
                                key={chip.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => {
                                  if (active) {
                                    setInputMode(null);
                                    setModePinned(false);
                                  } else {
                                    setInputMode(chip.id);
                                  }
                                }}
                                className={`composer-chip glass-control min-h-[44px] px-3.5 rounded-full border text-[13px] font-medium transition-colors ${
                                  active
                                    ? "is-active border-accent text-accent bg-accent-soft"
                                    : "border-border text-text-muted bg-bg hover:border-border-strong hover:text-text"
                                }`}
                              >
                                {chip.label}
                              </button>
                            );
                          })}
                          {inputMode !== null && (
                            <button
                              type="button"
                              aria-pressed={modePinned}
                              aria-label={modePinned ? "Desafixar modo" : "Fixar modo"}
                              title={modePinned ? "Modo fixado para os próximos envios" : "Fixar modo"}
                              onClick={() => setModePinned((current) => !current)}
                              className={`min-h-[44px] min-w-[44px] px-2.5 rounded-full border inline-flex items-center justify-center gap-1 text-[12px] ${
                                modePinned
                                  ? "border-accent text-accent bg-accent-soft"
                                  : "border-border text-text-muted bg-bg hover:border-border-strong hover:text-text"
                              }`}
                            >
                              {modePinned ? <Pin size={14} /> : <PinOff size={14} />}
                              <span>{modePinned ? "Fixado" : "Fixar"}</span>
                            </button>
                          )}
                        </div>
                        <div className="composer-footer">
                          {capabilities.llm && (
                            <IntentModeSegmentedControl
                              activeMode={activeIntentMode}
                              disabled={llmBusy}
                              groupTestId="intent-mode-toggle"
                              buttonTestIdPrefix="intent-mode"
                              onSelect={(mode) => void handleIntentModeChange(mode)}
                            />
                          )}
                          <span className="mock-hint">
                            {engineMode === "demo"
                              ? "modo demonstração"
                              : `API local · ${activeIntentMeta.label}`}
                          </span>
                          {!isWideDesktop && hasDownloads && (
                            <button
                              type="button"
                              data-testid="composer-downloads-trigger"
                              aria-label={`Abrir downloads (${topLevelDownloadCount})`}
                              className="secondary-button min-h-[44px] px-3 inline-flex items-center gap-2 text-[12px]"
                              onClick={() => setDownloadsDrawerOpen(true)}
                            >
                              <Download size={15} />
                              <span>{topLevelDownloadCount}</span>
                              {activeDownloadCount > 0 && <span className="status-dot" aria-label="Em andamento" />}
                            </button>
                          )}
                          <button
                            className="send-button"
                            aria-label="Buscar"
                            disabled={!draft.trim() || (engineMode === "api" && connection !== "connected")}
                          >
                            <ArrowUp size={19} />
                          </button>
                        </div>
                      </form>
                      <p className="composer-disclaimer">
                        {engineMode === "demo"
                          ? "Ações simuladas. Nenhum arquivo será alterado."
                          : "Downloads e alterações de arquivos só seguem após confirmação."}
                      </p>
                    </>
                  ) : (
                    <form
                      className="composer mobile-composer"
                      data-testid="mobile-composer"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleComposerSubmit();
                      }}
                    >
                      <div
                        className="mobile-seg-tabs"
                        role="group"
                        aria-label="Modo de busca"
                      >
                        {([
                          { id: "track", label: "Música", icon: Music2 },
                          { id: "album", label: "Álbum", icon: Disc3 },
                          { id: "latest", label: "Últimas", icon: Clock },
                        ] as const).map((chip) => {
                          const active = inputMode === chip.id;
                          const Icon = chip.icon;
                          return (
                            <button
                              key={chip.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => {
                                if (active) {
                                  setInputMode(null);
                                  setModePinned(false);
                                } else {
                                  setInputMode(chip.id);
                                }
                              }}
                              className={`mobile-seg-tab ${active ? "is-active" : ""}`}
                            >
                              <Icon size={14} aria-hidden="true" />
                              <span>{chip.label}</span>
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex items-end gap-2">
                        <div className="min-w-0 flex-1">
                          {inputMode === "album" ? (
                            <div className="mobile-comp-dual">
                              <div className="mobile-field-wrap">
                                <Disc3 size={15} className="shrink-0 text-text-muted" aria-hidden="true" />
                                <input
                                  ref={composerInputRef as React.RefObject<HTMLInputElement>}
                                  type="text"
                                  enterKeyHint="search"
                                  aria-label="Álbum"
                                  placeholder="Álbum..."
                                  value={draft}
                                  onCompositionStart={() => {
                                    isComposingRef.current = true;
                                  }}
                                  onCompositionEnd={() => {
                                    isComposingRef.current = false;
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" && !e.shiftKey) {
                                      e.preventDefault();
                                      isComposingRef.current = false;
                                      void handleComposerSubmit();
                                    }
                                  }}
                                  onChange={(e) => setDraft(e.target.value)}
                                />
                                {draft && (
                                  <button
                                    type="button"
                                    className="mobile-field-clear"
                                    aria-label="Limpar álbum"
                                    onClick={() => setDraft("")}
                                  >
                                    <X size={12} aria-hidden="true" />
                                  </button>
                                )}
                              </div>
                              <div className="mobile-field-wrap">
                                <User size={15} className="shrink-0 text-text-muted" aria-hidden="true" />
                                <input
                                  type="text"
                                  enterKeyHint="search"
                                  aria-label="Artista (opcional)"
                                  placeholder="Artista"
                                  value={artistInput}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" && !e.shiftKey) {
                                      e.preventDefault();
                                      void handleComposerSubmit();
                                    }
                                  }}
                                  onChange={(e) => setArtistInput(e.target.value)}
                                />
                                {artistInput && (
                                  <button
                                    type="button"
                                    className="mobile-field-clear"
                                    aria-label="Limpar artista"
                                    onClick={() => setArtistInput("")}
                                  >
                                    <X size={12} aria-hidden="true" />
                                  </button>
                                )}
                              </div>
                            </div>
                          ) : (
                            <div className="mobile-field-wrap">
                              {inputMode === "latest" ? (
                                <Clock size={15} className="shrink-0 text-text-muted" aria-hidden="true" />
                              ) : (
                                <Search size={15} className="shrink-0 text-text-muted" aria-hidden="true" />
                              )}
                              <textarea
                                ref={composerInputRef as React.RefObject<HTMLTextAreaElement>}
                                rows={1}
                                enterKeyHint="send"
                                aria-label="Mensagem"
                                placeholder={
                                  inputMode === "latest"
                                    ? "Artista para novidades..."
                                    : "Buscar música ou artista..."
                                }
                                value={draft}
                                onCompositionStart={() => {
                                  isComposingRef.current = true;
                                }}
                                onCompositionEnd={() => {
                                  isComposingRef.current = false;
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && !e.shiftKey) {
                                    e.preventDefault();
                                    isComposingRef.current = false;
                                    void handleComposerSubmit();
                                  }
                                }}
                                onChange={(e) => {
                                  setDraft(e.target.value);
                                  resizeMobileTextarea(e.currentTarget);
                                }}
                              />
                              {draft && (
                                <button
                                  type="button"
                                  className="mobile-field-clear"
                                  aria-label="Limpar busca"
                                  onClick={() => setDraft("")}
                                >
                                  <X size={12} aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        <button
                          type="submit"
                          className="send-button h-[48px] w-[48px] shrink-0"
                          aria-label="Buscar"
                          disabled={!draft.trim() || (engineMode === "api" && connection !== "connected")}
                        >
                          <ArrowUp size={20} />
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </section>
            )}

            {page !== "chat" && (
              <div className={`content-scroll ${page === "library" ? "library-content-host" : ""}${page === "player" && !isMobileViewport ? " player-content-host" : ""}`}>
                {page === "player" && (
                  <PlayerView
                    state={playerState}
                    queue={displayQueue}
                    tracksById={tracksById}
                    entranceActive={entranceActive}
                    focusMode={playerFocusMode}
                    onToggleFocusMode={(next) => setPlayerFocusMode((cur) => (next !== undefined ? next : !cur))}
                    onPlayIndex={(idx) => void handlePlayQueueIndex(idx)}
                    onTogglePlayPause={() => void handleTogglePlayPause()}
                    onNext={() => void handleNextTrack()}
                    onPrev={() => void handlePrevTrack()}
                    onSeek={(sec) => void handleSeekTrack(sec)}
                    onVolumeChange={(vol) => void handleSetVolume(vol)}
                    onToggleRepeat={() => void handleToggleRepeat()}
                    onToggleRandom={() => void handleToggleRandom()}
                    onToggleConsume={() => void handleToggleConsume()}
                    onMoveItem={(fromPos, toPos) => void handleMoveQueueItem(fromPos, toPos)}
                    onRemoveItem={(pos) => void handleRemoveQueueItem(pos)}
                    onClearQueue={() => void handleClearQueue()}
                    onEditCurrentTrack={(t) => setPlayerEditingTrack(t)}
                    onChangeCurrentCover={(t) => setPlayerCoverTrack(t)}
                    onNavigateLibrary={() => void navigate("library")}
                    onNavigateSettings={() => {
                      void navigate("settings");
                      window.setTimeout(() => {
                        const el = mpdSectionRef.current;
                        if (el && typeof el.scrollIntoView === "function") {
                          el.scrollIntoView({ behavior: "smooth", block: "nearest" });
                        }
                      }, 50);
                    }}
                  />
                )}

                {page === "library" && (
                  <section className="content-page library-page-shell">
                    <PageHeading
                      kicker="Sua coleção"
                      title="Biblioteca"
                      description="Músicas registradas na biblioteca local"
                      onRefresh={() => void refreshActivePage("library")}
                      refreshing={refreshing}
                      actions={
                        <div className="library-view-segmented" role="group" aria-label="Modo de visualização">
                          {(
                            [
                              { id: "list", label: "Lista" },
                              { id: "albums", label: "Álbuns" },
                              { id: "artists", label: "Artistas" },
                              { id: "grid", label: "Grade" },
                            ] as const
                          ).map((option) => {
                            const active = libraryViewMode === option.id;
                            return (
                              <button
                                key={option.id}
                                type="button"
                                className={`library-view-segment ${active ? "active" : ""}`}
                                aria-pressed={active}
                                onClick={() => handleLibraryViewModeChange(option.id)}
                              >
                                {option.label}
                              </button>
                            );
                          })}
                        </div>
                      }
                    />
                    <LibraryView
                      engineMode={engineMode === "demo" ? "demo" : "local"}
                      refreshSignal={libraryRefreshSignal}
                      entranceActive={entranceActive}
                      trackPatches={libraryTrackPatches}
                      viewMode={libraryViewMode}
                      onViewModeChange={handleLibraryViewModeChangeMobile}
                      onNavigateOrganizeTags={handleNavigateOrganizeTags}
                      queryLibrary={libraryQueryFn}
                      queryLibraryTrackIds={libraryTrackIdsFn}
                      suggestMetadata={librarySuggestMetadataFn}
                      suggestMusicBrainzMetadata={librarySuggestMbFn}
                      onSaveTrackTags={librarySaveTagsFn}
                      onUndoTrackTags={libraryUndoTagsFn}
                      onRequestBulkEditPlan={libraryBulkPlanFn}
                      onRequestTrashTracks={libraryTrashTracksFn}
                      onReplaceTrack={libraryReplaceTrackFn}
                      onRedownloadMissing={libraryRedownloadMissingFn}
                      onRequestRemoveMissing={libraryRemoveMissingFn}
                      onRequestCoverBackfill={engine.planCoverBackfill ? libraryCoverBackfillFn : undefined}
                      coverBackfillBusy={busy}
                      onTracksLoaded={mergeTracksIntoCache}
                      onPlayTracks={playbackEngine ? libraryPlayTracksFn : undefined}
                      onImportSearchTrack={libraryImportSearchFn}
                      onImportStartDownload={libraryImportStartDownloadFn}
                      onDownloadMissingTracks={libraryDownloadMissingTracksFn}
                      onEnqueueTracks={playbackEngine ? libraryEnqueueTracksFn : undefined}
                      onNavigateNewDownload={libraryNavigateNewDownloadFn}
                      activeTrackId={activeTrackId}
                      isPlaying={clock.isPlaying}
                      onTogglePlayPause={libraryTogglePlayPauseFn}
                      onOpenFullPlayer={libraryOpenFullPlayerFn}
                      onScrollActivity={setMobileLibraryScrolling}
                    />
                  </section>
                )}

                {page === "downloads" && (
                  <section className="content-page mobile-downloads-page">
                    {hasDownloads ? (
                      <DownloadQueuePanel variant="page" {...downloadPanelProps} />
                    ) : (
                      <div className="empty-panel">
                        <Download />
                        <h2>Nenhum download</h2>
                        <p>Seus downloads ativos e concluídos aparecem aqui.</p>
                      </div>
                    )}
                  </section>
                )}

                {page === "duplicates" && (
                  <section className="content-page">
                    <PageHeading
                      kicker="Revisão assistida"
                      title="Duplicados"
                      description="Compare as cópias. Você decide o que acontece."
                      onRefresh={() => void refreshActivePage("duplicates")}
                      refreshing={refreshing}
                    />
                    <div
                      className={
                        isMobileViewport
                          ? "mb-3 grid grid-cols-2 gap-1 rounded-[12px] border border-border bg-surface p-1 sm:grid-cols-4"
                          : "mb-4 inline-grid grid-cols-3 gap-1 rounded-[12px] border border-border bg-surface p-1"
                      }
                      role="tablist"
                      aria-label="Organizar biblioteca"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={organizeSubTab === "duplicates"}
                        onClick={() => setOrganizeSubTab("duplicates")}
                        className={`min-h-[44px] rounded-[8px] px-3 text-[13px] font-medium transition-colors duration-200 ease-out ${
                          organizeSubTab === "duplicates"
                            ? "bg-surface-raised text-accent"
                            : "text-text-muted hover:text-text"
                        }`}
                      >
                        Duplicados ({dupes.length})
                      </button>
                      {isMobileViewport && (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={organizeSubTab === "tags"}
                          onClick={() => setOrganizeSubTab("tags")}
                          className={`min-h-[44px] rounded-[8px] px-3 text-[13px] font-medium transition-colors duration-200 ease-out ${
                            organizeSubTab === "tags"
                              ? "bg-surface-raised text-accent"
                              : "text-text-muted hover:text-text"
                          }`}
                        >
                          Tags ({incompleteTagsCount})
                        </button>
                      )}
                      <button
                        type="button"
                        role="tab"
                        aria-selected={organizeSubTab === "albums"}
                        onClick={() => setOrganizeSubTab("albums")}
                        className={`min-h-[44px] rounded-[8px] px-3 text-[13px] font-medium transition-colors duration-200 ease-out ${
                          organizeSubTab === "albums"
                            ? "bg-surface-raised text-accent"
                            : "text-text-muted hover:text-text"
                        }`}
                      >
                        Álbuns ({invalidAlbumEntries.length})
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={organizeSubTab === "normalize"}
                        onClick={() => setOrganizeSubTab("normalize")}
                        className={`min-h-[44px] rounded-[8px] px-3 text-[13px] font-medium transition-colors duration-200 ease-out ${
                          organizeSubTab === "normalize"
                            ? "bg-surface-raised text-accent"
                            : "text-text-muted hover:text-text"
                        }`}
                      >
                        Normalizar ({normalizableEntries.length})
                      </button>
                    </div>
                    {organizeSubTab === "normalize" ? (
                      <OrganizeNormalizeView
                        entries={normalizableEntries}
                        applying={normalizingTitles}
                        onApply={handleNormalizeTitles}
                      />
                    ) : organizeSubTab === "albums" ? (
                      invalidAlbumEntries.length === 0 ? (
                        <div className="empty-panel">
                          <Check />
                          <h2>Nenhum álbum avulso para limpar</h2>
                          <p>Nenhuma música com álbum de 1 faixa ou álbum igual ao título.</p>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-3">
                          <div className="flex items-center justify-between gap-2 rounded-[12px] border border-border bg-surface px-3 py-2.5">
                            <span className="text-[13px] text-text-muted">
                              {invalidAlbumEntries.length}{" "}
                              {invalidAlbumEntries.length === 1 ? "faixa encontrada" : "faixas encontradas"}
                            </span>
                            <button
                              type="button"
                              disabled={cleaningInvalidAlbums}
                              className="primary-button min-h-[40px] px-3.5 text-[12.5px] disabled:opacity-45"
                              onClick={() =>
                                void handleClearInvalidAlbums(invalidAlbumEntries.map((e) => e.track))
                              }
                            >
                              {cleaningInvalidAlbums
                                ? "Limpando…"
                                : `Limpar todos (${invalidAlbumEntries.length})`}
                            </button>
                          </div>
                          <div className="flex flex-col divide-y divide-border rounded-[12px] border border-border bg-surface">
                            {invalidAlbumEntries.map(({ track }) => (
                              <div
                                key={track.id}
                                className="flex min-h-[58px] items-center justify-between gap-3 px-3 py-2"
                              >
                                <div className="min-w-0 flex-1">
                                  <p className="truncate text-[14px] font-medium text-text">{track.title}</p>
                                  <p className="truncate text-[12px] text-text-muted">
                                    {track.artist || "Artista desconhecido"} · Álbum: {track.album}
                                  </p>
                                  <span className="text-[11px] text-accent">Álbum com 1 música</span>
                                </div>
                                <button
                                  type="button"
                                  disabled={cleaningInvalidAlbums}
                                  className="secondary-button min-h-[40px] shrink-0 px-3 text-[12px] disabled:opacity-45"
                                  onClick={() => void handleClearInvalidAlbums([track])}
                                >
                                  Limpar
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )
                    ) : isMobileViewport && organizeSubTab === "tags" ? (
                      incompleteLibraryTracks.length === 0 ? (
                        <div className="empty-panel">
                          <Check />
                          <h2>Todas as tags estão completas</h2>
                          <p>Nenhuma faixa com metadados pendentes.</p>
                        </div>
                      ) : (
                        <div className="flex flex-col divide-y divide-border rounded-[12px] border border-border bg-surface">
                          {incompleteLibraryTracks.map((track) => (
                            <div key={track.id} className="flex min-h-[56px] items-center justify-between gap-3 px-3 py-2">
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-[14px] font-medium text-text">{track.title}</p>
                                <p className="truncate text-[12px] text-text-muted">
                                  {track.artist || "Artista desconhecido"}
                                </p>
                              </div>
                              <button
                                type="button"
                                className="secondary-button min-h-[44px] shrink-0 px-3 text-[12px]"
                                onClick={() => setOrganizeEditingTracks([track])}
                              >
                                Editar
                              </button>
                            </div>
                          ))}
                        </div>
                      )
                    ) : (
                      <>
                    {(dupes ?? []).length === 0 && (
                      <div className="empty-panel">
                        <Copy />
                        <h2>Nenhum grupo de duplicados</h2>
                        <p>Não encontramos grupos para revisar.</p>
                      </div>
                    )}
                    {(dupes ?? []).map((group) => {
                      const copies = Array.isArray(group.copies) ? group.copies : [];
                      const suggestedTrash = Array.isArray(group.suggested_trash_indices)
                        ? group.suggested_trash_indices
                        : copies.map((c) => c.index).filter((idx) => idx !== group.rule_winner_index);
                      return (
                      <div key={group.group_id}>
                        <div className="duplicate-toolbar">
                          <span>
                            1 grupo · confiança: {group.confidence_tier === "high" ? "alta" : "possível"}
                            {` (${(group.verdict?.confidence ?? 0).toFixed(2)})`}
                          </span>
                          <span className="tier">Sinais: {(group.signals ?? []).join(" · ") || "—"}</span>
                        </div>
                        <div className="duplicate-grid">
                          {copies.map((copy) => {
                            const keep = copy.index === group.rule_winner_index;
                            const path = copy.track_id ? trackCache.get(copy.track_id)?.path : undefined;
                            return (
                              <article
                                key={`${group.group_id}-${copy.index}`}
                                className={`duplicate-card ${keep ? "winner" : "candidate"}`}
                              >
                                <div className="duplicate-label">
                                  {keep ? (
                                    <>
                                      <Check size={15} /> Manter
                                    </>
                                  ) : (
                                    <>
                                      <Trash2 size={15} /> Candidata à lixeira
                                    </>
                                  )}
                                </div>
                                <div className="dupe-art">
                                  <Music2 size={25} />
                                </div>
                                <h3>
                                  {copy.title || "Sem título"} — {copy.artist || "Desconhecido"}
                                </h3>
                                <p>{path ?? `Cópia ${copy.index + 1} · caminho local disponível no plano`}</p>
                                <div className="dupe-meta">
                                  <span>
                                    {copy.codec || "audio"} · {copy.bitrate_kbps ?? 0} kbps
                                  </span>
                                  <span>{((copy.file_size_bytes ?? 0) / 1_000_000).toFixed(1)} MB</span>
                                </div>
                              </article>
                            );
                          })}
                        </div>
                        <div className="verdict">
                          <span className="verdict-icon">
                            <Zap size={17} />
                          </span>
                          <div>
                            <strong>Vencedora pelas regras determinísticas</strong>
                            <p>{group.verdict?.reason ?? ""} A sugestão não executa nenhuma ação.</p>
                          </div>
                        </div>
                        <div className="action-checks">
                          {suggestedTrash.length === 0 ? (
                            <small role="status">Nenhuma ação segura recomendada para este grupo.</small>
                          ) : (
                            <>
                              <label>
                                <input
                                  type="checkbox"
                                  checked={trashSelectedByGroup[group.group_id] ?? true}
                                  onChange={(event) =>
                                    setTrashSelectedByGroup((current) => ({
                                      ...current,
                                      [group.group_id]: event.target.checked,
                                    }))
                                  }
                                />{" "}
                                Mover a cópia candidata para .trash
                              </label>
                              <small>Reversível por 30 dias · nada é apagado</small>
                            </>
                          )}
                          <button
                            type="button"
                            className="primary-button"
                            disabled={!(trashSelectedByGroup[group.group_id] ?? true) || busy || suggestedTrash.length === 0}
                            onClick={() => void prepareDuplicatePlan(group)}
                          >
                            Revisar plano
                          </button>
                        </div>
                      </div>
                      );
                    })}
                      </>
                    )}
                    {organizeEditingTracks && organizeEditingTracks.length > 0 && (
                      <TrackTagEditorDrawer
                        tracks={organizeEditingTracks}
                        suggestMetadata={(field, q) => engine.suggestMetadata(field, q)}
                        suggestMusicBrainzMetadata={(trackId, overrides) => engine.suggestMusicBrainzMetadata(trackId, overrides)}
                        onClose={() => setOrganizeEditingTracks(null)}
                        onSaveSingle={handleSaveTrackTags}
                        onUndoSingle={handleUndoTrackTags}
                        onRequestBulkConfirm={(bulkPlan, targetTracks) => {
                          setOrganizeEditingTracks(null);
                          setPlan({ type: "bulk_edit", bulkPlan, tracks: targetTracks });
                        }}
                      />
                    )}
                  </section>
                )}

                {page === "history" && (
                  <section className="content-page">
                    <PageHeading
                      kicker="Atividade local"
                      title="Histórico"
                      description="Acompanhe ações locais e reverta quando necessário."
                      onRefresh={() => void refreshActivePage("history")}
                      refreshing={refreshing}
                    />
                    <div className="filter-row flex flex-wrap items-center justify-between gap-2" role="group" aria-label="Filtrar histórico">
                      <div className="flex flex-wrap items-center gap-2">
                        {["Tudo", "Downloads", "Limpeza", "Edições"].map((item) => (
                          <button
                            key={item}
                            type="button"
                            className={filter === item ? "selected" : ""}
                            aria-pressed={filter === item}
                            onClick={() => setFilter(item)}
                          >
                            {item}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="secondary-button min-h-[44px]"
                        disabled={busy || (activity.length === 0 && archivedThreads.length === 0)}
                        onClick={() => setPlan({ type: "clear_history" })}
                      >
                        Limpar histórico
                      </button>
                    </div>
                    {archivedThreads.length > 0 && (
                      <div className="history-group mb-6" data-testid="archived-threads-history">
                        <h3>Conversas arquivadas</h3>
                        <div className="history-group-list">
                        {archivedThreads.map((thread) => {
                          const open = expandedArchivedId === thread.id;
                          return (
                            <div key={thread.id} className="border-b border-border py-2">
                              <button
                                type="button"
                                className="w-full min-h-[44px] flex items-center justify-between gap-3 text-left"
                                aria-expanded={open}
                                onClick={() => setExpandedArchivedId(open ? null : thread.id)}
                              >
                                <span className="text-[13px] font-medium text-text truncate">{thread.title}</span>
                                <span className="text-[11px] text-text-muted shrink-0">
                                  {thread.messages.length} {thread.messages.length === 1 ? "mensagem" : "mensagens"}
                                </span>
                              </button>
                              {open && (
                                <div className="grid gap-1.5 pt-2 pl-3 border-l border-border">
                                  {thread.messages.map((m) => (
                                    <div key={m.id} className="text-[12px] text-text-muted">
                                      <strong className="text-text">{m.role === "user" ? "Você:" : "Udeck:"}</strong>{" "}
                                      <span>{m.role === "user" ? m.text : (m.summary || m.outcome || m.text)}</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                        </div>
                      </div>
                    )}
                    <div className="history-group">
                      <h3>Atividade recente</h3>
                      <div className="history-group-list">
                      {activity
                        .filter(
                          (entry) =>
                            filter === "Tudo" ||
                            (filter === "Downloads" && entry.action === "download") ||
                            (filter === "Limpeza" && ["move_to_trash", "cleanup"].includes(entry.action)) ||
                            (filter === "Edições" && ["rename", "write_tags", "embed_cover"].includes(entry.action)),
                        )
                        .map((entry) => (
                          <HistoryRow
                            key={entry.id}
                            icon={
                              entry.action === "download" ? (
                                <Download />
                              ) : entry.action === "move_to_trash" || entry.action === "cleanup" ? (
                                <Trash2 />
                              ) : (
                                <Undo2 />
                              )
                            }
                            title={activityTitle(entry)}
                            detail={entry.undone ? "Ação desfeita" : activityDetail(entry, engineMode === "demo")}
                            time={formatTime(entry.created_at)}
                            undo={
                              entry.action !== "download" && !entry.undone
                                ? () => {
                                    void engine
                                      .undoActivity(entry.id)
                                      .then((undoneEntry) => {
                                        setActivity((current) =>
                                          current.map((item) => (item.id === undoneEntry.id ? undoneEntry : item)),
                                        );
                                        setLibraryRefreshSignal((n) => n + 1);
                                        notify.success({
                                          title: "Ação desfeita",
                                          description:
                                            engineMode === "demo" ? "Registro revertido na demonstração." : "Registro revertido.",
                                        });
                                      })
                                      .catch((error: unknown) => reportFailure("Não foi possível desfazer", error));
                                  }
                                : undefined
                            }
                          />
                        ))}
                      </div>
                    </div>
                  </section>
                )}

                {page === "settings" && (
                  <section className="content-page">
                    <PageHeading
                      kicker="Preferências"
                      title="Configurações"
                      description="Preferências do cliente desktop."
                    />
                    <AppUpdatesSection
                      engine={engine}
                      settings={appUpdateSettings}
                      availableUpdate={availableAppUpdate}
                      onSettingsChange={setAppUpdateSettings}
                      onAvailableUpdateChange={setAvailableAppUpdate}
                    />
                    {capabilities.llm && (
                      <div className="settings-card">
                        <div>
                          <strong>Modo de conversa</strong>
                          <span>{activeIntentMeta.settingsSubtitle}</span>
                        </div>
                        <IntentModeSegmentedControl
                          activeMode={activeIntentMode}
                          disabled={llmBusy}
                          groupTestId="settings-intent-mode-toggle"
                          buttonTestIdPrefix="settings-intent-mode"
                          onSelect={(mode) => void handleIntentModeChange(mode)}
                        />
                      </div>
                    )}
                    <div className="settings-card">
                      <div>
                        <strong>Idioma das explicações</strong>
                        <span>Idioma usado nas explicações de intenção do Trace.</span>
                      </div>
                      <select
                        aria-label="Idioma das explicações de intenção"
                        value={intentExplanationLocale}
                        onChange={(event) => {
                          const next = event.target.value as "pt" | "en";
                          setIntentExplanationLocale(next);
                          saveIntentExplanationLanguage(next);
                        }}
                      >
                        <option value="pt">Português</option>
                        <option value="en">English</option>
                      </select>
                    </div>
                    <div className="settings-card">
                      <div>
                        <strong>Depuração das buscas MusicBrainz</strong>
                        <span>Registra no log local as etapas e os motivos de correspondência da busca de metadados.</span>
                      </div>
                      <label
                        data-testid="settings-mb-debug-label"
                        className="flex min-h-[44px] w-full sm:w-auto items-center justify-between sm:justify-end gap-3 cursor-pointer select-none rounded-[8px] border border-border/60 bg-surface-raised/40 px-3 py-2"
                      >
                        <span className="text-[13px] text-text">Ativar logs</span>
                        <input
                          type="checkbox"
                          aria-label="Ativar logs de busca MusicBrainz"
                          className="h-5 w-5 shrink-0 cursor-pointer accent-[var(--color-accent)]"
                          checked={musicBrainzDebugEnabled}
                          disabled={musicBrainzDebugBusy || !engine.saveMusicBrainzDebugSettings}
                          onChange={(event) => {
                            if (!engine.saveMusicBrainzDebugSettings) return;
                            const next = event.target.checked;
                            setMusicBrainzDebugBusy(true);
                            void engine.saveMusicBrainzDebugSettings(next)
                              .then((saved) => setMusicBrainzDebugEnabled(saved.enabled))
                              .catch(() => notify.error({ title: "Não foi possível salvar a configuração" }))
                              .finally(() => setMusicBrainzDebugBusy(false));
                          }}
                        />
                      </label>
                    </div>
                    <div className="settings-card">
                      <div>
                        <strong>Fonte de dados e conexão</strong>
                        <span>
                          {engineMode === "demo"
                            ? "Modo demonstração ativo com dados simulados."
                            : connection === "connected"
                              ? "API local conectada."
                              : connection === "connecting"
                                ? "Verificando API local…"
                                : "API local desconectada."}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {connection !== "connected" && (
                          <button
                            type="button"
                            className="secondary-button min-h-[44px]"
                            onClick={() => void retryConnection(true)}
                            disabled={connection === "connecting"}
                          >
                            Tentar conexão
                          </button>
                        )}
                        {engineMode !== "demo" ? (
                          <button type="button" className="secondary-button min-h-[44px]" onClick={chooseDemo}>
                            Usar demonstração
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="secondary-button min-h-[44px]"
                            disabled={connection !== "connected"}
                            onClick={() => {
                              demoChosenRef.current = false;
                              setEngineMode("api");
                            }}
                          >
                            Usar API local
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="settings-card">
                      <div>
                        <strong>Pasta de músicas</strong>
                        <span
                          className="break-words"
                          title={musicFolder || undefined}
                          data-testid="settings-music-folder-value"
                        >
                          {formatMusicFolderDisplay(musicFolder, capabilities.folderPicker === "saf")}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          className="secondary-button min-h-[44px]"
                          disabled={musicFolderBusy}
                          onClick={async () => {
                            if (typeof engine.pickMusicFolder !== "function") {
                              notify.info({
                                id: "info:folder-picker-demo",
                                title: "Seleção de pasta indisponível no navegador",
                                description:
                                  "O comando vite dev roda em modo web/demo. Use pnpm --filter @udeck/desktop tauri:dev para selecionar pastas locais.",
                              });
                              return;
                            }
                            setMusicFolderBusy(true);
                            try {
                              const picked = await engine.pickMusicFolder();
                              if (picked) {
                                setMusicFolder(picked);
                                setMusicFolderStatus((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        configured: true,
                                        valid: true,
                                        path: picked,
                                        reason: null,
                                        message: null,
                                      }
                                    : prev,
                                );
                                await engine.refreshLibrary();
                                setLibraryRefreshSignal((n) => n + 1);
                                notify.success({
                                  title: "Biblioteca atualizada",
                                  description: "Pasta de músicas escaneada com sucesso.",
                                });
                              }
                            } catch (error: unknown) {
                              reportFailure("Não foi possível selecionar a pasta de músicas", error);
                            } finally {
                              setMusicFolderBusy(false);
                            }
                          }}
                        >
                          Selecionar pasta de músicas
                        </button>
                        <button
                          type="button"
                          className="secondary-button min-h-[44px]"
                          disabled={musicFolderBusy}
                          onClick={async () => {
                            setMusicFolderBusy(true);
                            try {
                              await engine.refreshLibrary();
                              setLibraryRefreshSignal((n) => n + 1);
                              notify.success({
                                title: "Biblioteca atualizada",
                                description: "Pasta de músicas escaneada com sucesso.",
                              });
                            } catch (error: unknown) {
                              reportFailure("Não foi possível escanear a pasta de músicas", error);
                            } finally {
                              setMusicFolderBusy(false);
                            }
                          }}
                        >
                          Escanear agora
                        </button>
                      </div>
                    </div>
                    {capabilities.folderPicker === "saf" && (
                      <div className="settings-card">
                        <div>
                          <strong>Reprodução em segundo plano</strong>
                          <span>
                            {batteryOptimizationIgnoring === true
                              ? "Sem restrições — o sistema não interrompe o áudio em segundo plano."
                              : batteryOptimizationIgnoring === false
                                ? "Otimizado — o sistema pode pausar o áudio com a tela apagada. Em Bateria, escolha Sem restrições."
                                : "Verificando status de otimização de bateria..."}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            className="secondary-button min-h-[44px]"
                            onClick={() => {
                              void engine.openBatterySettings?.().catch((error: unknown) =>
                                reportFailure("Não foi possível abrir as configurações de bateria", error),
                              );
                            }}
                          >
                            Abrir configurações de bateria
                          </button>
                        </div>
                      </div>
                    )}
                    <div className="settings-card">
                      <div>
                        <strong>Eventos ao vivo de downloads</strong>
                        <span>{streamStatusLabel(streamState)}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          className="secondary-button min-h-[44px]"
                          aria-pressed={liveEventsEnabled}
                          onClick={() => setLiveEventsEnabled((current) => !current)}
                        >
                          {liveEventsEnabled ? "Ativado" : "Desligado"}
                        </button>
                        {engineMode === "api" && connection === "connected" && liveEventsEnabled && (
                          <button
                            type="button"
                            className="secondary-button min-h-[44px]"
                            onClick={() => setStreamRevision((revision) => revision + 1)}
                          >
                            Reconectar eventos
                          </button>
                        )}
                      </div>
                    </div>
                    {capabilities.llm && (
                    <LlmSettingsSection
                      status={modelStatus}
                      busy={llmBusy || busy}
                      onRefresh={async () => {
                        setLlmBusy(true);
                        try {
                          setModelStatus(await engine.getModelStatus());
                        } catch (error: unknown) {
                          reportFailure("Não foi possível atualizar o status do modelo", error);
                        } finally {
                          setLlmBusy(false);
                        }
                      }}
                      onStartDownload={async () => {
                        setLlmBusy(true);
                        try {
                          const updated = await engine.startModelDownload();
                          setModelStatus(updated);
                          if (updated.installed) {
                            notify.success({
                              title: "Modelo local pronto",
                              description: "Download concluído e verificado.",
                            });
                          } else {
                            notify.info({
                              title: "Download iniciado",
                              description: "Baixando modelo local em segundo plano.",
                            });
                          }
                        } catch (error: unknown) {
                          reportFailure("Não foi possível iniciar o download do modelo", error);
                        } finally {
                          setLlmBusy(false);
                        }
                      }}
                      onCancelDownload={async () => {
                        setLlmBusy(true);
                        try {
                          const updated = await engine.cancelModelDownload();
                          setModelStatus(updated);
                          notify.info({ title: "Download cancelado" });
                        } catch (error: unknown) {
                          reportFailure("Não foi possível cancelar o download", error);
                        } finally {
                          setLlmBusy(false);
                        }
                      }}
                      onUnload={async () => {
                        setLlmBusy(true);
                        try {
                          await engine.unloadModel();
                          setModelStatus(await engine.getModelStatus());
                          notify.success({ title: "Modelo descarregado da RAM" });
                        } catch (error: unknown) {
                          reportFailure("Não foi possível descarregar o modelo", error);
                        } finally {
                          setLlmBusy(false);
                        }
                      }}
                      onDeleteModel={async () => {
                        setLlmBusy(true);
                        try {
                          const updated = await engine.deleteModel();
                          setModelStatus(updated);
                          notify.success({ title: "Modelo local removido" });
                        } catch (error: unknown) {
                          reportFailure("Não foi possível remover o modelo", error);
                        } finally {
                          setLlmBusy(false);
                        }
                      }}
                      onToggleEnabled={updateIntentLlmEnabled}
                    />
                    )}
                    <div className="settings-card">
                      <div>
                        <strong>Limpar conversa</strong>
                        <span>Remove as mensagens da conversa ativa neste dispositivo.</span>
                      </div>
                      <button
                        type="button"
                        className="secondary-button min-h-[44px]"
                        disabled={busy || messages.length === 0}
                        onClick={() => setPlan({ type: "clear_chat" })}
                      >
                        Limpar conversa
                      </button>
                    </div>
                    <div className="settings-card">
                      <div>
                        <strong>Formato preferido</strong>
                        <span>Formato de áudio para downloads futuros.</span>
                      </div>
                      <select
                        aria-label="Formato preferido"
                        value={preferredFormat}
                        onChange={(event) => setPreferredFormat(event.target.value as DownloadFormat)}
                      >
                        <option value="m4a">M4A · recomendado</option>
                        <option value="opus">Opus</option>
                        <option value="mp3">MP3</option>
                      </select>
                    </div>
                    <div className="settings-card">
                      <div>
                        <strong>Cortar capa em quadrado</strong>
                        <span>
                          Recorta capas retangulares no centro para formato quadrado em novos downloads e ao atualizar capas.
                        </span>
                      </div>
                      <label className="inline-flex items-center gap-2.5 min-h-[44px] px-2 shrink-0 cursor-pointer text-[13px] font-medium text-text">
                        <input
                          type="checkbox"
                          aria-label="Cortar capa em quadrado"
                          className="h-4 w-4 shrink-0 cursor-pointer"
                          checked={coverSquareCrop}
                          disabled={coverSettingsBusy}
                          onChange={(event) => {
                            const next = event.target.checked;
                            const prev = coverSquareCrop;
                            setCoverSquareCrop(next);
                            if (!engine.saveCoverSettings) return;
                            setCoverSettingsBusy(true);
                            void engine
                              .saveCoverSettings(next)
                              .then((saved) => {
                                setCoverSquareCrop(Boolean(saved.square_crop));
                                notify.success({
                                  title: saved.square_crop ? "Corte quadrado ativado" : "Corte quadrado desligado",
                                  description: saved.square_crop
                                    ? "Capas retangulares serão centralizadas em quadrado."
                                    : "Capas manterão a proporção original.",
                                });
                              })
                              .catch((error: unknown) => {
                                setCoverSquareCrop(prev);
                                reportFailure("Não foi possível salvar a preferência de capa", error);
                              })
                              .finally(() => setCoverSettingsBusy(false));
                          }}
                        />
                        <span>{coverSquareCrop ? "Ativado" : "Desligado"}</span>
                      </label>
                    </div>
                    <div className="settings-card">
                      <div>
                        <strong>yt-dlp</strong>
                        <span>
                          Atualize o componente de busca local.{" "}
                          {ytdlpVersion ? `Versão: ${ytdlpVersion}` : "Versão: —"}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={busy}
                        onClick={() => {
                          setBusy(true);
                          void engine
                            .updateYtdlp()
                            .then((result) => {
                              void engine.getYtdlpVersion?.().then(setYtdlpVersion).catch(() => undefined);
                              notify.success({
                                title: "yt-dlp atualizado",
                                description: result.output_lines[0] ?? "Atualização concluída.",
                              });
                            })
                            .catch((error: unknown) => reportFailure("Falha ao atualizar yt-dlp", error))
                            .finally(() => setBusy(false));
                        }}
                      >
                        Verificar atualização
                      </button>
                    </div>
                    <YouTubeCookiesSection
                      ref={ytdlpCookiesSectionRef}
                      status={ytdlpCookiesStatus}
                      busy={ytdlpCookiesBusy}
                      testing={ytdlpCookiesTesting}
                      guideOpen={ytdlpCookiesGuideOpen}
                      isMobile={capabilities.folderPicker === "saf"}
                      onToggleGuide={setYtdlpCookiesGuideOpen}
                      errorMessage={ytdlpCookiesError}
                      onTestSession={
                        engine.testYtdlpCookies
                          ? async () => {
                              setYtdlpCookiesTesting(true);
                              setYtdlpCookiesError(null);
                              try {
                                const tested = await engine.testYtdlpCookies!();
                                setYtdlpCookiesStatus(tested);
                              } catch (error) {
                                const msg = error instanceof Error ? error.message : String(error);
                                setYtdlpCookiesError(msg);
                                setYtdlpCookiesStatus((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        sessionCheckStatus: "untestable",
                                        sessionCheckMessage: msg,
                                      }
                                    : prev,
                                );
                              } finally {
                                setYtdlpCookiesTesting(false);
                              }
                            }
                          : undefined
                      }
                      onConnectAuto={
                        engine.connectYoutubeCookies
                          ? async (browser?: string) => {
                              setYtdlpCookiesBusy(true);
                              setYtdlpCookiesError(null);
                              try {
                                const next = await engine.connectYoutubeCookies!(browser);
                                await finalizeCookiesImport(next, {
                                  successTitle: "Cookies do YouTube conectados",
                                });
                              } catch (error) {
                                const msg = error instanceof Error ? error.message : String(error);
                                setYtdlpCookiesError(msg);
                                reportFailure("Falha ao extrair cookies do YouTube", error);
                              } finally {
                                setYtdlpCookiesBusy(false);
                              }
                            }
                          : undefined
                      }
                      onPickFile={async () => {
                        if (!engine.pickYtdlpCookiesFile) return;
                        setYtdlpCookiesBusy(true);
                        setYtdlpCookiesError(null);
                        try {
                          const next = await engine.pickYtdlpCookiesFile();
                          await finalizeCookiesImport(next, {
                            successTitle: "Cookies do YouTube salvos",
                          });
                        } catch (error) {
                          const msg = error instanceof Error ? error.message : String(error);
                          setYtdlpCookiesError(msg);
                          reportFailure("Falha ao importar cookies do YouTube", error);
                        } finally {
                          setYtdlpCookiesBusy(false);
                        }
                      }}
                      onSaveContent={async (content: string) => {
                        if (!engine.saveYtdlpCookies) return;
                        setYtdlpCookiesBusy(true);
                        setYtdlpCookiesError(null);
                        try {
                          const next = await engine.saveYtdlpCookies(content);
                          await finalizeCookiesImport(next, {
                            successTitle: "Cookies do YouTube salvos",
                          });
                        } catch (error) {
                          const msg = error instanceof Error ? error.message : String(error);
                          setYtdlpCookiesError(msg);
                          throw error;
                        } finally {
                          setYtdlpCookiesBusy(false);
                        }
                      }}
                      onClear={async () => {
                        if (!engine.clearYtdlpCookies) return;
                        setYtdlpCookiesBusy(true);
                        setYtdlpCookiesError(null);
                        try {
                          const next = await engine.clearYtdlpCookies();
                          setYtdlpCookiesStatus(next);
                          notify.success({
                            title: "Cookies do YouTube removidos",
                            description: "Os downloads voltarão a usar sessões anônimas.",
                          });
                        } catch (error) {
                          const msg = error instanceof Error ? error.message : String(error);
                          setYtdlpCookiesError(msg);
                          reportFailure("Falha ao remover cookies do YouTube", error);
                        } finally {
                          setYtdlpCookiesBusy(false);
                        }
                      }}
                    />
                    {!isMobileViewport && capabilities.folderPicker !== "saf" && (
                    <div
                      ref={mpdSectionRef}
                      data-testid="settings-mpd-section"
                      className="rounded-[10px] border border-border bg-surface p-4 mb-2.5 grid gap-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="grid gap-1">
                          <strong className="text-[13px] text-text">MPD (Reprodução local)</strong>
                          <span className="text-[12px] text-text-muted">
                            Conecte ao daemon MPD local por socket Unix ou endereço loopback.
                          </span>
                        </div>
                        {mpdTestResult && (
                          <span
                            className={`rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                              mpdTestResult.ok
                                ? "border-accent text-accent"
                                : "border-warning text-warning"
                            }`}
                          >
                            {mpdTestResult.ok ? "Conectado" : "Falha na conexão"}
                          </span>
                        )}
                      </div>

                      {(mpdTestResult?.libraryInsideMusicDir === false ||
                        playerState.errorCode === "LIBRARY_OUTSIDE_MPD") && (
                        <div
                          role="alert"
                          data-testid="mpd-music-dir-warning"
                          className="flex items-start gap-2.5 rounded-[10px] border border-warning bg-bg p-3 text-[12px]"
                        >
                          <TriangleAlert size={16} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
                          <div className="grid gap-1">
                            <strong className="text-warning">Biblioteca fora do music_directory do MPD</strong>
                            <p className="m-0 text-text-muted leading-relaxed">
                              Ajuste a opção <code>music_directory</code> em <code>~/.config/mpd/mpd.conf</code> para
                              apontar para a pasta pai da biblioteca local e reinicie o MPD.
                            </p>
                          </div>
                        </div>
                      )}

                      {!playbackEngine ? (
                        <p className="m-0 text-[12px] text-text-muted">
                          Reprodução via MPD disponível no modo demonstração ou quando o backend local compatível estiver ativo.
                        </p>
                      ) : (
                        <form className="grid gap-3" onSubmit={(e) => void handleSaveMpdSettings(e)}>
                          <div className="grid gap-1.5">
                            <span className="text-[12px] font-medium text-text">Modo de execução</span>
                            <div
                              role="group"
                              aria-label="Modo do MPD"
                              className="grid gap-2 sm:grid-cols-2"
                            >
                              <button
                                type="button"
                                className={`min-h-[44px] rounded-[10px] border px-3 py-2 text-left text-[12px] font-medium transition-colors ${
                                  mpdMode === "external"
                                    ? "border-accent bg-bg text-accent"
                                    : "border-border-strong bg-bg text-text-muted hover:text-text"
                                }`}
                                aria-pressed={mpdMode === "external"}
                                disabled={mpdSaving || mpdTesting}
                                onClick={() => void handleSelectMpdMode("external")}
                              >
                                MPD externo (do usuário)
                              </button>
                              <button
                                type="button"
                                className={`min-h-[44px] rounded-[10px] border px-3 py-2 text-left text-[12px] font-medium transition-colors ${
                                  mpdMode === "managed"
                                    ? "border-accent bg-bg text-accent"
                                    : "border-border-strong bg-bg text-text-muted hover:text-text"
                                }`}
                                aria-pressed={mpdMode === "managed"}
                                disabled={mpdSaving || mpdTesting}
                                onClick={() => void handleSelectMpdMode("managed")}
                              >
                                MPD interno (gerenciado pelo Udeck)
                              </button>
                            </div>
                          </div>

                          {mpdMode === "managed" ? (
                            <div
                              data-testid="mpd-managed-status"
                              className={`rounded-[10px] border bg-bg p-3 text-[12px] ${
                                !mpdManagedAvailable
                                  ? "border-warning text-warning"
                                  : "border-border text-text-muted"
                              }`}
                            >
                              {!mpdManagedAvailable ? (
                                <span>Binário mpd não encontrado no sistema</span>
                              ) : mpdManagedRunning ? (
                                <span>
                                  Status do MPD interno: <strong className="text-accent">Rodando</strong>
                                </span>
                              ) : (
                                <span>
                                  Status do MPD interno: <strong className="text-text">Pronto para iniciar</strong>
                                </span>
                              )}
                            </div>
                          ) : (
                            <>
                              <div className="grid gap-3 sm:grid-cols-2">
                                <div>
                                  <Label htmlFor="mpd-socket-input">Socket Unix (opcional)</Label>
                                  <Input
                                    id="mpd-socket-input"
                                    type="text"
                                    className="min-h-[44px]"
                                    placeholder="~/.config/mpd/socket"
                                    value={mpdSocketPath}
                                    onChange={(e) => setMpdSocketPath(e.target.value)}
                                  />
                                </div>
                                <div>
                                  <Label htmlFor="mpd-music-dir-input">music_directory (opcional)</Label>
                                  <Input
                                    id="mpd-music-dir-input"
                                    type="text"
                                    className="min-h-[44px]"
                                    placeholder={
                                      mpdMusicDirConfigured
                                        ? "Configurado (digite para alterar)"
                                        : "Pasta raiz do music_directory"
                                    }
                                    value={mpdMusicDir}
                                    onChange={(e) => {
                                      setMpdMusicDirDirty(true);
                                      setMpdMusicDir(e.target.value);
                                    }}
                                  />
                                </div>
                              </div>

                              <div className="grid gap-3 sm:grid-cols-3">
                                <div>
                                  <Label htmlFor="mpd-host-input">Host (apenas loopback)</Label>
                                  <Input
                                    id="mpd-host-input"
                                    type="text"
                                    className="min-h-[44px]"
                                    aria-invalid={Boolean(mpdHostError)}
                                    placeholder="127.0.0.1"
                                    value={mpdHost}
                                    onChange={(e) => {
                                      setMpdHost(e.target.value);
                                      if (mpdHostError) setMpdHostError(null);
                                    }}
                                  />
                                  {mpdHostError && <small className="field-error mt-1 block">{mpdHostError}</small>}
                                </div>
                                <div>
                                  <Label htmlFor="mpd-port-input">Porta</Label>
                                  <Input
                                    id="mpd-port-input"
                                    type="number"
                                    min={1}
                                    max={65535}
                                    className="min-h-[44px]"
                                    aria-invalid={Boolean(mpdPortError)}
                                    value={mpdPort}
                                    onChange={(e) => {
                                      setMpdPort(e.target.value);
                                      if (mpdPortError) setMpdPortError(null);
                                    }}
                                  />
                                  {mpdPortError && <small className="field-error mt-1 block">{mpdPortError}</small>}
                                </div>
                                <div>
                                  <Label htmlFor="mpd-password-input">Senha (opcional)</Label>
                                  <Input
                                    id="mpd-password-input"
                                    type="password"
                                    autoComplete="new-password"
                                    className="min-h-[44px]"
                                    placeholder={
                                      mpdHasPassword ? "Senha salva (deixe vazio para manter)" : "Opcional"
                                    }
                                    value={mpdPassword}
                                    onChange={(e) => setMpdPassword(e.target.value)}
                                  />
                                </div>
                              </div>
                            </>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                            <div>
                              {mpdMode === "external" && mpdHasPassword && (
                                <button
                                  type="button"
                                  className="secondary-button min-h-[44px] text-[12px]"
                                  disabled={mpdSaving || mpdTesting}
                                  onClick={() => void handleClearMpdPassword()}
                                >
                                  Remover senha
                                </button>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                className="secondary-button min-h-[44px]"
                                disabled={mpdSaving || mpdTesting}
                                onClick={() => void handleTestMpdConnection()}
                              >
                                {mpdTesting ? "Testando..." : "Testar conexão"}
                              </button>
                              <button
                                type="submit"
                                className="primary-button min-h-[44px]"
                                disabled={mpdSaving || mpdTesting || (mpdMode === "managed" && !mpdManagedAvailable)}
                              >
                                {mpdSaving ? "Salvando..." : "Salvar"}
                              </button>
                            </div>
                          </div>
                        </form>
                      )}
                    </div>
                    )}
                    <div className="settings-card">
                      <div>
                        <strong>Logs de diagnóstico</strong>
                        <span>Copie os registros de erro capturados para compartilhar ou depurar.</span>
                      </div>
                      <button
                        type="button"
                        className="secondary-button min-h-[44px]"
                        onClick={() => {
                          const bundle = notify.getErrorLogsText();
                          if (!bundle) {
                            notify.info({
                              id: "info:no-logs",
                              title: "Nenhum log de erro",
                              description: "Nenhum erro foi registrado nesta sessão.",
                            });
                            return;
                          }
                          void copyTextToClipboard(bundle).then((ok) => {
                            if (ok) {
                              setCopiedLogKey("settings");
                              window.setTimeout(
                                () => setCopiedLogKey((cur) => (cur === "settings" ? null : cur)),
                                2000,
                              );
                            }
                          });
                        }}
                      >
                        {copiedLogKey === "settings" ? "Logs copiados" : "Copiar logs de erro"}
                      </button>
                    </div>
                    <div className="settings-note">
                      <ShieldCheck />
                      <p>
                        {engineMode === "demo"
                          ? "A demonstração usa dados simulados e não altera arquivos."
                          : "As operações usam a API local. Confirme cada plano antes de baixar ou alterar arquivos."}
                      </p>
                    </div>
                  </section>
                )}

            {page === "notifications" && (
              <section className="content-page">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="eyebrow">Alertas</p>
                    <h2 className="text-[20px] font-semibold text-text">Notificações</h2>
                  </div>
                  {notifications.length > 0 && (
                    <div className="flex items-center gap-2">
                      {notifications.some((n) => n.kind === "error" || Boolean(n.errorLog)) && (
                        <button
                          type="button"
                          className="secondary-button min-h-[44px] px-3 text-[12px]"
                          onClick={() => {
                            const bundle = notifications
                              .filter((n) => n.kind === "error" || Boolean(n.errorLog))
                              .map((n) => n.errorLog || `[${new Date(n.updatedAt).toISOString()}] ${n.title}\n${n.description ?? ""}`)
                              .join("\n\n---\n\n");
                            void copyTextToClipboard(bundle).then((ok) => {
                              if (ok) {
                                setCopiedLogKey("all");
                                window.setTimeout(() => setCopiedLogKey((cur) => (cur === "all" ? null : cur)), 2000);
                              }
                            });
                          }}
                        >
                          {copiedLogKey === "all" ? "Logs copiados" : "Copiar logs"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="secondary-button min-h-[44px] px-3 text-[12px]"
                        onClick={() => notify.clearHistory()}
                      >
                        Limpar tudo
                      </button>
                    </div>
                  )}
                </div>

                {notifications.length === 0 ? (
                  <div className="empty-panel">
                    <Bell />
                    <h2>Nenhuma notificação</h2>
                    <p>Avisos de download, reprodução e edição de tags aparecem aqui.</p>
                  </div>
                ) : (
                  <div className="grid gap-2.5 pt-2">
                    {notifications.map((item) => {
                      const StatusIcon =
                        item.kind === "error" || item.kind === "warning"
                          ? TriangleAlert
                          : item.kind === "info"
                            ? Info
                            : CircleCheck;
                      const iconColor =
                        item.kind === "error"
                          ? "text-danger"
                          : item.kind === "warning"
                            ? "text-warning"
                            : "text-accent";
                      return (
                        <article
                          key={`${item.id}-${item.updatedAt}`}
                          className="flex items-start gap-3 rounded-[12px] border border-border bg-surface p-3 text-text"
                        >
                          <span className={`mt-0.5 shrink-0 ${iconColor}`} aria-hidden="true">
                            <StatusIcon size={18} />
                          </span>
                          <div className="min-w-0 flex-1 grid gap-1">
                            <div className="flex items-baseline justify-between gap-2">
                              <strong className="truncate text-[13.5px] font-semibold text-text">
                                {item.title}
                              </strong>
                              <span className="shrink-0 text-[11px] text-text-muted tabular-nums">
                                {new Date(item.updatedAt).toLocaleTimeString([], {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </span>
                            </div>
                            {item.description && (
                              <p className="text-[12.5px] text-text-muted break-words">
                                {item.description}
                              </p>
                            )}
                            {(item.errorLog || item.kind === "error") && (
                              <details className="pt-1">
                                <summary className="cursor-pointer text-[11.5px] font-medium text-text-muted hover:text-text">
                                  Ver log técnico
                                </summary>
                                <pre className="mt-1.5 max-h-40 overflow-auto rounded-[8px] border border-border bg-bg p-2 font-mono text-[11px] leading-snug text-text-muted whitespace-pre-wrap break-all">
                                  {item.errorLog || `${item.title}\n${item.description ?? ""}`}
                                </pre>
                              </details>
                            )}
                            {(item.onRetry || item.errorLog || item.kind === "error") && (
                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                {item.onRetry && (
                                  <button
                                    type="button"
                                    className="secondary-button min-h-[36px] px-3 text-[12px]"
                                    onClick={() => {
                                      void item.onRetry?.();
                                      notify.removeHistory(item.id);
                                    }}
                                  >
                                    {item.retryLabel ?? "Tentar de novo"}
                                  </button>
                                )}
                                {(item.errorLog || item.kind === "error") && (
                                  <button
                                    type="button"
                                    className="secondary-button min-h-[36px] px-3 text-[12px]"
                                    onClick={() => {
                                      const payload =
                                        item.errorLog ||
                                        `[${new Date(item.updatedAt).toISOString()}] ${item.title}\n${item.description ?? ""}`;
                                      void copyTextToClipboard(payload).then((ok) => {
                                        if (ok) {
                                          setCopiedLogKey(item.id);
                                          window.setTimeout(
                                            () => setCopiedLogKey((cur) => (cur === item.id ? null : cur)),
                                            2000,
                                          );
                                        }
                                      });
                                    }}
                                  >
                                    {copiedLogKey === item.id ? "Copiado" : "Copiar log"}
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            className="inline-grid min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-[10px] text-text-muted hover:bg-surface-raised hover:text-text"
                            aria-label="Remover notificação"
                            onClick={() => notify.removeHistory(item.id)}
                          >
                            <X size={16} aria-hidden="true" />
                          </button>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
              </div>
            )}
          </div>

          {!isMobileViewport && isWideDesktop && hasDownloads && (
            <aside className="downloads-rail" data-testid="downloads-rail" aria-label="Coluna de downloads">
              <DownloadQueuePanel variant="rail" {...downloadPanelProps} />
            </aside>
          )}
        </div>

        {showNowPlayingBar && (
          <NowPlayingBar
            state={playerState}
            queue={displayQueue}
            currentTrack={currentPlayingTrack}
            hasAttemptedPlayback={playbackAttempted}
            onTogglePlayPause={() => void handleTogglePlayPause()}
            onPrev={() => void handlePrevTrack()}
            onNext={() => void handleNextTrack()}
            onSeek={(sec) => void handleSeekTrack(sec)}
            onSetVolume={(vol) => void handleSetVolume(vol)}
            onToggleRepeat={() => void handleToggleRepeat()}
            onToggleRandom={() => void handleToggleRandom()}
            onOpenQueue={() => setQueueDrawerOpen(true)}
            onOpenPlayer={() => void navigate("player")}
            onOpenSettings={() => {
              void navigate("settings");
              window.setTimeout(() => {
                const el = mpdSectionRef.current;
                if (el && typeof el.scrollIntoView === "function") {
                  el.scrollIntoView({ behavior: "smooth", block: "nearest" });
                }
              }, 50);
            }}
          />
        )}
      </main>

      {showMobileMiniPlayer && !mobileFullPlayerOpen && !mobileQueueSheetOpen && (
        <PlayerPod
          trackId={matchedLibraryTrack?.id ?? activeTrackId ?? null}
          title={currentPlayingTrack?.title || "Nenhuma faixa em reprodução"}
          artist={currentPlayingTrack?.artist || "Artista desconhecido"}
          coverRef={currentPlayingTrack?.coverRef}
          durationSec={currentPlayingTrack?.durationSec ?? playerState.durationSec}
          isPlaying={clock.isPlaying}
          disabled={queue.length === 0 || clock.state === "offline"}
          queueCount={queue.length}
          isScrolling={mobileLibraryScrolling}
          layoutKey={page}
          onTogglePlayPause={() => void handleTogglePlayPause()}
          onPrev={() => void handlePrevTrack()}
          onNext={() => void handleNextTrack()}
          onExpand={() => setMobileFullPlayerOpen(true)}
          onOpenQueue={() => setMobileQueueSheetOpen(true)}
        />
      )}

      <BatchProgressToast
        jobs={downloadJobs}
        isMobile={isMobileViewport}
        hidden={page === "downloads" || downloadsDrawerOpen || Boolean(albumPlan)}
        onOpenDownloads={() => {
          if (isMobileViewport) {
            void navigate("downloads");
          } else if (hasDownloads) {
            setDownloadsDrawerOpen(true);
          }
        }}
      />

      <ScanProgressCard isMobile={isMobileViewport} />

      {isMobileViewport && (
        <MobileBottomNav
          activeTab={mobileActiveNavTab}
          onSelect={handleMobileNavigate}
          activeDownloadCount={activeDownloadCount}
          organizeCount={dupes.length}
          entranceActive={entranceActive}
        />
      )}

      {isMobileViewport && playbackEngine && (
        <>
          <MobileFullPlayer
            open={mobileFullPlayerOpen}
            onClose={() => setMobileFullPlayerOpen(false)}
            track={matchedLibraryTrack ?? null}
            onEditCurrentTrack={(t) => {
              setPlayerEditingTrack(t);
            }}
            title={currentPlayingTrack?.title || "Nenhuma faixa em reprodução"}
            artist={currentPlayingTrack?.artist || "Artista desconhecido"}
            album={matchedLibraryTrack?.album ?? null}
            coverRef={currentPlayingTrack?.coverRef}
            durationSec={currentPlayingTrack?.durationSec ?? playerState.durationSec}
            isPlaying={clock.isPlaying}
            status={clock.state}
            random={playerState.random}
            repeatMode={playerState.repeat ? (playerState.single ? "track" : "queue") : "off"}
            consume={playerState.consume}
            canRestoreOrder={Boolean(playerState.canRestoreOrder)}
            shuffleSeq={shuffleAnimSeq}
            queue={displayQueue}
            activeTrackId={activeTrackId}
            resolveCoverRef={(item) =>
              (item.trackId ? tracksById.get(item.trackId)?.coverRef : null) ?? null
            }
            onTogglePlayPause={() => void handleTogglePlayPause()}
            onPrev={() => void handlePrevTrack()}
            onNext={() => void handleNextTrack()}
            onSeek={(sec) => void handleSeekTrack(sec)}
            onToggleRandom={() => void handleToggleRandom()}
            onRestoreOrder={() => void handleRestoreQueueOrder()}
            onToggleRepeat={() => void handleToggleRepeat()}
            onToggleConsume={() => void handleToggleConsume()}
            onPlayIndex={(idx) => void handlePlayQueueIndex(idx)}
            onMoveQueueItem={(fromPos, toPos) => void handleMoveQueueItem(fromPos, toPos)}
            onRemoveQueueItem={(pos) => void handleRemoveQueueItem(pos)}
            onClearQueue={() => {
              const curIdx = queue.findIndex(
                (item) => Boolean(activeTrackId) && item.trackId === activeTrackId,
              );
              if (curIdx < 0 || !playbackEngine) {
                void handleClearQueue();
                return;
              }
              void (async () => {
                try {
                  let latestQueue = queue;
                  for (let i = queue.length - 1; i >= 0; i -= 1) {
                    if (i !== curIdx) {
                      latestQueue = await playbackEngine.removeQueueItem(i);
                    }
                  }
                  setQueue(latestQueue);
                } catch (error) {
                  reportFailure("Não foi possível limpar a fila", error);
                }
              })();
            }}
          />

          <MobileQueueSheet
            open={mobileQueueSheetOpen}
            onClose={() => setMobileQueueSheetOpen(false)}
            queue={displayQueue}
            activeTrackId={activeTrackId}
            consume={playerState.consume}
            onToggleConsume={() => void handleToggleConsume()}
            onPlayIndex={(idx) => void handlePlayQueueIndex(idx)}
            onMoveItem={(fromPos, toPos) => void handleMoveQueueItem(fromPos, toPos)}
            onRemoveItem={(pos) => void handleRemoveQueueItem(pos)}
            onClearQueue={() => void handleClearQueue()}
          />
        </>
      )}

      {playerEditingTrack && (
        <TrackTagEditorDrawer
          tracks={[playerEditingTrack]}
          suggestMetadata={(field, q) => engine.suggestMetadata(field, q)}
          suggestMusicBrainzMetadata={(trackId, overrides) => engine.suggestMusicBrainzMetadata(trackId, overrides)}
          onClose={() => setPlayerEditingTrack(null)}
          onSaveSingle={handleSaveTrackTags}
          onUndoSingle={handleUndoTrackTags}
          onRequestBulkConfirm={(bulkPlan, targetTracks) => {
            setPlayerEditingTrack(null);
            setPlan({ type: "bulk_edit", bulkPlan, tracks: targetTracks });
          }}
        />
      )}

      <TrackCoverSheet
        track={playerCoverTrack}
        onClose={() => setPlayerCoverTrack(null)}
      />

      {!isMobileViewport && playbackEngine && page !== "player" && (
        <QueueDrawer
          open={queueDrawerOpen}
          onOpenChange={setQueueDrawerOpen}
          queue={displayQueue}
          activeTrackId={activeTrackId}
          isPlaying={clock.isPlaying}
          onPlayIndex={(idx) => void handlePlayQueueIndex(idx)}
          onMoveItem={(fromPos, toPos) => void handleMoveQueueItem(fromPos, toPos)}
          onRemoveItem={(pos) => void handleRemoveQueueItem(pos)}
          onClearQueue={() => void handleClearQueue()}
        />
      )}

      {!isMobileViewport && !isWideDesktop && downloadsDrawerOpen && hasDownloads && (
        <div
          className="downloads-drawer-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDownloadsDrawerOpen(false);
          }}
        >
          <aside className="downloads-drawer" role="dialog" aria-modal="true" aria-label="Fila de downloads">
            <DownloadQueuePanel variant="drawer" onCloseDrawer={() => setDownloadsDrawerOpen(false)} {...downloadPanelProps} />
          </aside>
        </div>
      )}

      <Toaster hidden={page === "notifications"} />

      {plan &&
        (typeof document !== "undefined" && document.body
          ? createPortal(
              <div
                className="modal-backdrop"
                style={{ zIndex: 95 }}
                role="presentation"
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => {
                  if (e.target === e.currentTarget && !busy) cancelActivePlan();
                }}
              >
          <section ref={dialogRef} tabIndex={-1} className="plan-card" role="dialog" aria-modal="true" aria-labelledby="plan-title">
            <div className="plan-heading">
              <span>
                Plano ·{" "}
                {plan.type === "duplicates" || plan.type === "trash_tracks"
                  ? "Mover para .trash"
                  : plan.type === "embed_covers"
                    ? "Atualizar capas"
                    : plan.type === "remove_index"
                    ? "Remover do índice"
                    : plan.type === "cancel_batch"
                      ? "Cancelar lote"
                      : plan.type === "clear_history"
                        ? "Limpar histórico"
                      : plan.type === "clear_chat"
                        ? "Limpar conversa"
                        : plan.type === "bulk_edit"
                          ? "Editar tags em lote"
                          : plan.type === "retry"
                            ? "Nova tentativa"
                            : plan.type === "download" && plan.replaceTarget
                              ? "Substituir faixa"
                              : "Download"}
              </span>
              <button type="button" className="icon-button" aria-label="Cancelar" onClick={cancelActivePlan} disabled={busy}>
                <X />
              </button>
            </div>
            <h2 ref={dialogTitleRef} tabIndex={-1} id="plan-title">
              {plan.type === "duplicates"
                ? "Revisar limpeza"
                : plan.type === "trash_tracks"
                  ? "Mover para a lixeira (.trash)"
                  : plan.type === "embed_covers"
                    ? "Atualizar capas"
                    : plan.type === "remove_index"
                  ? "Remover do índice"
                  : plan.type === "cancel_batch"
                    ? "Confirmar cancelamento do lote"
                    : plan.type === "clear_history"
                      ? "Limpar registros do histórico local"
                    : plan.type === "clear_chat"
                      ? "Confirmar limpeza da conversa"
                      : plan.type === "bulk_edit"
                        ? `Editar ${plan.tracks.length} faixas`
                        : plan.type === "retry"
                          ? "Confirmar nova tentativa"
                          : plan.type === "download" && plan.replaceTarget
                            ? "Confirmar substituição"
                            : "Confirmar download"}
            </h2>
            <p>
              {plan.type === "duplicates"
                ? engineMode === "demo"
                  ? "A cópia selecionada será movida para a .trash simulada."
                  : "O arquivo listado será movido para .trash e poderá ser restaurado durante o prazo de retenção."
                : plan.type === "trash_tracks"
                  ? plan.tracks.length === 1
                    ? "1 faixa será movida para .trash (30 dias para desfazer)."
                    : `${plan.tracks.length} faixas serão movidas para .trash (30 dias para desfazer).`
                  : plan.type === "embed_covers"
                    ? plan.details.items.length === 1
                      ? "1 faixa será modificada (os arquivos de áudio serão alterados; requer acesso à rede)."
                      : `${plan.details.items.length} faixas serão modificadas (os arquivos de áudio serão alterados; requer acesso à rede).`
                    : plan.type === "remove_index"
                  ? "O registro será removido da biblioteca local. O histórico e os arquivos no disco não serão alterados."
                  : plan.type === "cancel_batch"
                    ? `Os ${plan.activeCount} downloads pendentes ou ativos deste lote serão cancelados. As faixas já concluídas permanecem na biblioteca.`
                    : plan.type === "clear_history"
                      ? "Os registros de atividade local e conversas arquivadas serão removidos. Suas músicas e arquivos na biblioteca ou na lixeira (.trash) não serão alterados."
                    : plan.type === "clear_chat"
                      ? "Todas as mensagens da conversa atual serão removidas deste dispositivo. Seus arquivos e downloads não serão afetados."
                      : plan.type === "bulk_edit"
                        ? "As alterações abaixo serão aplicadas sem mover ou renomear arquivos. Você poderá desfazer em uma única ação."
                        : plan.type === "retry"
                          ? engineMode === "demo"
                            ? "Uma nova tarefa simulada será criada para este item."
                            : "Uma nova tarefa será criada para repetir este download após sua confirmação."
                          : plan.type === "download" && plan.replaceTarget
                            ? "A versão anterior será movida para .trash (30 dias, com Desfazer) somente após o novo download concluir."
                            : engineMode === "demo"
                              ? "Este item será adicionado a uma fila de download simulada."
                              : "Este item será solicitado para download e adicionado à fila local."}
            </p>
            {plan.type === "bulk_edit" ? (
              <div className="grid gap-1.5 my-3 max-h-[220px] overflow-y-auto" data-testid="bulk-edit-diff">
                {plan.tracks.slice(0, 5).map((t) => {
                  const p = plan.bulkPlan.patch;
                  const changes: string[] = [];
                  if (p.artist !== undefined) changes.push(`Artista: ${t.artist || "—"} → ${p.artist || "—"}`);
                  if (p.albumArtist !== undefined) changes.push(`Artista do álbum: ${t.albumArtist || t.album_artist || "—"} → ${p.albumArtist || "—"}`);
                  if (p.album !== undefined) changes.push(`Álbum: ${t.album || "—"} → ${p.album || "—"}`);
                  if (p.genre !== undefined) changes.push(`Gênero: ${t.genre || "—"} → ${p.genre || "—"}`);
                  if (p.year !== undefined) changes.push(`Ano: ${t.year ?? "—"} → ${p.year ?? "—"}`);
                  if (p.labels !== undefined && p.labels.length === 0) changes.push(`Etiquetas: ${(t.labels ?? []).join(", ") || "—"} → —`);
                  if (plan.bulkPlan.addLabels?.length) changes.push(`+ Etiquetas: ${plan.bulkPlan.addLabels.join(", ")}`);
                  return (
                    <div key={t.id} className="rounded-[8px] border border-border bg-bg px-3 py-2 text-[12px]">
                      <strong className="text-text block truncate">{t.title}</strong>
                      <span className="text-text-muted">{changes.join(" · ") || "Sem alterações"}</span>
                    </div>
                  );
                })}
                {plan.tracks.length > 5 && (
                  <span className="text-[12px] text-text-muted px-1">e mais {plan.tracks.length - 5}</span>
                )}
              </div>
            ) : plan.type === "trash_tracks" ? (
              <div className="grid gap-1.5 my-3 max-h-[220px] overflow-y-auto" data-testid="trash-tracks-list">
                {plan.details.items.map((label, idx) => (
                  <div key={`${plan.tracks[idx]?.id ?? idx}`} className="plan-item my-0">
                    <Trash2 size={18} aria-hidden="true" />
                    <span className="truncate">{label}</span>
                  </div>
                ))}
              </div>
            ) : plan.type === "embed_covers" ? (
              <div className="grid gap-1.5 my-3 max-h-[220px] overflow-y-auto" data-testid="embed-covers-list">
                {plan.details.items.map((label, idx) => (
                  <div key={`${idx}-${label}`} className="plan-item my-0">
                    <Music2 size={18} aria-hidden="true" />
                    <span className="truncate">{label}</span>
                  </div>
                ))}
              </div>
            ) : plan.type === "download" && plan.replaceTarget ? (
              <div className="grid gap-2 my-4" data-testid="replace-plan-diff">
                <div className="plan-item my-0">
                  <Music2 size={18} aria-hidden="true" />
                  <div className="min-w-0 grid gap-0.5">
                    <span className="text-[11px] text-text-muted">Faixa atual (vai para .trash após concluir)</span>
                    <strong className="truncate text-text">
                      {plan.replaceTarget.artist
                        ? `${plan.replaceTarget.artist} — ${plan.replaceTarget.title}`
                        : plan.replaceTarget.title}
                    </strong>
                    {plan.replaceTarget.album && (
                      <span className="text-[11px] text-text-muted truncate">
                        Álbum: {plan.replaceTarget.album}
                      </span>
                    )}
                  </div>
                </div>
                <div className="plan-item my-0 border border-accent">
                  <Download size={18} aria-hidden="true" />
                  <div className="min-w-0 grid gap-0.5">
                    <span className="text-[11px] text-accent">Nova versão ({(preferredFormat || "m4a").toUpperCase()})</span>
                    <strong className="truncate text-text">
                      {plan.result.title}
                      {plan.result.channel ? ` · ${plan.result.channel}` : ""}
                    </strong>
                  </div>
                </div>
              </div>
            ) : (
              <div className="plan-item">
                <Music2 size={19} />
                <span>
                  {plan.type === "duplicates"
                    ? plan.details.items.join(", ")
                    : plan.type === "remove_index"
                      ? `${plan.track.title}${plan.track.artist ? ` — ${plan.track.artist}` : ""}`
                      : plan.type === "cancel_batch"
                        ? `${plan.title} · ${plan.activeCount} faixas em andamento`
                        : plan.type === "clear_history"
                          ? `${activity.length} registros e ${archivedThreads.length} conversas arquivadas`
                        : plan.type === "clear_chat"
                          ? `${messages.length} mensagens na conversa atual`
                          : plan.type === "retry"
                            ? `${plan.job.query} · ${(plan.job.format || "m4a").toUpperCase()}`
                            : plan.result.title}
                </span>
              </div>
            )}
            {plan.type === "download" && (
              <div className="grid gap-2.5 my-3" data-testid="download-plan-preview">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] text-text-muted">
                    Prévia opcional para confirmar a faixa
                  </span>
                  <button
                    type="button"
                    className="secondary-button min-h-[44px] px-3 text-[12px]"
                    aria-expanded={downloadPlanPreviewVisible}
                    onClick={() => setDownloadPlanPreviewVisible((prev) => !prev)}
                  >
                    {downloadPlanPreviewVisible ? "Ocultar prévia" : "Mostrar prévia"}
                  </button>
                </div>
                {downloadPlanPreviewVisible && (
                  <YouTubeEmbedPreview
                    candidateId={plan.result.candidate_id}
                    videoId={plan.result.id}
                    getCandidateAudioPreview={getCandidateAudioPreview}
                    getCandidateEmbed={getCandidateEmbed}
                  />
                )}
              </div>
            )}
            <div className="plan-footer">
              <button type="button" className="secondary-button" onClick={cancelActivePlan} disabled={busy}>
                Cancelar
              </button>
              <button type="button" className="primary-button" onClick={() => void confirmPlan()} disabled={busy}>
                {busy
                  ? "Processando…"
                  : plan.type === "duplicates"
                    ? "Confirmar plano"
                    : plan.type === "trash_tracks" || plan.type === "embed_covers"
                      ? "Confirmar"
                      : plan.type === "remove_index"
                      ? "Remover do índice"
                      : plan.type === "cancel_batch"
                        ? "Confirmar cancelamento"
                        : plan.type === "clear_history"
                          ? "Limpar histórico"
                        : plan.type === "clear_chat"
                          ? "Limpar conversa"
                          : plan.type === "bulk_edit"
                            ? "Aplicar alterações"
                            : plan.type === "retry"
                              ? "Confirmar nova tentativa"
                              : plan.type === "download" && plan.replaceTarget
                                ? "Confirmar"
                                : "Confirmar download"}
              </button>
            </div>
            <small className="simulated-note">
              {engineMode === "demo"
                ? "Demonstração · nenhuma ação real será executada"
                : "A ação só ocorre após sua confirmação"}
            </small>
          </section>
        </div>,
              document.body,
            )
          : (
              <div
                className="modal-backdrop"
                style={{ zIndex: 95 }}
                role="presentation"
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => {
                  if (e.target === e.currentTarget && !busy) cancelActivePlan();
                }}
              >
                <section ref={dialogRef} tabIndex={-1} className="plan-card" role="dialog" aria-modal="true" aria-labelledby="plan-title">
                  <div className="plan-heading">
                    <span>Plano</span>
                  </div>
                </section>
              </div>
            ))}

      {albumPlan && (
        <AlbumPlanCard
          state={albumPlan}
          busy={busy}
          onChangeEdition={(releaseId) => {
            if (!albumPlan.plan.release_group_id) return;
            void openAlbumPlan(
              {
                id: albumPlan.plan.release_group_id,
                title: albumPlan.plan.title,
                artist: albumPlan.plan.artist,
                year: albumPlan.plan.year,
                primary_type: "Album",
                secondary_types: [],
                score: 100,
              },
              {
                messageId: albumPlan.messageId,
                requestId: albumPlan.requestId,
                releaseId,
                inferredSlots: albumPlan.inferredSlots,
                proposalSource: albumPlan.proposalSource,
                albumOverride: albumPlan.plan.title,
                artistOverride: albumPlan.plan.artist,
              },
            );
          }}
          onUpdateSlots={(patch) => {
            if (albumPlan.messageId) {
              const target = messagesRef.current.find(
                (m): m is AppChatMessage => m.id === albumPlan.messageId && m.role === "app",
              );
              if (target?.intentSlotsHint?.diagId) {
                void engine.recordIntentDiagnostic(target.intentSlotsHint.diagId, patch).catch(() => undefined);
              }
              if (albumPlan.mode === "album") {
                void runAlbumFlowForMessage(
                  albumPlan.messageId,
                  albumPlan.requestId ?? makeId("req"),
                  patch.album ?? albumPlan.plan.title,
                  patch.artist ?? albumPlan.plan.artist,
                );
                return;
              }
              const legacyNextKind = patch.latestKind ?? albumPlan.latestKind ?? "release";
              const nextKind = legacyNextKind === "release" ? "tracks" : legacyNextKind;
              const nextCount =
                legacyNextKind === "release"
                  ? 1
                  : patch.latestCount ?? (albumPlan.latestKind === "tracks" ? albumPlan.latestCount ?? 5 : 5);
              if (patch.artist && patch.artist !== albumPlan.plan.artist) {
                void runLatestFlowForMessage(
                  albumPlan.messageId,
                  albumPlan.requestId ?? makeId("req"),
                  patch.artist,
                  nextKind,
                  nextCount,
                  [],
                  [],
                  albumPlan.proposalSource,
                );
                return;
              }
              const targetArtist = albumPlan.artistInfo ?? {
                id: "",
                name: patch.artist ?? albumPlan.plan.artist,
                country: null,
                begin_year: null,
              };
              if (!targetArtist.id) {
                void runLatestFlowForMessage(
                  albumPlan.messageId,
                  albumPlan.requestId ?? makeId("req"),
                  targetArtist.name,
                  nextKind,
                  nextCount,
                  [],
                  [],
                  albumPlan.proposalSource,
                );
                return;
              }
              void openLatestPlan(targetArtist, nextKind, nextCount, [], albumPlan.proposalSource, {
                messageId: albumPlan.messageId,
                requestId: albumPlan.requestId ?? "",
              });
            }
          }}
          onPickSource={(position, sourceId) => {
            setAlbumPlan((current) => {
              if (!current) return null;
              return {
                ...current,
                candidateOverrides: { ...(current.candidateOverrides ?? {}), [position]: sourceId },
                selectedPositions: [...new Set([...current.selectedPositions, position])].sort((a, b) => a - b),
                manualPositions: { ...current.manualPositions, [position]: true },
              };
            });
          }}
          onToggleEmbedCover={(embed) => {
            setAlbumPlan((current) => (current ? { ...current, embedCover: embed } : null));
          }}
          onToggleTrack={(position, checked) => {
            setAlbumPlan((current) => {
              if (!current) return null;
              const next = checked
                ? [...new Set([...current.selectedPositions, position])].sort((a, b) => a - b)
                : current.selectedPositions.filter((pos) => pos !== position);
              return {
                ...current,
                selectedPositions: next,
                manualPositions: { ...current.manualPositions, [position]: true },
              };
            });
          }}
          onSelectMissing={() => {
            setAlbumPlan((current) =>
              current
                ? {
                    ...current,
                    selectedPositions: current.plan.tracks.filter((t) => !t.in_library).map((t) => t.position),
                    manualPositions: {},
                  }
                : null,
            );
          }}
          onSelectAll={() => {
            setAlbumPlan((current) =>
              current
                ? {
                    ...current,
                    selectedPositions: current.plan.tracks.map((t) => t.position),
                    manualPositions: {},
                  }
                : null,
            );
          }}
          onClearAll={() => {
            setAlbumPlan((current) =>
              current
                ? {
                    ...current,
                    selectedPositions: [],
                    manualPositions: {},
                  }
                : null,
            );
          }}
          onRetryFailedTracks={
            engine.retryAlbumPlanTracks
              ? (positions) => {
                  const currentPlanId = albumPlan.plan.plan_id;
                  setBusy(true);
                  void engine
                    .retryAlbumPlanTracks!(currentPlanId, positions)
                    .then((updatedPlan) => {
                      setAlbumPlan((current) => {
                        if (!current || current.plan.plan_id !== currentPlanId) return current;
                        const retriedSet = new Set(positions);
                        const keptSelected = new Set(current.selectedPositions);
                        for (const t of updatedPlan.tracks) {
                          if (retriedSet.has(t.position) && t.selected !== false && t.match_status !== "error" && t.match_status !== "not_found" && !t.in_library) {
                            keptSelected.add(t.position);
                          }
                        }
                        return {
                          ...current,
                          plan: updatedPlan,
                          selectedPositions: [...keptSelected].sort((a, b) => a - b),
                        };
                      });
                    })
                    .catch((error) => {
                      reportFailure("Não foi possível tentar novamente as faixas com falha", error);
                    })
                    .finally(() => {
                      setBusy(false);
                    });
                }
              : undefined
          }
          onApplyTextEdit={async (command) => {
            const proposal = await engine.parseIntent({
              text: command,
              mode: null,
              has_active_plan: true,
            });
            const hasEdits = Boolean(
              proposal.slots.include?.length ||
                proposal.slots.exclude?.length ||
                proposal.slots.range?.length ||
                proposal.slots.count,
            );
            if (!hasEdits) {
              notify.info({
                id: "album:edit-unrecognized",
                title: "Nenhum filtro reconhecido",
                description: "Exemplos: “tira a 3 e a 7” ou “só as 5 primeiras”.",
              });
              return;
            }
            setAlbumPlan((current) => {
              if (!current) return null;
              const nextSelected = applyCommandToSelection(
                current.plan.tracks.map((t) => t.position),
                current.selectedPositions,
                current.manualPositions,
                {
                  include: proposal.slots.include,
                  exclude: proposal.slots.exclude,
                  range: proposal.slots.range,
                  count: proposal.slots.count,
                },
              );
              return { ...current, selectedPositions: nextSelected };
            });
          }}
          onYoutubeFallback={(q) => {
            setAlbumPlan(null);
            void handleComposerSubmit(q, "track");
          }}
          onConfirm={() => void confirmAlbumPlan()}
          onClose={cancelActivePlan}
        />
      )}

      {trackBatchPlan && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busy) cancelActivePlan();
          }}
        >
          <section
            tabIndex={-1}
            data-testid="track-batch-plan-card"
            className="w-[min(640px,100%)] max-h-[90vh] flex flex-col bg-surface border border-accent rounded-[12px] p-5 text-text overflow-hidden"
            role="dialog"
            aria-modal="true"
            aria-labelledby="track-batch-plan-title"
          >
            <div className="flex items-center justify-between text-accent text-[11px] font-semibold tracking-normal">
              <span>Plano · Baixar músicas</span>
              <button
                type="button"
                className="icon-button w-[44px] h-[44px]"
                aria-label="Cancelar"
                onClick={cancelActivePlan}
                disabled={busy}
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex items-center gap-3.5 mt-2 mb-3">
              <div className="w-12 h-12 flex-none rounded-[10px] bg-surface-raised border border-border grid place-items-center text-text-muted">
                <Music2 size={20} />
              </div>
              <div className="min-w-0 flex-1">
                <h2 id="track-batch-plan-title" className="text-[18px] font-semibold leading-tight truncate">
                  {trackBatchPlan.plan.title}
                </h2>
                <p className="text-[13px] text-text-muted mt-0.5">
                  {trackBatchPlan.plan.items.filter((i) => trackBatchPlan.selectedPositions.includes(i.position)).length} de {trackBatchPlan.plan.items.length}{" "}
                  {trackBatchPlan.plan.items.length === 1 ? "faixa selecionada" : "faixas selecionadas"}
                </p>
              </div>
            </div>

            <div className="mb-3 rounded-[10px] border border-border bg-bg p-3">
              <Label htmlFor="track-batch-shared-artist" className="text-[12px] text-text-muted mb-1.5 block">
                Artista para todas
              </Label>
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <TagSuggestionInput
                    id="track-batch-shared-artist"
                    aria-label="Artista para todas"
                    value={trackBatchArtistDraft}
                    onChange={setTrackBatchArtistDraft}
                    suggestions={trackBatchArtistSuggestions}
                    placeholder="Opcional · aplicar artista a todas as faixas"
                    className="h-11 min-h-[44px]"
                    disabled={busy}
                  />
                </div>
                <button
                  type="button"
                  className="secondary-button min-h-[44px] shrink-0"
                  onClick={() => void applySharedArtistToTrackBatch()}
                  disabled={busy || !trackBatchArtistDraft.trim()}
                >
                  Aplicar
                </button>
              </div>
              {trackBatchPlan.artistInferred && (
                <p className="text-[12px] text-text-muted mt-1.5">
                  Artista inferido · confira antes de confirmar
                </p>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="secondary-button min-h-[44px] text-[12px]"
                  onClick={() =>
                    setTrackBatchPlan((current) =>
                      current
                        ? { ...current, selectedPositions: current.plan.items.map((it) => it.position) }
                        : null,
                    )
                  }
                  disabled={busy}
                >
                  Selecionar tudo
                </button>
                <button
                  type="button"
                  className="secondary-button min-h-[44px] text-[12px]"
                  onClick={() =>
                    setTrackBatchPlan((current) => (current ? { ...current, selectedPositions: [] } : null))
                  }
                  disabled={busy}
                >
                  Limpar
                </button>
              </div>
              <span className="text-[12px] text-text-muted">
                Formato: {(preferredFormat || "m4a").toUpperCase()}
              </span>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto border border-border rounded-[10px] bg-bg divide-y divide-border">
              {trackBatchPlan.plan.items.map((item) => {
                const checked = trackBatchPlan.selectedPositions.includes(item.position);
                return (
                  <label
                    key={item.position}
                    className="flex items-center gap-3 min-h-[44px] px-3 py-2 cursor-pointer hover:bg-surface-raised/60"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy}
                      onChange={(e) => {
                        const isChecked = e.target.checked;
                        setTrackBatchPlan((current) => {
                          if (!current) return null;
                          const next = isChecked
                            ? [...new Set([...current.selectedPositions, item.position])].sort((a, b) => a - b)
                            : current.selectedPositions.filter((pos) => pos !== item.position);
                          return { ...current, selectedPositions: next };
                        });
                      }}
                      className="w-4 h-4 shrink-0"
                    />
                    <span className="w-6 text-[12px] text-text-muted tabular-nums shrink-0">{item.position}</span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-text truncate">{item.title || item.query}</div>
                      {item.artist && (
                        <div className="text-[11px] text-text-muted truncate">{item.artist}</div>
                      )}
                    </div>
                    {item.already_in_library && (
                      <span className="px-2 py-0.5 rounded-full text-[11px] bg-surface-raised text-text-muted border border-border shrink-0">
                        Já na biblioteca
                      </span>
                    )}
                  </label>
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-2 mt-4 pt-3 border-t border-border">
              <small className="text-[11px] text-text-muted">Nenhum download inicia antes de confirmar.</small>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="secondary-button min-h-[44px]"
                  onClick={cancelActivePlan}
                  disabled={busy}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  className="primary-button min-h-[44px]"
                  onClick={() => void confirmTrackBatchPlan()}
                  disabled={busy || trackBatchPlan.selectedPositions.length === 0}
                >
                  {busy ? "Enfileirando…" : "Confirmar"}
                </button>
              </div>
            </div>
          </section>
        </div>
      )}
      {folderRecovery && (
        <MusicFolderSetupScreen
          mode="recovery"
          status={folderRecovery.status}
          resumeLabel={folderRecovery.resumeLabel}
          onPickFolder={async () => {
            if (typeof engine.pickMusicFolder !== "function") {
              return null;
            }
            return engine.pickMusicFolder();
          }}
          onConfirmDefault={
            !folderRecovery.status.isSaf && typeof engine.confirmMusicFolder === "function"
              ? async () => engine.confirmMusicFolder!(null)
              : undefined
          }
          onCompleted={async (folderPath) => {
            await completeMusicFolderSetup(folderPath);
            setFolderRecovery(null);
            const pending = folderRecoveryPromiseRef.current;
            folderRecoveryPromiseRef.current = null;
            pending?.resolve(folderPath);
          }}
          onCancelRecovery={() => {
            setFolderRecovery(null);
            const pending = folderRecoveryPromiseRef.current;
            folderRecoveryPromiseRef.current = null;
            pending?.reject(new FolderRecoveryCancelledError());
          }}
        />
      )}
    </div>
    </>
  );
}

function IntentModeSegmentedControl({
  activeMode,
  disabled,
  groupTestId,
  buttonTestIdPrefix,
  onSelect,
}: {
  activeMode: IntentEngineMode;
  disabled: boolean;
  groupTestId: string;
  buttonTestIdPrefix: string;
  onSelect: (mode: IntentEngineMode) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Modo de interpretação"
      data-testid={groupTestId}
      className="inline-flex items-center rounded-full border border-border-strong mt-2 bg-bg p-0.5 gap-0.5"
    >
      {INTENT_MODE_LIST.map((mode) => {
        const option = INTENT_MODE_OPTIONS[mode];
        const selected = activeMode === mode;
        return (
          <button
            key={mode}
            type="button"
            data-testid={`${buttonTestIdPrefix}-${mode}`}
            aria-pressed={selected}
            disabled={disabled}
            title={option.title}
            onClick={() => onSelect(mode)}
            className={`min-h-[44px] px-3 rounded-full text-[12px] font-semibold transition-colors duration-200 ease-out whitespace-nowrap ${
              selected
                ? "bg-surface-raised text-accent border border-accent"
                : "border border-transparent text-text-muted hover:text-text"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function PageHeading({
  kicker,
  title,
  description,
  onRefresh,
  refreshing,
  actions,
}: {
  kicker: string;
  title: string;
  description: string;
  onRefresh?: () => void;
  refreshing?: boolean;
  actions?: React.ReactNode;
}) {
  return (
    <header className="page-heading">
      <div className="page-heading-row">
        <div className="page-heading-copy">
          <p className="eyebrow">{kicker}</p>
          <h1>{title}</h1>
        </div>
        {(actions || onRefresh) && (
          <div className="page-heading-actions">
            {actions}
            {onRefresh && (
              <button
                type="button"
                className="secondary-button refresh-button"
                onClick={onRefresh}
                disabled={refreshing}
                aria-busy={refreshing}
                aria-label="Atualizar biblioteca"
                title="Atualizar biblioteca"
              >
                <RefreshCw size={18} className={refreshing ? "spin-icon" : ""} />
                <span className="refresh-label">Atualizar</span>
              </button>
            )}
          </div>
        )}
      </div>
      <p>{description}</p>
    </header>
  );
}

function HistoryRow({
  icon,
  title,
  detail,
  time,
  undo,
}: {
  icon: React.ReactNode;
  title: string;
  detail: string;
  time: string;
  undo?: () => void;
}) {
  return (
    <article className="history-row">
      <span className="history-icon">{icon}</span>
      <div className="history-copy">
        <strong>{title}</strong>
        <span>{detail}</span>
      </div>
      <time>{time}</time>
      {undo && (
        <button type="button" className="undo-button" onClick={undo}>
          <Undo2 size={15} /> Desfazer
        </button>
      )}
    </article>
  );
}

function activityTitle(entry: ActivityLogEntry) {
  const target = (Array.isArray(entry.targets) ? entry.targets : []).join(", ") || "item";
  if (entry.action === "download") return `Baixou ${target}`;
  if (entry.action === "move_to_trash" || entry.action === "cleanup") return `Moveu ${target} para .trash`;
  if (["rename", "write_tags", "embed_cover"].includes(entry.action)) return `Editou ${target}`;
  return `${entry.action}: ${target}`;
}

function activityDetail(entry: ActivityLogEntry, demo: boolean) {
  if (entry.action === "download") return demo ? "Adicionado à biblioteca simulada" : "Adicionado à biblioteca local";
  if (entry.action === "move_to_trash" || entry.action === "cleanup") {
    return demo ? "Expira em 30 dias · reversível (simulado)" : "Expira em 30 dias · reversível";
  }
  return demo ? "Alteração simulada · reversível" : "Alteração local · reversível";
}

function streamStatusLabel(status: DownloadStreamState) {
  const labels: Record<DownloadStreamState, string> = {
    inactive: "Eventos inativos",
    connecting: "Conectando eventos…",
    connected: "Eventos ao vivo",
    disconnected: "Eventos desconectados",
  };
  return labels[status];
}

function formatTime(value: number | string) {
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(value);
  return date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
}

function downloadCreatedAt(job: DownloadJob) {
  return typeof job.created_at === "number" ? job.created_at * 1000 : new Date(job.created_at).getTime();
}

export { PageHeading, MODE_LABELS };
