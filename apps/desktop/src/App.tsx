import React, { useEffect, useRef, useState } from "react";
import {
  AudioLines,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  History,
  Library,
  MessageSquarePlus,
  Music2,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  Undo2,
  X,
  Zap,
} from "lucide-react";
import type {
  ActivityLogEntry,
  AlbumCandidate,
  ArtistCandidate,
  DownloadFormat,
  DownloadJob,
  DuplicateGroup,
  IntentMode,
  ModelStatus,
  SearchResult,
  Track,
  PlanCard,
} from "@udeck/contracts";
import { mockEngine, type PrototypeEngine } from "./mockEngine";
import { HttpEngine } from "./engine/httpEngine";
import { AlbumPlanCard, type AlbumPlanState } from "./components/AlbumPlanCard";
import { DownloadQueuePanel, countActiveJobs, groupDownloadEntries } from "./components/DownloadQueuePanel";
import { Toaster } from "./components/Toaster";
import { notify } from "./lib/notify";

type Page = "chat" | "library" | "duplicates" | "history" | "settings";
type EngineMode = "demo" | "api";
type ConnectionState = "connecting" | "connected" | "disconnected";
type ReviewPlan =
  | { type: "download"; result: SearchResult }
  | { type: "retry"; job: DownloadJob }
  | { type: "duplicates"; details: PlanCard }
  | { type: "remove_index"; track: Track }
  | { type: "cancel_batch"; batchId: string; title: string; activeCount: number };
type DownloadStreamState = "inactive" | "connecting" | "connected" | "disconnected";

interface SessionExchange {
  id: string;
  prompt: string;
  outcome: string;
  timestamp: string;
}

export interface AppProps {
  initialEngineMode?: EngineMode;
  engineOverride?: PrototypeEngine;
}

const defaultHttpEngine = new HttpEngine({ baseUrl: "/local-api" });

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

export function App({ initialEngineMode = "api", engineOverride }: AppProps = {}) {
  const isWideDesktop = useIsWideDesktop();
  const [page, setPage] = useState<Page>("chat");
  const [query, setQuery] = useState("");
  const [submittedPrompt, setSubmittedPrompt] = useState("");
  const [lastExchangeSummary, setLastExchangeSummary] = useState<string | null>(null);
  const [sessionExchanges, setSessionExchanges] = useState<SessionExchange[]>([]);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [plan, setPlan] = useState<ReviewPlan | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [dupes, setDupes] = useState<DuplicateGroup[]>([]);
  const [library, setLibrary] = useState<Track[]>([]);
  const [activity, setActivity] = useState<ActivityLogEntry[]>([]);
  const [downloadJobs, setDownloadJobs] = useState<DownloadJob[]>([]);
  const [jobActionId, setJobActionId] = useState<string | null>(null);
  const [downloadsDrawerOpen, setDownloadsDrawerOpen] = useState(false);
  const [inputMode, setInputMode] = useState<IntentMode | null>(null);
  const [modePinned, setModePinned] = useState(false);
  const [artistInput, setArtistInput] = useState("");
  const [albumCandidates, setAlbumCandidates] = useState<AlbumCandidate[]>([]);
  const [albumOtherCandidates, setAlbumOtherCandidates] = useState<AlbumCandidate[]>([]);
  const [showOtherTypes, setShowOtherTypes] = useState(false);
  const [albumEmptyState, setAlbumEmptyState] = useState<{ album: string; artist: string } | null>(null);
  const [albumErrorState, setAlbumErrorState] = useState<{ message: string; retry: () => void } | null>(null);
  const [albumArtists, setAlbumArtists] = useState<string[]>([]);
  const [albumQueryText, setAlbumQueryText] = useState("");
  const [artistCandidates, setArtistCandidates] = useState<ArtistCandidate[]>([]);
  const [pendingLatestChoice, setPendingLatestChoice] = useState<{
    artist: ArtistCandidate;
    kind?: "release" | "tracks";
    count?: number;
    inferredSlots: string[];
    proposalSource?: "mode" | "rules" | "llm" | "default";
  } | null>(null);
  const [latestPrefs, setLatestPrefs] = useState<{
    kind?: "release" | "tracks";
    count?: number;
    inferredSlots: string[];
    needsKindChoice: boolean;
    proposalSource?: "mode" | "rules" | "llm" | "default";
  }>({ inferredSlots: [], needsKindChoice: false });
  const [albumPlan, setAlbumPlan] = useState<AlbumPlanState | null>(null);
  const [intentSlotsHint, setIntentSlotsHint] = useState<{
    exclude?: number[];
    include?: number[];
    range?: [number, number];
    inferred?: string[];
    diagId?: string;
    source?: "mode" | "rules" | "llm" | "default";
  }>({});
  const [liveEventsEnabled, setLiveEventsEnabled] = useState(true);
  const [streamState, setStreamState] = useState<DownloadStreamState>("inactive");
  const [streamRevision, setStreamRevision] = useState(0);
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null);
  const [filter, setFilter] = useState("Tudo");
  const [menuOpen, setMenuOpen] = useState(false);
  const [trashSelected, setTrashSelected] = useState(true);
  const [preferredFormat, setPreferredFormat] = useState<DownloadFormat>("m4a");
  const [engineMode, setEngineMode] = useState<EngineMode>(initialEngineMode);
  const [connection, setConnection] = useState<ConnectionState>(
    engineOverride || initialEngineMode === "demo" ? "connected" : "connecting",
  );
  const demoChosenRef = useRef(initialEngineMode === "demo");
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuWasOpenRef = useRef(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const dialogTitleRef = useRef<HTMLHeadingElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const composerInputRef = useRef<HTMLInputElement>(null);
  const pageRef = useRef<Page>(page);
  pageRef.current = page;
  const lastFocusRefreshRef = useRef<number>(0);

  const engine: PrototypeEngine = engineOverride ?? (engineMode === "demo" ? mockEngine : defaultHttpEngine);

  const downloadEntries = groupDownloadEntries(downloadJobs);
  const topLevelDownloadCount = downloadEntries.length;
  const activeDownloadCount = countActiveJobs(downloadJobs);
  const hasDownloads = downloadJobs.length > 0;
  const hasConversationResults = Boolean(
    results.length ||
      albumCandidates.length ||
      albumOtherCandidates.length ||
      albumEmptyState ||
      albumErrorState ||
      artistCandidates.length ||
      pendingLatestChoice,
  );

  async function retryConnection(explicit = false) {
    if (explicit) demoChosenRef.current = false;
    if (engineOverride) {
      setConnection("connected");
      return;
    }
    setConnection("connecting");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch("/local-api/health", {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`API respondeu ${response.status}`);
      const body = (await response.json()) as { status?: string };
      if (body.status !== "ok") throw new Error("Resposta de saúde da API inválida");
      setConnection("connected");
      if (!demoChosenRef.current) setEngineMode("api");
    } catch {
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
  }, [engine, engineMode, connection]);

  useEffect(() => {
    if (!liveEventsEnabled || (engineMode === "api" && connection !== "connected")) {
      setStreamState("inactive");
      return;
    }
    setStreamState("connecting");
    const receiveJob = (job: DownloadJob) => {
      setDownloadJobs((current) => {
        const rest = current.filter((item) => item.job_id !== job.job_id);
        return [job, ...rest].sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a)).slice(0, 40);
      });
      if (job.status === "done" && pageRef.current !== "chat") {
        void refreshActivePage(pageRef.current, true);
      }
    };
    if (engineOverride) {
      setStreamState("connected");
      return engineOverride.subscribeDownloads(receiveJob);
    }
    if (engineMode === "api") return defaultHttpEngine.subscribeDownloads(receiveJob, setStreamState);
    setStreamState("connected");
    return mockEngine.subscribeDownloads(receiveJob);
  }, [engineMode, connection, streamRevision, liveEventsEnabled, engineOverride]);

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

  function archiveActiveExchange(outcome: string) {
    if (!submittedPrompt) return;
    setSessionExchanges((current) => [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        prompt: submittedPrompt,
        outcome,
        timestamp: new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }),
      },
      ...current.slice(0, 29),
    ]);
  }

  function resetChatToHome(summary: string | null = null, resetAll = false) {
    setSubmittedPrompt("");
    setResults([]);
    setAlbumCandidates([]);
    setAlbumOtherCandidates([]);
    setShowOtherTypes(false);
    setAlbumEmptyState(null);
    setAlbumErrorState(null);
    setAlbumArtists([]);
    setArtistCandidates([]);
    setPendingLatestChoice(null);
    setPlan(null);
    setAlbumPlan(null);
    setExpanded(false);
    setLastExchangeSummary(summary);
    if (resetAll) {
      setQuery("");
      setArtistInput("");
      setInputMode(null);
      setModePinned(false);
    }
  }

  function chooseDemo() {
    demoChosenRef.current = true;
    setEngineMode("demo");
  }

  function reportFailure(action: string, error: unknown, onRetry?: () => void) {
    const detail = error instanceof Error ? error.message : "Tente de novo.";
    if (engineMode === "api" && !engineOverride && error instanceof TypeError) {
      setConnection("disconnected");
    }
    if (/track not found|faixa não encontrada/i.test(detail)) {
      void refreshActivePage(pageRef.current, true);
      notify.info({
        id: "library:refreshed-missing",
        title: "Biblioteca atualizada",
        description: "A faixa não existe mais.",
      });
      return;
    }
    const cleanDescription = /failed to fetch|networkerror|load failed/i.test(detail)
      ? "Serviço local indisponível. Tente de novo."
      : detail;
    notify.error({
      id: `err:${action}`,
      title: action,
      description: cleanDescription,
      onRetry,
    });
  }

  async function refreshActivePage(targetPage: Page = pageRef.current, silent = false) {
    if (targetPage === "chat") return;
    if (engineMode === "api" && connection !== "connected") return;
    if (!silent) setRefreshing(true);
    try {
      if (targetPage === "library") setLibrary(await engine.refreshLibrary());
      if (targetPage === "duplicates") {
        const [groups, tracks] = await Promise.all([engine.listDuplicates(), engine.listLibrary()]);
        setDupes(groups);
        setLibrary(tracks);
      }
      if (targetPage === "history") setActivity(await engine.listActivity());
      if (targetPage === "settings") setModelStatus(await engine.getModelStatus());
    } catch (error) {
      if (!silent) reportFailure(`Não foi possível atualizar ${targetPage}`, error, () => void refreshActivePage(targetPage));
    } finally {
      if (!silent) setRefreshing(false);
    }
  }

  async function prepareDuplicatePlan(group: DuplicateGroup) {
    setBusy(true);
    try {
      const targetIndex = group.suggested_trash_indices[0];
      const target = group.copies.find((copy) => copy.index === targetIndex);
      if (!target) throw new Error("O grupo não informa uma cópia candidata válida.");
      const details = await engine.planDuplicatesApply(group.group_id, [
        {
          type: "move_to_trash",
          target_index: targetIndex,
          artist: target.artist,
          title: target.title,
        },
      ]);
      setPlan({ type: "duplicates", details });
    } catch (error) {
      reportFailure("Não foi possível preparar o plano", error, () => void prepareDuplicatePlan(group));
    } finally {
      setBusy(false);
    }
  }

  async function confirmPlan() {
    if (!plan) return;
    setBusy(true);
    try {
      let summary = "Plano confirmado";
      if (plan.type === "duplicates") {
        await engine.applyDuplicatesPlan(plan.details.plan_id);
        await refreshActivePage("duplicates", true);
        summary = "Limpeza aplicada · movido para .trash";
        notify.success({
          title: "Movido para .trash",
          description: engineMode === "demo" ? "Item movido na demonstração." : "Item movido para .trash.",
        });
      } else if (plan.type === "remove_index") {
        await engine.removeTrackFromIndex(plan.track.id);
        setLibrary((current) => current.filter((item) => item.id !== plan.track.id));
        summary = `Removida do índice · ${plan.track.title}`;
        notify.success({
          title: "Removida do índice",
          description: plan.track.title,
        });
      } else if (plan.type === "cancel_batch") {
        const updated = await engine.cancelBatch(plan.batchId);
        setDownloadJobs((current) => {
          const byId = new Map(updated.map((j) => [j.job_id, j]));
          return current.map((j) => byId.get(j.job_id) ?? j);
        });
        summary = `Lote cancelado · ${plan.title}`;
        notify.info({ title: "Lote cancelado", description: "Os downloads pendentes deste lote foram cancelados." });
      } else if (plan.type === "retry") {
        const job = await engine.retryDownload(plan.job.job_id);
        setDownloadJobs((current) =>
          [job, ...current.filter((item) => item.job_id !== job.job_id)]
            .sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a))
            .slice(0, 40),
        );
        summary = `Repetindo ${job.query}`;
        notify.success({
          title: "Na fila",
          description: `${job.query} · ${job.format.toUpperCase()}`,
        });
      } else {
        const job = await engine.startDownload({
          query: plan.result.title,
          source_url: plan.result.url,
          title: plan.result.title,
          format: preferredFormat,
        });
        setDownloadJobs((current) =>
          [job, ...current.filter((item) => item.job_id !== job.job_id)].slice(0, 40),
        );
        summary = `Baixando ${plan.result.title}`;
        notify.success({
          title: "Na fila",
          description: `${job.query} · ${job.format.toUpperCase()}`,
        });
      }
      archiveActiveExchange(summary);
      resetChatToHome(summary);
    } catch (error) {
      reportFailure("Algo deu errado", error, () => void confirmPlan());
    } finally {
      setBusy(false);
    }
  }

  function cancelActivePlan() {
    archiveActiveExchange("Plano cancelado");
    resetChatToHome("Plano cancelado");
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
      reportFailure("Não foi possível cancelar o download", error, () => void cancelDownloadJob(job));
    } finally {
      setJobActionId(null);
    }
  }

  async function deleteDownloadJob(job: DownloadJob) {
    setJobActionId(job.job_id);
    try {
      await engine.deleteDownloadJob(job.job_id);
      setDownloadJobs((current) => current.filter((item) => item.job_id !== job.job_id));
    } catch (error) {
      reportFailure("Não foi possível apagar o log de download", error, () => void deleteDownloadJob(job));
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

  async function retryBatchJobs(batchId: string) {
    setBusy(true);
    try {
      const updated = await engine.retryBatch(batchId);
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
      reportFailure("Não foi possível repetir as falhas", error, () => void retryBatchJobs(batchId));
    } finally {
      setBusy(false);
    }
  }

  async function clearDownloadLogs() {
    setBusy(true);
    try {
      await engine.clearDownloadLogs();
      setDownloadJobs((current) =>
        current.filter((item) => !["done", "error", "failed", "needs_review", "canceled"].includes(item.status)),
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
    candidate: AlbumCandidate,
    opts?: {
      releaseId?: string;
      include?: number[];
      exclude?: number[];
      range?: [number, number];
      inferredSlots?: string[];
      proposalSource?: "mode" | "rules" | "llm" | "default";
      albumOverride?: string;
      artistOverride?: string;
    },
  ) {
    setBusy(true);
    try {
      const [tracksRes, planRes] = await Promise.all([
        engine.getAlbumTracks(candidate.id, opts?.releaseId),
        engine.planAlbum({
          release_group_id: candidate.id,
          release_id: opts?.releaseId,
          title: opts?.albumOverride,
          artist: opts?.artistOverride,
          include: opts?.include,
          exclude: opts?.exclude,
          range: opts?.range,
          audio_format: preferredFormat,
        }),
      ]);
      setAlbumCandidates([]);
      setAlbumOtherCandidates([]);
      setShowOtherTypes(false);
      setAlbumEmptyState(null);
      setAlbumErrorState(null);
      setAlbumArtists([]);
      setArtistCandidates([]);
      setPendingLatestChoice(null);
      setAlbumPlan({
        mode: "album",
        plan: planRes,
        editions: tracksRes.editions,
        inferredSlots: opts?.inferredSlots ?? [],
        proposalSource: opts?.proposalSource,
        selectedPositions: planRes.tracks.filter((t) => t.selected !== false).map((t) => t.position),
        manualPositions: {},
      });
    } catch (error) {
      reportFailure("Não foi possível carregar o álbum", error, () => void openAlbumPlan(candidate, opts));
    } finally {
      setBusy(false);
    }
  }

  async function openLatestPlan(
    artist: ArtistCandidate,
    kind: "release" | "tracks",
    count: number,
    inferredSlots: string[] = [],
    proposalSource?: "mode" | "rules" | "llm" | "default",
  ) {
    setBusy(true);
    try {
      const latest = await engine.getArtistLatest(artist.id, count, kind, false);
      const planRes = await engine.planAlbum({
        artist: latest.artist.name,
        title: latest.title,
        tracks: latest.tracks,
        audio_format: preferredFormat,
      });
      setAlbumCandidates([]);
      setAlbumOtherCandidates([]);
      setShowOtherTypes(false);
      setAlbumEmptyState(null);
      setAlbumErrorState(null);
      setAlbumArtists([]);
      setArtistCandidates([]);
      setPendingLatestChoice(null);
      setAlbumPlan({
        mode: "latest",
        plan: planRes,
        editions: [],
        inferredSlots,
        proposalSource,
        selectedPositions: planRes.tracks.filter((t) => t.selected !== false).map((t) => t.position),
        manualPositions: {},
        artistInfo: latest.artist,
        latestKind: latest.kind,
        latestCount: latest.count,
        catalogNote: latest.catalog_note || undefined,
        youtubeFallbackQuery: latest.youtube_fallback_query || undefined,
      });
    } catch (error) {
      reportFailure(
        "Não foi possível buscar os últimos lançamentos",
        error,
        () => void openLatestPlan(artist, kind, count, inferredSlots, proposalSource),
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleAlbumFlow(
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
    },
  ) {
    if (!albumText.trim()) return;
    setBusy(true);
    setResults([]);
    setArtistCandidates([]);
    setPendingLatestChoice(null);
    setAlbumEmptyState(null);
    setAlbumErrorState(null);
    setShowOtherTypes(false);
    setPage("chat");
    try {
      const effectiveArtist = artistText?.trim() || undefined;
      const res = await engine.searchAlbums(albumText.trim(), effectiveArtist, Boolean(slotOverrides?.refresh), false, 5);
      setAlbumQueryText(res.query.album || albumText.trim());
      setAlbumArtists(res.artists);
      if (slotOverrides) setIntentSlotsHint(slotOverrides);
      const primary = res.candidates.slice(0, 5);
      const other = res.other_candidates ?? [];
      if (primary.length === 0 && other.length === 0) {
        setAlbumCandidates([]);
        setAlbumOtherCandidates([]);
        setAlbumEmptyState({ album: res.query.album || albumText.trim(), artist: effectiveArtist ?? "" });
        return;
      }
      if (primary.length === 1 && other.length === 0 && res.can_auto_pick !== false) {
        await openAlbumPlan(primary[0], {
          exclude: slotOverrides?.exclude,
          include: slotOverrides?.include,
          range: slotOverrides?.range,
          inferredSlots: slotOverrides?.inferred,
          proposalSource: slotOverrides?.source,
        });
        return;
      }
      setAlbumCandidates(primary);
      setAlbumOtherCandidates(other);
      if (primary.length === 0 && other.length > 0) {
        setAlbumEmptyState({ album: res.query.album || albumText.trim(), artist: effectiveArtist ?? "" });
      }
    } catch (error) {
      setAlbumCandidates([]);
      setAlbumOtherCandidates([]);
      setAlbumEmptyState(null);
      const rawDetail = error instanceof Error ? error.message : "Não foi possível consultar o MusicBrainz.";
      const friendlyMessage = /failed to fetch|networkerror|load failed/i.test(rawDetail)
        ? "Serviço local indisponível. Tente de novo."
        : rawDetail;
      setAlbumErrorState({
        message: friendlyMessage,
        retry: () => void handleAlbumFlow(albumText, artistText, { ...slotOverrides, refresh: true }),
      });
      reportFailure(
        "Falha ao buscar álbum",
        error,
        () => void handleAlbumFlow(albumText, artistText, { ...slotOverrides, refresh: true }),
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleLatestFlow(
    artistText: string,
    kind: "release" | "tracks" | null | undefined,
    count: number | null | undefined,
    inferredSlots: string[],
    needsChoice: string[],
    proposalSource?: "mode" | "rules" | "llm" | "default",
  ) {
    if (!artistText.trim()) return;
    setBusy(true);
    setResults([]);
    setAlbumCandidates([]);
    setAlbumArtists([]);
    setPage("chat");
    try {
      const res = await engine.searchArtists(artistText.trim());
      if (res.artists.length === 0) {
        setArtistCandidates([]);
        setPendingLatestChoice(null);
        notify.info({
          id: "artist:not-found",
          title: "Artista não encontrado",
          description: "Confira a grafia ou busque a música diretamente.",
        });
        return;
      }
      const needsKindChoice = needsChoice.includes("kind") && !kind;
      const resolvedKind = kind ?? "release";
      const resolvedCount = count ?? 5;
      setLatestPrefs({ kind: resolvedKind, count: resolvedCount, inferredSlots, needsKindChoice, proposalSource });
      if (res.artists.length === 1) {
        setArtistCandidates([]);
        if (needsKindChoice) {
          setPendingLatestChoice({
            artist: res.artists[0],
            kind: resolvedKind,
            count: resolvedCount,
            inferredSlots,
            proposalSource,
          });
        } else {
          await openLatestPlan(res.artists[0], resolvedKind, resolvedCount, inferredSlots, proposalSource);
        }
        return;
      }
      setPendingLatestChoice(null);
      setArtistCandidates(res.artists);
    } catch (error) {
      reportFailure(
        "Falha ao buscar artista",
        error,
        () => void handleLatestFlow(artistText, kind, count, inferredSlots, needsChoice, proposalSource),
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleComposerSubmit(overrideText?: string, overrideMode?: IntentMode | null) {
    const raw = (overrideText ?? query).trim();
    if (!raw || busy) return;
    if (engineMode === "api" && connection !== "connected") return;

    const activeMode = overrideMode !== undefined ? overrideMode : inputMode;
    const typedArtist = artistInput.trim();

    if (submittedPrompt && (hasConversationResults || plan || albumPlan)) {
      archiveActiveExchange("Substituída por novo pedido");
    }

    // Clear draft immediately, replace stale unconfirmed results/plans, reset mode chip unless pinned, and preserve focus.
    setQuery("");
    setArtistInput("");
    setSubmittedPrompt(raw);
    setLastExchangeSummary(null);
    setResults([]);
    setExpanded(false);
    setAlbumCandidates([]);
    setAlbumOtherCandidates([]);
    setShowOtherTypes(false);
    setAlbumEmptyState(null);
    setAlbumErrorState(null);
    setAlbumArtists([]);
    setArtistCandidates([]);
    setPendingLatestChoice(null);
    setPlan(null);
    setAlbumPlan(null);

    if (!modePinned && overrideMode === undefined) {
      setInputMode(null);
    }
    composerInputRef.current?.focus();
    window.requestAnimationFrame(() => composerInputRef.current?.focus());

    try {
      const proposal = await engine.parseIntent({
        text: raw,
        mode: activeMode,
        has_active_plan: false,
      });
      const diagId = proposal.diagnostic_id;
      if (proposal.fallback_notice) {
        notify.info({
          id: "intent:llm-fallback",
          title: "Busca direta",
          description: proposal.fallback_notice,
        });
      }

      if (proposal.intent === "download_album" || activeMode === "album") {
        const albumName = proposal.slots.album || raw;
        const rangeSlot =
          proposal.slots.range ??
          (proposal.slots.count ? ([1, proposal.slots.count] as [number, number]) : undefined);
        await handleAlbumFlow(albumName, proposal.slots.artist ?? (typedArtist || undefined), {
          exclude: proposal.slots.exclude ?? undefined,
          include: proposal.slots.include ?? undefined,
          range: rangeSlot,
          inferred: proposal.inferred_slots,
          diagId,
          source: proposal.source,
        });
        return;
      }

      if (proposal.intent === "download_latest" || activeMode === "latest") {
        const artistName = proposal.slots.artist || raw;
        await handleLatestFlow(
          artistName,
          proposal.slots.kind,
          proposal.slots.count,
          proposal.inferred_slots,
          proposal.needs_choice,
          proposal.source,
        );
        return;
      }

      await search(proposal.slots.track || raw);
    } catch (error) {
      reportFailure("Não foi possível interpretar o pedido", error, () => void handleComposerSubmit(raw, activeMode));
    }
  }

  async function confirmAlbumPlan() {
    if (!albumPlan) return;
    setBusy(true);
    try {
      const res = await engine.confirmAlbum({
        plan_id: albumPlan.plan.plan_id,
        selected_positions: albumPlan.selectedPositions,
        audio_format: preferredFormat,
      });
      setDownloadJobs((current) => {
        const ids = new Set(res.jobs.map((j) => j.job_id));
        return [...res.jobs, ...current.filter((j) => !ids.has(j.job_id))]
          .sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a))
          .slice(0, 40);
      });
      const summary = `Baixando ${res.album_title} · ${res.total_tracks} ${res.total_tracks === 1 ? "faixa" : "faixas"}`;
      archiveActiveExchange(summary);
      resetChatToHome(summary);
      notify.success({
        title: "Álbum na fila",
        description: `${res.total_tracks} ${res.total_tracks === 1 ? "faixa" : "faixas"} · ${res.album_title}`,
      });
    } catch (error) {
      reportFailure("Não foi possível iniciar o lote", error, () => void confirmAlbumPlan());
    } finally {
      setBusy(false);
    }
  }

  async function search(text: string) {
    if (!text.trim()) return;
    if (engineMode === "api" && connection !== "connected") {
      notify.error({
        id: "err:search-offline",
        title: "Busca indisponível",
        description: "Conecte a API local ou escolha a demonstração em Configurações.",
        onRetry: () => void retryConnection(true),
      });
      return;
    }
    setPage("chat");
    setBusy(true);
    setSubmittedPrompt(text);
    setLastExchangeSummary(null);
    try {
      const found = await engine.search(text);
      setResults(found);
      setExpanded(false);
    } catch (error) {
      reportFailure("A busca falhou", error, () => void search(text));
    } finally {
      setBusy(false);
    }
  }

  function startNewConversation() {
    if (submittedPrompt && (hasConversationResults || plan || albumPlan)) {
      archiveActiveExchange("Nova conversa");
    }
    setPage("chat");
    setMenuOpen(false);
    resetChatToHome(null, true);
    composerInputRef.current?.focus();
  }

  async function navigate(next: Page) {
    if (next === "chat" && page === "chat") {
      startNewConversation();
      return;
    }
    setPage(next);
    setMenuOpen(false);
    if (next === "chat") return;
    if (engineMode === "api" && connection !== "connected") {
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
      if (next === "library") setLibrary(await engine.listLibrary());
      if (next === "duplicates") {
        const [groups, tracks] = await Promise.all([engine.listDuplicates(), engine.listLibrary()]);
        setDupes(groups);
        setLibrary(tracks);
      }
      if (next === "history") setActivity(await engine.listActivity());
      if (next === "settings") setModelStatus(await engine.getModelStatus());
    } catch (error) {
      reportFailure(`Não foi possível abrir ${next}`, error);
    } finally {
      setBusy(false);
    }
  }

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
    { id: "chat", label: "Nova conversa", icon: <MessageSquarePlus /> },
    { id: "history", label: "Histórico", icon: <History /> },
    { id: "library", label: "Biblioteca", icon: <Library /> },
    { id: "duplicates", label: "Duplicados", icon: <Copy />, count: dupes.length > 0 ? String(dupes.length) : undefined },
  ];

  const downloadPanelProps = {
    jobs: downloadJobs,
    busy,
    hasOpenPlan: Boolean(plan || albumPlan),
    jobActionId,
    onClearLogs: () => void clearDownloadLogs(),
    onCancelJob: (job: DownloadJob) => void cancelDownloadJob(job),
    onRetryJob: (job: DownloadJob) => setPlan({ type: "retry", job }),
    onDeleteJob: (job: DownloadJob) => void deleteDownloadJob(job),
    onRequestCancelBatch: (batchId: string, title: string, activeCount: number) =>
      setPlan({ type: "cancel_batch", batchId, title, activeCount }),
    onRetryBatch: (batchId: string) => void retryBatchJobs(batchId),
    onPickReviewCandidate: (_job: DownloadJob, candidate: SearchResult) => setPlan({ type: "download", result: candidate }),
    onCopyText: (label: string, text: string, id: string, setter: (value: string | null) => void) =>
      void copyText(label, text, id, setter),
  };

  return (
    <div className="app-shell">
      <aside
        ref={sidebarRef}
        id="primary-sidebar"
        className={`sidebar ${menuOpen ? "mobile-open" : ""}`}
        role={menuOpen ? "dialog" : undefined}
        aria-modal={menuOpen || undefined}
        aria-label={menuOpen ? "Menu principal" : undefined}
      >
        <a
          className="brand"
          href="#home"
          onClick={(e) => {
            e.preventDefault();
            startNewConversation();
          }}
        >
          <span className="brand-mark">
            <Music2 size={20} />
          </span>
          Udeck
        </a>
        <div className="prototype-label">
          <span /> {engineMode === "demo" ? "Demonstração · dados simulados" : "Protótipo · API local"}
        </div>
        <nav id="primary-navigation" aria-label="Navegação principal">
          {destinations.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${page === item.id ? "active" : ""}`}
              aria-current={page === item.id ? "page" : undefined}
              onClick={() => (item.id === "chat" ? startNewConversation() : void navigate(item.id))}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.count && <small>{item.count}</small>}
            </button>
          ))}
          {!isWideDesktop && (
            <button
              type="button"
              className={`nav-item ${downloadsDrawerOpen ? "active" : ""}`}
              data-testid="sidebar-downloads-item"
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
        <div className="sidebar-bottom">
          <button
            type="button"
            className={`nav-item ${page === "settings" ? "active" : ""}`}
            onClick={() => void navigate("settings")}
          >
            <Settings />
            <span>Configurações</span>
          </button>
          <div className="local-status">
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

      <main className="main-area">
        <header className="topbar">
          <button
            ref={menuButtonRef}
            type="button"
            className="icon-button mobile-menu"
            aria-label="Abrir menu"
            aria-expanded={menuOpen}
            aria-controls="primary-sidebar"
            onClick={() => setMenuOpen(true)}
          >
            ☰
          </button>
          <span className="mobile-brand">Udeck</span>
          <span className="topbar-note">
            <ShieldCheck size={15} /> Seus arquivos ficam no dispositivo
          </span>
        </header>

        <div className="workspace-body">
          <div className="workspace-main">
            {page === "chat" && (
              <section className="chat-page" aria-label="Conversa">
                <div className={`conversation ${hasConversationResults ? "has-results" : ""}`}>
                  {!hasConversationResults ? (
                    <div className="welcome">
                      {lastExchangeSummary && (
                        <div
                          role="status"
                          data-testid="exchange-summary"
                          className="inline-flex items-center gap-2 rounded-full border border-border-strong bg-surface px-4 py-2 mb-5 text-[12px] text-text"
                        >
                          <Check size={14} className="text-accent shrink-0" />
                          <span>{lastExchangeSummary}</span>
                        </div>
                      )}
                      <div className="welcome-icon">
                        <AudioLines size={27} />
                      </div>
                      <p className="eyebrow">SUA MÚSICA, ORGANIZADA</p>
                      <h1>O que vamos ouvir?</h1>
                      <p className="welcome-copy">
                        Busque uma música, encontre um álbum completo ou peça as últimas faixas de um artista.
                      </p>
                      <div className="suggestions">
                        <button type="button" onClick={() => void handleComposerSubmit("Under Pressure Queen")}>
                          <span>BUSCAR</span>
                          <small>“Under Pressure Queen”</small>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void handleComposerSubmit("baixar álbum Fear of the Dark de Iron Maiden", "album");
                          }}
                        >
                          <span>ÁLBUM</span>
                          <small>“Álbum Fear of the Dark”</small>
                        </button>
                        <button type="button" onClick={() => void navigate("library")}>
                          <span>BIBLIOTECA</span>
                          <small>“O que eu já tenho?”</small>
                        </button>
                        <button type="button" onClick={() => void navigate("duplicates")}>
                          <span>ORGANIZAR</span>
                          <small>“Revisar duplicados”</small>
                        </button>
                      </div>
                    </div>
                  ) : results.length > 0 ? (
                    <div className="messages">
                      <div className="user-bubble">{submittedPrompt}</div>
                      <div className="assistant-response">
                        <div className="command-row">
                          <button
                            type="button"
                            className="command-toggle"
                            aria-expanded={expanded}
                            onClick={() => setExpanded(!expanded)}
                          >
                            <code>&gt;_</code>
                            <span>
                              Buscar {results.length} resultados para “{submittedPrompt}”
                            </span>
                            {expanded ? <ChevronDown /> : <ChevronRight />}
                          </button>
                          {expanded && (
                            <pre className="terminal">
                              <span>$ ytsearch3:{submittedPrompt} audio</span>
                              {results.map((result) => (
                                <span key={result.id} className="terminal-line">
                                  ✓ {result.title} · {result.channel}
                                </span>
                              ))}
                            </pre>
                          )}
                        </div>
                        <p className="response-copy">
                          Encontrei estas opções. Escolha uma para revisar o plano de download.
                        </p>
                        <div className="result-list">
                          {results.map((result, index) => (
                            <article className="result-card" key={result.id}>
                              <div className="cover">
                                <Music2 size={19} />
                                <span>0{index + 1}</span>
                              </div>
                              <div className="result-info">
                                <h3>{result.title}</h3>
                                <p>
                                  {result.channel} <span>·</span> {formatDuration(result.duration_sec)}
                                </p>
                                {result.similar_in_library && (
                                  <div className="similar">
                                    <Search size={13} /> Parecido na biblioteca: {result.similar_track_title}
                                  </div>
                                )}
                              </div>
                              <button
                                type="button"
                                className="download-button"
                                onClick={() => setPlan({ type: "download", result })}
                              >
                                <Download size={16} /> Baixar
                              </button>
                            </article>
                          ))}
                        </div>
                        <button
                          type="button"
                          className="quick-chip"
                          onClick={() => void handleComposerSubmit(`${submittedPrompt} ao vivo`, "track")}
                        >
                          Nenhum destes · tentar ao vivo
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="messages">
                      <div className="user-bubble">{submittedPrompt}</div>
                      {(albumCandidates.length > 0 || albumOtherCandidates.length > 0) && (
                        <div className="rounded-[12px] border border-border bg-surface p-4 grid gap-3">
                          <div>
                            <h2 className="text-[16px] font-semibold text-text">Qual álbum você quer revisar?</h2>
                            <p className="text-[12px] text-text-muted mt-0.5">
                              Lista oficial via MusicBrainz. Nada será baixado antes de confirmar.
                            </p>
                          </div>
                          {albumArtists.length > 1 && (
                            <div className="flex flex-wrap items-center gap-2" aria-label="Filtrar por artista">
                              <span className="text-[11px] text-text-muted uppercase tracking-[0.06em]">Artista:</span>
                              {albumArtists.map((artistName) => (
                                <button
                                  key={artistName}
                                  type="button"
                                  className="min-h-[44px] px-3 rounded-full border border-border-strong bg-bg text-text text-[12px] hover:border-accent"
                                  onClick={() => void handleAlbumFlow(albumQueryText, artistName, intentSlotsHint)}
                                >
                                  {artistName}
                                </button>
                              ))}
                            </div>
                          )}
                          {albumCandidates.length > 0 && (
                            <div className="grid gap-2">
                              {albumCandidates.map((cand) => (
                                <article
                                  key={cand.id}
                                  className="flex items-center justify-between gap-3 rounded-[10px] border border-border bg-bg p-3"
                                >
                                  <div className="min-w-0">
                                    <strong className="block text-[14px] text-text truncate">{cand.title}</strong>
                                    <span className="text-[12px] text-text-muted">
                                      {cand.artist}
                                      {formatCandidateDate(cand) ? ` · ${formatCandidateDate(cand)}` : ""} ·{" "}
                                      {cand.primary_type}
                                      {cand.secondary_types.length ? ` (${cand.secondary_types.join(", ")})` : ""}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    className="primary-button shrink-0"
                                    disabled={busy}
                                    onClick={() =>
                                      void openAlbumPlan(cand, {
                                        exclude: intentSlotsHint.exclude,
                                        include: intentSlotsHint.include,
                                        range: intentSlotsHint.range,
                                        inferredSlots: intentSlotsHint.inferred,
                                        proposalSource: intentSlotsHint.source,
                                      })
                                    }
                                  >
                                    Revisar faixas
                                  </button>
                                </article>
                              ))}
                            </div>
                          )}
                          {albumOtherCandidates.length > 0 && (
                            <div className="grid gap-2 pt-1">
                              <button
                                type="button"
                                className="secondary-button justify-self-start min-h-[44px]"
                                onClick={() => setShowOtherTypes((current) => !current)}
                                aria-expanded={showOtherTypes}
                              >
                                {showOtherTypes
                                  ? "Ocultar outros tipos"
                                  : `Mostrar outros tipos (${albumOtherCandidates.length})`}
                              </button>
                              {showOtherTypes &&
                                albumOtherCandidates.map((cand) => (
                                  <article
                                    key={cand.id}
                                    className="flex items-center justify-between gap-3 rounded-[10px] border border-border bg-bg p-3"
                                  >
                                    <div className="min-w-0">
                                      <strong className="block text-[14px] text-text truncate">{cand.title}</strong>
                                      <span className="text-[12px] text-text-muted">
                                        {cand.artist}
                                        {formatCandidateDate(cand) ? ` · ${formatCandidateDate(cand)}` : ""} ·{" "}
                                        {cand.primary_type}
                                        {cand.secondary_types.length ? ` (${cand.secondary_types.join(", ")})` : ""}
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      className="secondary-button shrink-0"
                                      disabled={busy}
                                      onClick={() =>
                                        void openAlbumPlan(cand, {
                                          exclude: intentSlotsHint.exclude,
                                          include: intentSlotsHint.include,
                                          range: intentSlotsHint.range,
                                          inferredSlots: intentSlotsHint.inferred,
                                          proposalSource: intentSlotsHint.source,
                                        })
                                      }
                                    >
                                      Revisar faixas
                                    </button>
                                  </article>
                                ))}
                            </div>
                          )}
                        </div>
                      )}

                      {albumErrorState && (
                        <div className="rounded-[12px] border border-warning bg-surface p-4 grid gap-3" role="alert">
                          <div className="flex items-start gap-2.5">
                            <TriangleAlert size={18} className="text-warning shrink-0 mt-0.5" />
                            <div>
                              <h2 className="text-[15px] font-semibold text-text">Não foi possível buscar o álbum</h2>
                              <p className="text-[13px] text-text-muted mt-0.5">{albumErrorState.message}</p>
                            </div>
                          </div>
                          <div className="flex justify-end">
                            <button
                              type="button"
                              className="secondary-button min-h-[44px]"
                              disabled={busy}
                              onClick={albumErrorState.retry}
                            >
                              Tentar de novo
                            </button>
                          </div>
                        </div>
                      )}

                      {albumEmptyState && !albumErrorState && (
                        <form
                          className="rounded-[12px] border border-border bg-surface p-4 grid gap-3"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleAlbumFlow(albumEmptyState.album, albumEmptyState.artist, {
                              ...intentSlotsHint,
                              refresh: true,
                            });
                          }}
                        >
                          <div>
                            <h2 className="text-[15px] font-semibold text-text">Nenhum álbum encontrado</h2>
                            <p className="text-[13px] text-text-muted mt-0.5">
                              Não encontrei esse álbum. Confira a grafia ou informe o artista.
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              aria-label="Informar artista"
                              placeholder="Nome do artista (ex: Polyphia)"
                              value={albumEmptyState.artist}
                              onChange={(e) =>
                                setAlbumEmptyState((current) =>
                                  current ? { ...current, artist: e.target.value } : null,
                                )
                              }
                              className="flex-1 min-w-[200px] min-h-[44px] px-3 rounded-[10px] bg-bg border border-border-strong text-text text-[13px] placeholder:text-text-muted"
                            />
                            <button type="submit" className="primary-button min-h-[44px]" disabled={busy}>
                              Tentar de novo
                            </button>
                          </div>
                        </form>
                      )}

                      {artistCandidates.length > 0 && (
                        <div className="rounded-[12px] border border-border bg-surface p-4 grid gap-3">
                          <div>
                            <h2 className="text-[16px] font-semibold text-text">Qual artista você quis dizer?</h2>
                            <p className="text-[12px] text-text-muted mt-0.5">
                              Selecione um artista para consultar os lançamentos.
                            </p>
                          </div>
                          <div className="grid gap-2">
                            {artistCandidates.map((artist) => (
                              <button
                                key={artist.id}
                                type="button"
                                className="min-h-[44px] flex items-center justify-between gap-3 rounded-[10px] border border-border-strong bg-bg px-3 py-2 text-left hover:border-accent"
                                onClick={() => {
                                  setArtistCandidates([]);
                                  if (latestPrefs.needsKindChoice) {
                                    setPendingLatestChoice({
                                      artist,
                                      kind: latestPrefs.kind,
                                      count: latestPrefs.count,
                                      inferredSlots: latestPrefs.inferredSlots,
                                      proposalSource: latestPrefs.proposalSource,
                                    });
                                  } else {
                                    void openLatestPlan(
                                      artist,
                                      latestPrefs.kind ?? "release",
                                      latestPrefs.count ?? 5,
                                      latestPrefs.inferredSlots,
                                      latestPrefs.proposalSource,
                                    );
                                  }
                                }}
                              >
                                <span className="text-[14px] font-medium text-text">{artist.name}</span>
                                <span className="text-[12px] text-text-muted">
                                  {[
                                    artist.country,
                                    artist.begin_year ? `desde ${artist.begin_year}` : null,
                                    artist.disambiguation,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ") || "Artista"}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {pendingLatestChoice && (
                        <div className="rounded-[12px] border border-border bg-surface p-4 grid gap-3">
                          <div>
                            <h2 className="text-[16px] font-semibold text-text">{pendingLatestChoice.artist.name}</h2>
                            <p className="text-[13px] text-text-muted mt-0.5">
                              Você prefere o último lançamento ou as últimas faixas?
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              className="primary-button"
                              disabled={busy}
                              onClick={() =>
                                void openLatestPlan(
                                  pendingLatestChoice.artist,
                                  "release",
                                  pendingLatestChoice.count ?? 5,
                                  pendingLatestChoice.inferredSlots,
                                  pendingLatestChoice.proposalSource,
                                )
                              }
                            >
                              Último lançamento
                            </button>
                            <button
                              type="button"
                              className="secondary-button"
                              disabled={busy}
                              onClick={() =>
                                void openLatestPlan(
                                  pendingLatestChoice.artist,
                                  "tracks",
                                  pendingLatestChoice.count ?? 5,
                                  pendingLatestChoice.inferredSlots,
                                  pendingLatestChoice.proposalSource,
                                )
                              }
                            >
                              Últimas {pendingLatestChoice.count ?? 5} faixas
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="composer-wrap">
                  <form
                    className="composer"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleComposerSubmit();
                    }}
                  >
                    <input
                      ref={composerInputRef}
                      aria-label="Mensagem"
                      placeholder={
                        inputMode === "album"
                          ? "Nome do álbum (ex: Fear of the Dark)…"
                          : inputMode === "latest"
                            ? "Nome do artista (ex: Polyphia)…"
                            : "Busque uma música, álbum ou novidades de um artista…"
                      }
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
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
                        { id: "album", label: "Álbum" },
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
                            className={`min-h-[44px] px-3.5 rounded-full border text-[13px] font-medium transition-colors ${
                              active
                                ? "border-accent text-accent bg-accent-soft"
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
                      <span className="mode-indicator">
                        <Zap size={14} /> {modelStatus?.intent_llm_enabled ? "Quick Mode + Modelo local" : "Quick Mode"}
                      </span>
                      <span className="mock-hint">
                        {engineMode === "demo"
                          ? "modo demonstração"
                          : modelStatus?.intent_llm_enabled
                            ? "API local · Modelo opcional"
                            : "API local · Quick Mode"}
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
                        disabled={busy || !query.trim() || (engineMode === "api" && connection !== "connected")}
                      >
                        {busy ? <span className="spinner" /> : <ArrowUp size={19} />}
                      </button>
                    </div>
                  </form>
                  <p className="composer-disclaimer">
                    {engineMode === "demo"
                      ? "Ações simuladas. Nenhum arquivo será alterado."
                      : "Downloads e alterações de arquivos só seguem após confirmação."}
                  </p>
                </div>
              </section>
            )}

            {page !== "chat" && (
              <div className="content-scroll">
                {page === "library" && (() => {
                  const presentCount = library.filter((track) => track.status !== "missing").length;
                  return (
                    <section className="content-page">
                      <PageHeading
                        kicker="SUA COLEÇÃO"
                        title="Biblioteca"
                        description="Músicas registradas na biblioteca local."
                        onRefresh={() => void refreshActivePage("library")}
                        refreshing={refreshing}
                      />
                      <div className="empty-panel">
                        <Library />
                        <h2>
                          {presentCount
                            ? `${presentCount} ${presentCount === 1 ? "faixa" : "faixas"}`
                            : "Biblioteca vazia"}
                        </h2>
                        <p>{engineMode === "demo" ? "Dados de demonstração." : "Leitura local; nenhum arquivo foi alterado."}</p>
                        {library.map((track) => {
                          const isMissing = track.status === "missing";
                          return (
                            <article className={`library-row ${isMissing ? "missing" : ""}`} key={track.id}>
                              <div className="cover small">
                                {isMissing ? <TriangleAlert size={16} className="missing-icon" /> : <Music2 />}
                              </div>
                              <div className="library-row-copy">
                                <strong>{track.title}</strong>
                                <span>
                                  {track.artist || "Artista desconhecido"}
                                  {track.album ? ` · ${track.album}` : ""}
                                </span>
                                {isMissing && <span className="missing-label">Arquivo não encontrado</span>}
                              </div>
                              {isMissing ? (
                                <div className="missing-actions">
                                  <button
                                    type="button"
                                    className="secondary-button"
                                    onClick={() => void handleComposerSubmit(`${track.artist} ${track.title}`.trim(), "track")}
                                  >
                                    Baixar de novo
                                  </button>
                                  <button
                                    type="button"
                                    className="secondary-button"
                                    onClick={() => setPlan({ type: "remove_index", track })}
                                  >
                                    Remover do índice
                                  </button>
                                </div>
                              ) : (
                                <span className="format-tag">{track.codec}</span>
                              )}
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  );
                })()}

                {page === "duplicates" && (
                  <section className="content-page">
                    <PageHeading
                      kicker="REVISÃO ASSISTIDA"
                      title="Duplicados"
                      description="Compare as cópias. Você decide o que acontece."
                      onRefresh={() => void refreshActivePage("duplicates")}
                      refreshing={refreshing}
                    />
                    {dupes.length === 0 && (
                      <div className="empty-panel">
                        <Copy />
                        <h2>Nenhum grupo de duplicados</h2>
                        <p>Não encontramos grupos para revisar.</p>
                      </div>
                    )}
                    {dupes.map((group) => (
                      <div key={group.group_id}>
                        <div className="duplicate-toolbar">
                          <span>
                            1 grupo · confiança: {group.confidence_tier === "high" ? "alta" : "possível"}
                            {group.llm_verdict ? ` (${group.llm_verdict.confidence.toFixed(2)})` : ""}
                          </span>
                          <span className="tier">SINAIS: {group.signals.join(" · ")}</span>
                        </div>
                        <div className="duplicate-grid">
                          {group.copies.map((copy) => {
                            const keep = copy.index === group.rule_winner_index;
                            const path = copy.track_id ? library.find((track) => track.id === copy.track_id)?.path : undefined;
                            return (
                              <article
                                key={`${group.group_id}-${copy.index}`}
                                className={`duplicate-card ${keep ? "winner" : "candidate"}`}
                              >
                                <div className="duplicate-label">
                                  {keep ? (
                                    <>
                                      <Check size={15} /> MANTER
                                    </>
                                  ) : (
                                    <>
                                      <Trash2 size={15} /> CANDIDATA À LIXEIRA
                                    </>
                                  )}
                                </div>
                                <div className="dupe-art">
                                  <Music2 size={25} />
                                </div>
                                <h3>
                                  {copy.title} — {copy.artist}
                                </h3>
                                <p>{path ?? `Cópia ${copy.index + 1} · caminho local disponível no plano`}</p>
                                <div className="dupe-meta">
                                  <span>
                                    {copy.codec} · {copy.bitrate_kbps} kbps
                                  </span>
                                  <span>{(copy.file_size_bytes / 1_000_000).toFixed(1)} MB</span>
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
                            <p>{group.llm_verdict?.reason ?? "Sem sugestão do modelo."} A sugestão não executa nenhuma ação.</p>
                          </div>
                        </div>
                        <div className="action-checks">
                          <label>
                            <input
                              type="checkbox"
                              checked={trashSelected}
                              onChange={(event) => setTrashSelected(event.target.checked)}
                            />{" "}
                            Mover a cópia candidata para .trash
                          </label>
                          <small>Reversível por 30 dias · nada é apagado</small>
                          <button
                            type="button"
                            className="primary-button"
                            disabled={!trashSelected || busy || !group.suggested_trash_indices.length}
                            onClick={() => void prepareDuplicatePlan(group)}
                          >
                            Revisar plano
                          </button>
                        </div>
                      </div>
                    ))}
                  </section>
                )}

                {page === "history" && (
                  <section className="content-page">
                    <PageHeading
                      kicker="ATIVIDADE LOCAL"
                      title="Histórico"
                      description="Acompanhe ações locais e reverta quando necessário."
                      onRefresh={() => void refreshActivePage("history")}
                      refreshing={refreshing}
                    />
                    <div className="filter-row" role="group" aria-label="Filtrar histórico">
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
                    {sessionExchanges.length > 0 && (
                      <div className="history-group mb-6" data-testid="session-exchanges-history">
                        <h3>Conversas desta sessão</h3>
                        {sessionExchanges.map((ex) => (
                          <HistoryRow
                            key={ex.id}
                            icon={<MessageSquarePlus />}
                            title={ex.prompt}
                            detail={ex.outcome}
                            time={ex.timestamp}
                          />
                        ))}
                      </div>
                    )}
                    <div className="history-group">
                      <h3>Atividade recente</h3>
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
                  </section>
                )}

                {page === "settings" && (
                  <section className="content-page">
                    <PageHeading
                      kicker="PREFERÊNCIAS"
                      title="Configurações"
                      description="Preferências do cliente desktop."
                    />
                    <div className="settings-card">
                      <div>
                        <strong>Modo de conversa</strong>
                        <span>Quick Mode está ativo. O modelo local é opcional.</span>
                      </div>
                      <span className="setting-pill">
                        <Zap size={14} /> Quick Mode
                      </span>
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
                    <div className="settings-card">
                      <div>
                        <strong>Interpretação assistida por modelo local</strong>
                        <span>
                          Opcional (desligado por padrão). Só roda no desktop quando nenhuma regra casar e o pedido não
                          parecer uma busca simples de música. Listas de faixas sempre vêm do MusicBrainz.
                        </span>
                      </div>
                      <button
                        type="button"
                        className="secondary-button min-h-[44px]"
                        aria-pressed={Boolean(modelStatus?.intent_llm_enabled)}
                        disabled={busy}
                        onClick={() => {
                          const next = !modelStatus?.intent_llm_enabled;
                          setBusy(true);
                          void engine
                            .setLlmIntentEnabled(next)
                            .then((updated) => {
                              setModelStatus(updated);
                              notify.success({
                                title: next ? "Modelo local ativado" : "Modelo local desligado",
                                description: next
                                  ? "Usado apenas em pedidos fora das regras."
                                  : "Somente regras determinísticas e chips de modo.",
                              });
                            })
                            .catch((error: unknown) => reportFailure("Não foi possível salvar a preferência", error))
                            .finally(() => setBusy(false));
                        }}
                      >
                        {modelStatus?.intent_llm_enabled ? "Ativado" : "Desligado"}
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
                        <strong>Modelo local</strong>
                        <span>
                          {modelStatus
                            ? `${modelStatus.model_name} · ${modelStatus.installed ? "instalado" : "não instalado"}`
                            : "Status indisponível"}
                        </span>
                      </div>
                      <span className="format-tag">{modelStatus?.loaded ? "carregado" : "descarregado"}</span>
                    </div>
                    <div className="settings-card">
                      <div>
                        <strong>yt-dlp</strong>
                        <span>Atualize o componente de busca local.</span>
                      </div>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={busy}
                        onClick={() => {
                          setBusy(true);
                          void engine
                            .updateYtdlp()
                            .then((result) =>
                              notify.success({
                                title: "yt-dlp atualizado",
                                description: result.output_lines[0] ?? "Atualização concluída.",
                              }),
                            )
                            .catch((error: unknown) => reportFailure("Falha ao atualizar yt-dlp", error))
                            .finally(() => setBusy(false));
                        }}
                      >
                        Verificar atualização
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
              </div>
            )}
          </div>

          {isWideDesktop && hasDownloads && (
            <aside className="downloads-rail" data-testid="downloads-rail" aria-label="Coluna de downloads">
              <DownloadQueuePanel variant="rail" {...downloadPanelProps} />
            </aside>
          )}
        </div>
      </main>

      {!isWideDesktop && downloadsDrawerOpen && hasDownloads && (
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

      <Toaster />

      {plan && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !busy) cancelActivePlan();
          }}
        >
          <section ref={dialogRef} tabIndex={-1} className="plan-card" role="dialog" aria-modal="true" aria-labelledby="plan-title">
            <div className="plan-heading">
              <span>
                PLANO ·{" "}
                {plan.type === "duplicates"
                  ? "MOVER PARA .TRASH"
                  : plan.type === "remove_index"
                    ? "REMOVER DO ÍNDICE"
                    : plan.type === "cancel_batch"
                      ? "CANCELAR LOTE"
                      : plan.type === "retry"
                        ? "NOVA TENTATIVA"
                        : "DOWNLOAD"}
              </span>
              <button type="button" className="icon-button" aria-label="Cancelar" onClick={cancelActivePlan} disabled={busy}>
                <X />
              </button>
            </div>
            <h2 ref={dialogTitleRef} tabIndex={-1} id="plan-title">
              {plan.type === "duplicates"
                ? "Revisar limpeza"
                : plan.type === "remove_index"
                  ? "Remover do índice"
                  : plan.type === "cancel_batch"
                    ? "Confirmar cancelamento do lote"
                    : plan.type === "retry"
                      ? "Confirmar nova tentativa"
                      : "Confirmar download"}
            </h2>
            <p>
              {plan.type === "duplicates"
                ? engineMode === "demo"
                  ? "A cópia selecionada será movida para a .trash simulada."
                  : "O arquivo listado será movido para .trash e poderá ser restaurado durante o prazo de retenção."
                : plan.type === "remove_index"
                  ? "O registro será removido da biblioteca local. O histórico e os arquivos no disco não serão alterados."
                  : plan.type === "cancel_batch"
                    ? `Os ${plan.activeCount} downloads pendentes ou ativos deste lote serão cancelados. As faixas já concluídas permanecem na biblioteca.`
                    : plan.type === "retry"
                      ? engineMode === "demo"
                        ? "Uma nova tarefa simulada será criada para este item."
                        : "Uma nova tarefa será criada para repetir este download após sua confirmação."
                      : engineMode === "demo"
                        ? "Este item será adicionado a uma fila de download simulada."
                        : "Este item será solicitado para download e adicionado à fila local."}
            </p>
            <div className="plan-item">
              <Music2 size={19} />
              <span>
                {plan.type === "duplicates"
                  ? plan.details.items.join(", ")
                  : plan.type === "remove_index"
                    ? `${plan.track.title}${plan.track.artist ? ` — ${plan.track.artist}` : ""}`
                    : plan.type === "cancel_batch"
                      ? `${plan.title} · ${plan.activeCount} faixas em andamento`
                      : plan.type === "retry"
                        ? `${plan.job.query} · ${plan.job.format.toUpperCase()}`
                        : plan.result.title}
              </span>
            </div>
            <div className="plan-footer">
              <button type="button" className="secondary-button" onClick={cancelActivePlan} disabled={busy}>
                Cancelar
              </button>
              <button type="button" className="primary-button" onClick={() => void confirmPlan()} disabled={busy}>
                {busy
                  ? "Processando…"
                  : plan.type === "duplicates"
                    ? "Confirmar plano"
                    : plan.type === "remove_index"
                      ? "Remover do índice"
                      : plan.type === "cancel_batch"
                        ? "Confirmar cancelamento"
                        : plan.type === "retry"
                          ? "Confirmar nova tentativa"
                          : "Confirmar download"}
              </button>
            </div>
            <small className="simulated-note">
              {engineMode === "demo"
                ? "Demonstração · nenhuma ação real será executada"
                : "A ação só ocorre após sua confirmação"}
            </small>
          </section>
        </div>
      )}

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
              { releaseId, inferredSlots: albumPlan.inferredSlots, proposalSource: albumPlan.proposalSource },
            );
          }}
          onUpdateSlots={(patch) => {
            if (intentSlotsHint.diagId) {
              void engine.recordIntentDiagnostic(intentSlotsHint.diagId, patch).catch(() => undefined);
            }
            if (albumPlan.mode === "album") {
              void handleAlbumFlow(patch.album ?? albumPlan.plan.title, patch.artist ?? albumPlan.plan.artist);
              return;
            }
            const nextKind = patch.latestKind ?? albumPlan.latestKind ?? "release";
            const nextCount =
              nextKind === "release"
                ? 1
                : patch.latestCount ?? (albumPlan.latestKind === "tracks" ? albumPlan.latestCount ?? 5 : 5);
            if (patch.artist && patch.artist !== albumPlan.plan.artist) {
              void handleLatestFlow(patch.artist, nextKind, nextCount, [], [], albumPlan.proposalSource);
              return;
            }
            const targetArtist = albumPlan.artistInfo ?? {
              id: "",
              name: patch.artist ?? albumPlan.plan.artist,
              country: null,
              begin_year: null,
            };
            if (!targetArtist.id) {
              void handleLatestFlow(targetArtist.name, nextKind, nextCount, [], [], albumPlan.proposalSource);
              return;
            }
            void openLatestPlan(targetArtist, nextKind, nextCount, [], albumPlan.proposalSource);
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
            void search(q);
          }}
          onConfirm={() => void confirmAlbumPlan()}
          onClose={cancelActivePlan}
        />
      )}
    </div>
  );
}

function PageHeading({
  kicker,
  title,
  description,
  onRefresh,
  refreshing,
}: {
  kicker: string;
  title: string;
  description: string;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  return (
    <header className="page-heading">
      <div className="page-heading-row">
        <div className="page-heading-copy">
          <p className="eyebrow">{kicker}</p>
          <h1>{title}</h1>
        </div>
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
  const target = entry.targets.join(", ");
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

function formatCandidateDate(cand: AlbumCandidate): string {
  const val = (cand.first_release_date ?? "").trim();
  if (val) {
    const full = val.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (full) return `${full[3]}/${full[2]}/${full[1]}`;
    const month = val.match(/^(\d{4})-(\d{2})$/);
    if (month) return `${month[2]}/${month[1]}`;
    const year = val.match(/^(\d{4})$/);
    if (year) return year[1];
  }
  return cand.year ? String(cand.year) : "";
}

function formatDuration(seconds: number | null) {
  if (seconds === null) return "Duração desconhecida";
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export { PageHeading };
