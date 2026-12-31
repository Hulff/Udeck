import { useEffect, useRef, useState, type ReactNode } from "react";
import { useIsMobile } from "../hooks/useIsMobile";
import {
  ArrowDown,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Disc3,
  Download,
  ListPlus,
  Music2,
  Pause,
  Pin,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  TriangleAlert,
  User,
  X,
} from "lucide-react";
import {
  formatChatEventPtBr,
  getJobBatchId,
  getJobErrorMessage,
  type AlbumCandidate,
  type AppChatMessage,
  type ArtistCandidate,
  type ChatCandidateSnapshot,
  type ChatEvent,
  type ChatMessage,
  type ClarificationOption,
  type DownloadJob,
  type IntentMode,
  type ReviewAction,
  type SearchResult,
} from "@udeck/contracts";
import { CoverImage } from "./CoverImage";
import { ReviewJobCard } from "./ReviewJobCard";
import { YouTubeEmbedPreview } from "./YouTubeEmbedPreview";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "./ai-elements/reasoning";
import { Source } from "./ai-elements/sources";
import { isYoutubeAuthError } from "../lib/youtubeErrors";
import { classifyDownloadError } from "../lib/downloadErrors";

interface ChatMessageListProps {
  messages: ChatMessage[];
  busy: boolean;
  onToggleStepCommand?: (messageId: string) => void;
  expandedCommands: Record<string, boolean>;
  onRetrySearch: (message: AppChatMessage) => void;
  onShowAnyway: (message: AppChatMessage) => void;
  onDownloadResult: (message: AppChatMessage, result: SearchResult) => void;
  onReopenMessage: (message: AppChatMessage) => void;
  onRetryLive?: (message: AppChatMessage, tag?: string) => void;
  onSelectAlbumArtist: (message: AppChatMessage, artistName: string) => void;
  onToggleOtherAlbumTypes: (messageId: string) => void;
  onSelectAlbumCandidate: (message: AppChatMessage, candidate: AlbumCandidate) => void;
  onUpdateEmptyAlbumArtist: (messageId: string, artist: string) => void;
  onRetryEmptyAlbumSearch: (message: AppChatMessage, artist: string) => void;
  onSelectArtistCandidate: (message: AppChatMessage, artist: ArtistCandidate) => void;
  onSelectLatestChoice: (message: AppChatMessage, kind: "tracks" | "albums") => void;
  onSelectClarificationOption?: (message: AppChatMessage, option: ClarificationOption) => void;
  onRetryBatchFailed?: (batchId: string, messageId: string) => void;
  onRetryJob?: (job: DownloadJob) => void;
  onSkipBatchFailed?: (batchId: string, jobIds: string[], messageId: string) => void;
  onSearchAnotherVersion?: (query: string) => void;
  onConnectYoutubeAndRetry?: (job: DownloadJob) => void;
  downloadJobs?: DownloadJob[];
  resolvingReviewJobIds?: Set<string>;
  onResolveReview?: (jobId: string, action: ReviewAction) => void;
  chatEvents?: ChatEvent[];
  onPinArtist?: (artist: string) => void;
  onRejectCandidates?: (message: AppChatMessage, results: SearchResult[], tag?: string) => void;
  onPlayTrackByTitleOrId?: (titleOrId: string) => void;
  onPlayTracks?: (trackIds: string[], startIndex?: number) => void;
  onEnqueueTracks?: (trackIds: string[], mode: "end" | "next") => void;
  resolveBatchTrackIds?: (batchId: string) => string[];
  resolveMessageTrackIds?: (message: AppChatMessage) => string[];
  getCandidateAudioPreview?: (candidateId: string, signal?: AbortSignal) => Promise<Blob>;
  getCandidateEmbed?: (candidateId: string, signal?: AbortSignal) => Promise<{ embed_url: string }>;
  replaceTarget?: { trackId: string; title: string; artist: string; album?: string } | null;
  onCorrectIntentChip?: (message: AppChatMessage, key: string, value: string) => void;
  activeIntentMode?: "quick" | "hybrid" | "llm";
  onRetryWithHybrid?: (message: AppChatMessage) => void;
  onRetryEditedQuery?: (message: AppChatMessage, query: string, artist?: string) => void;
  onClearChat?: () => void;
}

const MODE_LABELS: Record<IntentMode, string> = {
  track: "Música",
  album: "Álbum",
  latest: "Últimas",
};

const REFINEMENT_SEARCH_TAGS = ["audio", "official audio", "visualizer", "lyrics"] as const;

function formatDuration(seconds: number | null) {
  if (seconds === null) return "Duração desconhecida";
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function formatActionDuration(durationMs: number): string {
  if (durationMs < 1000) return `${durationMs} ms`;
  return `${new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(durationMs / 1000)} s`;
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

function renderAiElements(
  msg: AppChatMessage,
  onCorrectIntentChip?: ChatMessageListProps["onCorrectIntentChip"],
  options?: {
    activeQueryMeta?: ReactNode;
    searchingStatus?: ReactNode;
  },
) {
  const sources = msg.sources ?? [];
  const hasSources = sources.length > 0;
  const summary = msg.actionSummary;
  const activeQueryMeta = options?.activeQueryMeta ?? null;
  const searchingStatus = options?.searchingStatus ?? null;
  if (!summary && !hasSources && !activeQueryMeta && !searchingStatus) return null;

  return (
    <div className="grid gap-2" data-testid={`ai-elements-${msg.id}`}>
      <Reasoning
        isStreaming={Boolean(msg.loading)}
        hasError={Boolean(msg.errorMessage || msg.status === "failed")}
        durationMs={summary?.durationMs}
        sourceCount={sources.length}
        data-testid="action-summary"
      >
        <ReasoningTrigger />
        <ReasoningContent>
          <div className="grid gap-3 pb-2">
            {activeQueryMeta}
            {searchingStatus}
            {summary?.explanationEvent && <section className="grid gap-1.5 text-[13px] leading-relaxed" aria-label="Entendi">
              <span className="text-[11px] text-text-muted">
                {summary.explanationEvent.payload.source === "local_model" ? "Fonte: modelo local" : "Fonte: regras"}
              </span>
              <div className="grid gap-1 text-text">
                {summary.explanationEvent.payload.sentences.map((sentence, index) => <p key={`${index}-${sentence}`} className="m-0">{sentence}</p>)}
              </div>
            </section>}
            {summary && summary.chips.length > 0 && onCorrectIntentChip && <details className="group">
              <summary data-testid="intent-summary-edit-toggle" className="flex min-h-[44px] cursor-pointer list-none items-center gap-1.5 text-[12px] text-text-muted hover:text-text [&::-webkit-details-marker]:hidden">
                Corrigir campos
                <ChevronDown size={12} aria-hidden="true" className="transition-transform group-open:rotate-180" />
              </summary>
              <div className="grid gap-2 py-1">
                {summary.chips.map((chip) => <form key={chip.key} className="flex flex-wrap items-center gap-1.5" onSubmit={(event) => {
                  event.preventDefault();
                  const input = event.currentTarget.elements.namedItem("value");
                  if (input instanceof HTMLInputElement) onCorrectIntentChip(msg, chip.key, input.value);
                }}>
                  <label htmlFor={`intent-${msg.id}-${chip.key}`} className="w-28 text-[11px] text-text-muted">{chip.label}</label>
                  <input id={`intent-${msg.id}-${chip.key}`} aria-label={`Novo valor para ${chip.label}`} name="value" className="min-h-[44px] w-40 rounded-md border border-border-strong bg-surface px-3 text-[13px] text-text" defaultValue={chip.value} />
                  <button type="submit" className="secondary-button min-h-[44px] px-3">Aplicar</button>
                </form>)}
              </div>
            </details>}
            {summary && summary.steps.length > 0 && <ol className="m-0 grid list-none gap-2 p-0 text-[12px] text-text-muted">
              {summary.steps.map((step, index) => <li key={`${step.key}-${index}`} className="grid grid-cols-[16px_minmax(0,1fr)_auto] items-baseline gap-x-2">
                <CheckCircle2 size={14} aria-hidden="true" className="relative top-0.5 text-text-muted/80" />
                <span>{step.label}{step.detail ? ` · ${step.detail}` : ""}</span>
                {step.durationMs != null && <span className="shrink-0 text-[11px] tabular-nums text-text-muted/80">{formatActionDuration(step.durationMs)}</span>}
              </li>)}
            </ol>}
            {hasSources && (
              <div className="grid gap-1.5 border-t border-border pt-2" data-testid="ai-sources">
                <span className="text-[11px] font-medium text-text-muted">
                  Fontes ({sources.length})
                </span>
                <ul data-testid="ai-sources-content" className="m-0 grid list-none gap-1.5 p-0">
                  {sources.map((src) => (
                    <Source
                      key={`${src.provider}:${src.id}`}
                      provider={src.provider}
                      label={src.label}
                      detail={src.detail}
                    />
                  ))}
                </ul>
              </div>
            )}
          </div>
        </ReasoningContent>
      </Reasoning>
    </div>
  );
}

export function ChatMessageList({
  messages,
  busy,
  expandedCommands,
  onToggleStepCommand,
  onRetrySearch,
  onShowAnyway,
  onDownloadResult,
  onReopenMessage,
  onRetryLive,
  onSelectAlbumArtist,
  onToggleOtherAlbumTypes,
  onSelectAlbumCandidate,
  onUpdateEmptyAlbumArtist,
  onRetryEmptyAlbumSearch,
  onSelectArtistCandidate,
  onSelectLatestChoice,
  onSelectClarificationOption,
  onRetryBatchFailed,
  onRetryJob,
  onSkipBatchFailed,
  onSearchAnotherVersion,
  onConnectYoutubeAndRetry,
  downloadJobs = [],
  resolvingReviewJobIds,
  onResolveReview,
  chatEvents = [],
  onPinArtist,
  onRejectCandidates,
  onPlayTrackByTitleOrId,
  onPlayTracks,
  onEnqueueTracks,
  resolveBatchTrackIds,
  resolveMessageTrackIds,
  getCandidateAudioPreview,
  getCandidateEmbed,
  replaceTarget = null,
  onCorrectIntentChip,
  activeIntentMode = "quick",
  onRetryWithHybrid,
  onRetryEditedQuery,
  onClearChat,
}: ChatMessageListProps) {
  const [expandedActivities, setExpandedActivities] = useState<Record<string, boolean>>({});
  const [expandedOutcomeErrors, setExpandedOutcomeErrors] = useState<Record<string, boolean>>({});
  const [activePreviewKey, setActivePreviewKey] = useState<string | null>(null);
  const togglePreviewKey = (key: string) => {
    setActivePreviewKey((cur) => (cur === key ? null : key));
  };
  const scrollRef = useRef<HTMLDivElement>(null);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [hasUnreadBelow, setHasUnreadBelow] = useState(false);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [albumArtistDrafts, setAlbumArtistDrafts] = useState<Record<string, string>>({});
  const [errorQueryDrafts, setErrorQueryDrafts] = useState<Record<string, string>>({});
  const [artistFilters, setArtistFilters] = useState<Record<string, string>>({});
  const [refinementDrafts, setRefinementDrafts] = useState<Record<string, string>>({});
  const nearBottomRef = useRef(true);
  const lastRenderedVersionRef = useRef("");
  const isMobile = useIsMobile();

  const virtualThreshold = 200;
  const hiddenCount = !showAllHistory && messages.length > virtualThreshold ? messages.length - virtualThreshold : 0;
  const visibleMessages = hiddenCount > 0 ? messages.slice(-virtualThreshold) : messages;

  const latestPendingAppId = (() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.role === "app" && m.status === "pending" && !m.collapsed) {
        return m.id;
      }
    }
    return null;
  })();

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distance <= 80;
    nearBottomRef.current = near;
    setIsNearBottom(near);
    if (near) setHasUnreadBelow(false);
  };

  useEffect(() => {
    const last = messages[messages.length - 1];
    const versionKey = messages
      .map((m) =>
        m.role === "user"
          ? m.id
          : `${m.id}:${m.status}:${m.collapsed}:${m.loading}:${m.results?.length ?? 0}:${m.albumCandidates?.length ?? 0}:${m.pendingClarification?.options.length ?? 0}:${m.reasoning ? 1 : 0}:${m.sources?.length ?? 0}:${m.text}`,
      )
      .join("|");
    if (versionKey === lastRenderedVersionRef.current) return;
    const isInitialOrReset = lastRenderedVersionRef.current === "";
    lastRenderedVersionRef.current = versionKey;

    const el = scrollRef.current;
    if (!el || !last) return;

    if (nearBottomRef.current || isInitialOrReset) {
      el.scrollTop = el.scrollHeight;
      setHasUnreadBelow(false);
    } else {
      setHasUnreadBelow(true);
    }
  }, [messages]);

  function scrollToBottom() {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    nearBottomRef.current = true;
    setIsNearBottom(true);
    setHasUnreadBelow(false);
  }

  return (
    <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-label="Histórico da conversa"
        data-testid="chat-message-list"
        className="conversation has-results"
      >
        <div className="messages space-y-5 pb-4">
          {hiddenCount > 0 && (
            <div className="flex justify-center">
              <button
                type="button"
                className="secondary-button min-h-[44px] text-[12px]"
                onClick={() => setShowAllHistory(true)}
              >
                Mostrar {hiddenCount} mensagens anteriores
              </button>
            </div>
          )}

          {visibleMessages.map((msg) => {
            if (msg.role === "user") {
              return (
                <div key={msg.id} className="grid justify-items-end gap-1" data-testid={`user-turn-${msg.id}`}>
                  {msg.mode && (
                    <span className="user-bubble-mode" data-testid="user-mode-label">
                      {MODE_LABELS[msg.mode]}
                    </span>
                  )}
                  <div className="user-bubble">{msg.text}</div>
                </div>
              );
            }

            const isLatestInteractive = msg.id === latestPendingAppId && !msg.collapsed && msg.status === "pending";

            const findFallbackCandidatesForJob = (jobId: string): ChatCandidateSnapshot[] => {
              for (let i = chatEvents.length - 1; i >= 0; i -= 1) {
                const ev = chatEvents[i];
                if (ev.type === "candidates_shown" && ev.refJobId === jobId) {
                  return ev.payload.candidates;
                }
              }
              return [];
            };

            // Batch outcome message in chat (updated in place on retry / skip / review resolution)
            if (msg.batchOutcome) {
              const outcome = msg.batchOutcome;
              const batchReviewJobs = downloadJobs.filter(
                (j) => getJobBatchId(j) === outcome.batchId && j.status === "needs_review",
              );
              const hasFailures = outcome.status === "completed_with_errors" && outcome.failedJobs.length > 0;
              const batchJobs = downloadJobs.filter((j) => getJobBatchId(j) === outcome.batchId);
              const doneBatchTrackIds = batchJobs
                .filter((j) => j.status === "done" && typeof j.trackId === "string" && j.trackId.trim().length > 0)
                .map((j) => j.trackId!.trim());
              const batchTrackIds =
                outcome.completed > 0
                  ? resolveBatchTrackIds
                    ? resolveBatchTrackIds(outcome.batchId).filter((id) => id.trim().length > 0)
                    : doneBatchTrackIds
                  : [];
              const canPlayBatch =
                batchTrackIds.length > 0 && Boolean(onPlayTracks || onPlayTrackByTitleOrId || onEnqueueTracks);
              return (
                <div
                  key={msg.id}
                  id={`batch-outcome-${outcome.batchId}`}
                  data-testid={`batch-outcome-${outcome.batchId}`}
                  className="glass-card rounded-[20px] p-4 grid gap-3 min-w-0 max-w-full overflow-hidden"
                >
                  <div className="grid gap-1 min-w-0">
                    <span className="text-[11px] tracking-normal text-text-muted">
                      {outcome.title}
                    </span>
                    <p className="text-[13px] text-text leading-relaxed break-words m-0">
                      {msg.text}
                      {outcome.failedJobs.length > 0 ? " " : null}
                    </p>
                    {outcome.failedJobs.length > 0 && (
                      <ul
                        data-testid="batch-outcome-failures"
                        className="m-0 mt-1 p-0 list-none grid gap-1.5 border-t border-border pt-2 min-w-0"
                      >
                        {outcome.failedJobs.map((failure) => {
                          const classified = classifyDownloadError(failure.errorMessage);
                          const isAuth = classified.isAuthError;
                          const isNetwork = classified.isNetworkError;
                          const displayReason = classified.friendlyMessage || failure.errorMessage;
                          const detailKey = `${msg.id}:${failure.jobId}`;
                          const isDetailOpen = Boolean(expandedOutcomeErrors[detailKey]);
                          const hasExtraDetail =
                            (isAuth || isNetwork) &&
                            failure.errorMessage.trim() !== displayReason;
                          return (
                            <li
                              key={failure.jobId}
                              className="text-[12px] leading-snug text-text-muted min-w-0 break-words"
                            >
                              <span className="font-medium text-text break-words">{failure.query}</span>{" "}
                              <span className="text-warning break-words whitespace-pre-wrap">
                                (motivo: {displayReason}).
                              </span>
                              {hasExtraDetail && (
                                <span className="ml-2 inline-block">
                                  <button
                                    type="button"
                                    className="text-link-button min-h-[28px] p-0 text-[11px]"
                                    aria-expanded={isDetailOpen}
                                    onClick={() =>
                                      setExpandedOutcomeErrors((cur) => ({
                                        ...cur,
                                        [detailKey]: !isDetailOpen,
                                      }))
                                    }
                                  >
                                    {isNetwork
                                      ? isDetailOpen
                                        ? "Ocultar detalhes"
                                        : "Detalhes"
                                      : isDetailOpen
                                        ? "Ocultar detalhe"
                                        : "Ver detalhe"}
                                  </button>
                                </span>
                              )}
                              {hasExtraDetail && isDetailOpen && (
                                <pre className="mt-1 mb-0 whitespace-pre-wrap break-words rounded-[8px] border border-border bg-surface-raised p-2 font-mono text-[11px] text-text-muted">
                                  {failure.errorMessage}
                                </pre>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                  {batchReviewJobs.length > 0 && onResolveReview && (
                    <div className="grid gap-2.5">
                      {batchReviewJobs.map((reviewJob) => (
                        <ReviewJobCard
                          key={reviewJob.job_id}
                          job={reviewJob}
                          busy={resolvingReviewJobIds ? resolvingReviewJobIds.has(reviewJob.job_id) : busy}
                          fallbackCandidates={findFallbackCandidatesForJob(reviewJob.job_id)}
                          onResolveReview={onResolveReview}
                          getCandidateAudioPreview={getCandidateAudioPreview}
                          getCandidateEmbed={getCandidateEmbed}
                          activePreviewKey={activePreviewKey}
                          onTogglePreview={togglePreviewKey}
                        />
                      ))}
                    </div>
                  )}
                  {(canPlayBatch || hasFailures) && (
                    <div className="flex flex-wrap gap-2">
                      {canPlayBatch && (onPlayTracks || onPlayTrackByTitleOrId) && (
                        <button
                          type="button"
                          className="primary-button min-h-[44px] inline-flex items-center gap-1.5 px-3.5 text-[12px]"
                          disabled={busy}
                          onClick={() => {
                            if (onPlayTracks) onPlayTracks(batchTrackIds, 0);
                            else onPlayTrackByTitleOrId?.(batchTrackIds[0]);
                          }}
                        >
                          <Play size={14} aria-hidden="true" />
                          <span>Tocar</span>
                        </button>
                      )}
                      {canPlayBatch && onEnqueueTracks && (
                        <button
                          type="button"
                          className="secondary-button min-h-[44px] inline-flex items-center gap-1.5 px-3.5 text-[12px]"
                          disabled={busy}
                          onClick={() => onEnqueueTracks(batchTrackIds, "end")}
                        >
                          <ListPlus size={14} aria-hidden="true" />
                          <span>Adicionar à fila</span>
                        </button>
                      )}
                      {hasFailures && (
                        <>
                          {onConnectYoutubeAndRetry &&
                            outcome.failedJobs.some((f) => isYoutubeAuthError(f.errorMessage)) && (
                              <button
                                type="button"
                                className="primary-button min-h-[44px] px-4 text-[13px]"
                                disabled={busy}
                                onClick={() => {
                                  const firstAuthFailure = outcome.failedJobs.find((f) =>
                                    isYoutubeAuthError(f.errorMessage),
                                  );
                                  const targetJob =
                                    batchJobs.find((j) => j.job_id === firstAuthFailure?.jobId) ??
                                    batchJobs[0];
                                  if (targetJob) {
                                    onConnectYoutubeAndRetry(targetJob);
                                  }
                                }}
                              >
                                Conectar YouTube e retentar
                              </button>
                            )}
                          <button
                            type="button"
                            className="primary-button min-h-[44px] px-4 text-[13px]"
                            disabled={busy}
                            onClick={() => onRetryBatchFailed?.(outcome.batchId, msg.id)}
                          >
                            Tentar novamente
                          </button>
                          <button
                            type="button"
                            className="secondary-button min-h-[44px] px-4 text-[13px]"
                            disabled={busy}
                            onClick={() =>
                              onSkipBatchFailed?.(
                                outcome.batchId,
                                outcome.failedJobs.map((j) => j.jobId),
                                msg.id
                              )
                            }
                          >
                            Ignorar
                          </button>
                          <button
                            type="button"
                            className="secondary-button min-h-[44px] px-4 text-[13px]"
                            disabled={busy}
                            onClick={() => onSearchAnotherVersion?.(outcome.failedJobs[0].query)}
                          >
                            Buscar outra versão
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            }

            // Single-job review message in chat (updated in place on resolution)
            const singleReviewJobId =
              typeof msg.planMeta?.singleReviewJobId === "string" ? msg.planMeta.singleReviewJobId : null;
            if (singleReviewJobId) {
              const liveReviewJob = downloadJobs.find((j) => j.job_id === singleReviewJobId);
              const isSingleFailed =
                liveReviewJob && (liveReviewJob.status === "failed" || liveReviewJob.status === "error");
              const singleRawError = liveReviewJob ? getJobErrorMessage(liveReviewJob) : null;
              const singleClassified = classifyDownloadError(singleRawError);
              const singleDetailKey = `single:${singleReviewJobId}`;
              const isSingleDetailOpen = Boolean(expandedOutcomeErrors[singleDetailKey]);
              return (
                <div
                  key={msg.id}
                  id={`review-job-${singleReviewJobId}`}
                  data-testid={`single-review-${singleReviewJobId}`}
                  className="rounded-[12px] border border-border bg-surface p-4 grid gap-3"
                >
                  <p className="text-[13px] text-text m-0 leading-relaxed">{msg.text}</p>
                  {isSingleFailed && liveReviewJob && (
                    <div className="grid gap-2">
                      {singleClassified.friendlyMessage && (
                        <div className="flex flex-wrap items-center gap-2 text-[12px]">
                          <span className="text-warning">{singleClassified.friendlyMessage}</span>
                          {singleClassified.hasDetails && (
                            <button
                              type="button"
                              className="text-link-button min-h-[28px] p-0 text-[11px]"
                              aria-expanded={isSingleDetailOpen}
                              onClick={() =>
                                setExpandedOutcomeErrors((cur) => ({
                                  ...cur,
                                  [singleDetailKey]: !isSingleDetailOpen,
                                }))
                              }
                            >
                              {isSingleDetailOpen ? "Ocultar detalhes" : "Detalhes"}
                            </button>
                          )}
                        </div>
                      )}
                      {singleClassified.hasDetails && isSingleDetailOpen && singleClassified.rawMessage && (
                        <pre className="m-0 whitespace-pre-wrap break-words rounded-[8px] border border-border bg-surface-raised p-2 font-mono text-[11px] text-text-muted">
                          {singleClassified.rawMessage}
                        </pre>
                      )}
                      {onRetryJob && (
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            className="primary-button min-h-[44px] px-4 text-[13px]"
                            disabled={busy}
                            onClick={() => onRetryJob(liveReviewJob)}
                          >
                            Tentar novamente
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                  {liveReviewJob?.status === "needs_review" && onResolveReview && (
                    <ReviewJobCard
                      job={liveReviewJob}
                      busy={resolvingReviewJobIds ? resolvingReviewJobIds.has(liveReviewJob.job_id) : busy}
                      fallbackCandidates={findFallbackCandidatesForJob(liveReviewJob.job_id)}
                      onResolveReview={onResolveReview}
                      getCandidateAudioPreview={getCandidateAudioPreview}
                      getCandidateEmbed={getCandidateEmbed}
                      activePreviewKey={activePreviewKey}
                      onTogglePreview={togglePreviewKey}
                    />
                  )}
                </div>
              );
            }

            // Collapsed, confirmed, cancelled, expired, or non-latest turn -> one-line summary card
            if (msg.collapsed || msg.status === "confirmed" || msg.status === "cancelled" || msg.status === "expired") {
              const Icon =
                msg.status === "confirmed"
                  ? Check
                  : msg.status === "cancelled"
                    ? X
                    : msg.status === "expired"
                      ? Clock
                      : ChevronRight;
              const toneClass =
                msg.status === "confirmed"
                  ? "text-accent"
                  : msg.status === "expired"
                    ? "text-warning"
                    : "text-text-muted";
              const chosenResults = msg.chosenCandidateId ? (msg.results ?? []) : [];
              const msgEvents = chatEvents.filter((ev) => !ev.refMessageId || ev.refMessageId === msg.id);
              const isActOpen = Boolean(expandedActivities[msg.id]);
              const messageTrackIds =
                msg.status === "confirmed" && resolveMessageTrackIds ? resolveMessageTrackIds(msg) : [];
              const canPlayConfirmed =
                messageTrackIds.length > 0 && Boolean(onPlayTracks || onPlayTrackByTitleOrId || onEnqueueTracks);

              return (
                <div key={msg.id} data-testid={`turn-summary-${msg.id}`} className="grid gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-border bg-surface px-3.5 py-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon size={16} className={`shrink-0 ${toneClass}`} />
                      <span className="text-[13px] text-text truncate">{msg.summary || msg.outcome || msg.text}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {canPlayConfirmed && (onPlayTracks || onPlayTrackByTitleOrId) && (
                        <button
                          type="button"
                          className="primary-button min-h-[44px] inline-flex items-center gap-1.5 px-3 text-[12px]"
                          disabled={busy}
                          onClick={() => {
                            if (onPlayTracks) onPlayTracks(messageTrackIds, 0);
                            else onPlayTrackByTitleOrId?.(messageTrackIds[0]);
                          }}
                        >
                          <Play size={14} aria-hidden="true" />
                          <span>Tocar</span>
                        </button>
                      )}
                      {canPlayConfirmed && onEnqueueTracks && (
                        <button
                          type="button"
                          className="secondary-button min-h-[44px] inline-flex items-center gap-1.5 px-3 text-[12px]"
                          disabled={busy}
                          onClick={() => onEnqueueTracks(messageTrackIds, "end")}
                        >
                          <ListPlus size={14} aria-hidden="true" />
                          <span>Adicionar à fila</span>
                        </button>
                      )}
                      {msg.canReopen && (msg.status === "pending" || msg.status === "expired") && (
                        <button
                          type="button"
                          className="secondary-button min-h-[44px] px-3 text-[12px] shrink-0"
                          disabled={busy}
                          onClick={() => onReopenMessage(msg)}
                        >
                          {msg.status === "expired" ? "Buscar de novo" : "Abrir de novo"}
                        </button>
                      )}
                    </div>
                  </div>
                  {chosenResults.length > 0 && (
                    <div className="grid gap-1.5 pl-3 border-l border-border" data-testid={`selected-options-${msg.id}`}>
                      {chosenResults.map((cand) => {
                        const isChosen = cand.id === msg.chosenCandidateId;
                        return (
                          <div
                            key={cand.id}
                            className={`flex items-center justify-between gap-2 rounded-[8px] border px-3 py-1.5 text-[12px] ${
                              isChosen
                                ? "border-accent bg-surface text-text"
                                : "border-border bg-bg text-text-muted opacity-60"
                            }`}
                          >
                            <span className="truncate">
                              {cand.title} · {cand.channel}
                            </span>
                            <span className={isChosen ? "text-accent font-semibold shrink-0" : "shrink-0"}>
                              {isChosen ? "Escolhida" : "Não escolhida"}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {renderAiElements(msg, onCorrectIntentChip)}
                  {msgEvents.length > 0 && (
                    <div className="grid gap-1">
                      <button
                        type="button"
                        className="command-toggle"
                        aria-expanded={isActOpen}
                        onClick={() => setExpandedActivities((c) => ({ ...c, [msg.id]: !isActOpen }))}
                      >
                        <Clock size={13} />
                        <span>Ver atividade ({msgEvents.length})</span>
                        {isActOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </button>
                      {isActOpen && (
                        <ul className="rounded-[10px] border border-border bg-surface p-3 grid gap-1.5 text-[12px] list-none m-0">
                          {msgEvents.map((ev) => {
                            const formatted = formatChatEventPtBr(ev);
                            const time = new Date(ev.ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
                            return (
                              <li key={ev.id} className="flex items-start gap-2 text-text-muted">
                                <span className="font-mono text-[11px] shrink-0">{time}</span>
                                <span className="text-text">{formatted.label}</span>
                                {formatted.detail && <span className="text-text-muted">— {formatted.detail}</span>}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              );
            }

            // Failed, unsupported mode, or empty query prompt
            const renderActiveQueryBar = () => {
              if (!isMobile || (!msg.normalizedQuery && !msg.mode)) return null;
              const modeLabel = MODE_LABELS[msg.mode ?? "track"];
              const engineLabel = activeIntentMode === "quick" ? "Quick" : "Hybrid";
              const artistSub = msg.intentSlotsHint?.artist ? `${msg.intentSlotsHint.artist} · ` : "";
              const providerSub = msg.mode === "album" ? `${engineLabel} · MusicBrainz` : engineLabel;
              return (
                <div className="mobile-active-query" data-testid={`active-query-bar-${msg.id}`}>
                  <div className="mobile-active-query-icon" aria-hidden="true">
                    {msg.mode === "album" ? (
                      <Disc3 size={17} />
                    ) : msg.mode === "latest" ? (
                      <Clock size={17} />
                    ) : (
                      <Music2 size={17} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] font-semibold text-text">
                      {modeLabel}: “{msg.normalizedQuery}”
                    </div>
                    <div className="truncate text-[11.5px] text-text-muted">
                      {artistSub}{providerSub}
                    </div>
                  </div>
                  {onClearChat && (
                    <button
                      type="button"
                      className="inline-grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[9px] bg-surface-raised text-text-muted hover:text-text"
                      aria-label="Nova busca"
                      onClick={onClearChat}
                    >
                      <X size={15} aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            };

            if (msg.status === "failed") {
              const queryDraft = errorQueryDrafts[msg.id] ?? msg.normalizedQuery;
              const artistDraft = albumArtistDrafts[msg.id] ?? msg.intentSlotsHint?.artist ?? "";
              return (
                <div
                  key={msg.id}
                  data-testid={`app-turn-${msg.id}`}
                  className="glass-card rounded-[16px] border-destructive/30 p-4 grid gap-3"
                >
                  <div className="grid gap-2.5">
                    {renderActiveQueryBar()}
                    <div className="flex items-start gap-2.5">
                      <TriangleAlert size={17} className="text-warning shrink-0 mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <p className="text-[14px] text-text m-0">
                          {msg.unsupportedModeMessage || msg.errorMessage || msg.text}
                        </p>
                      </div>
                    </div>
                  </div>
                  {renderAiElements(msg, onCorrectIntentChip)}
                  {!msg.emptyQueryPrompt && !msg.unsupportedModeMessage && (
                    <div className="grid gap-2">
                      <div className="flex flex-wrap gap-2">
                        {onRetryWithHybrid && activeIntentMode !== "hybrid" && (
                          <button
                            type="button"
                            className="secondary-button min-h-[44px] px-3 text-[12.5px] inline-flex items-center gap-1.5"
                            disabled={busy}
                            onClick={() => onRetryWithHybrid(msg)}
                          >
                            <Cpu size={14} aria-hidden="true" />
                            Tentar com Hybrid
                          </button>
                        )}
                        {msg.suggestedQuery && onRetryEditedQuery && (
                          <button
                            type="button"
                            className="secondary-button min-h-[44px] px-3 text-[12.5px] inline-flex items-center gap-1.5"
                            disabled={busy}
                            onClick={() => onRetryEditedQuery(msg, msg.suggestedQuery!, artistDraft)}
                          >
                            <RotateCw size={14} aria-hidden="true" />
                            Buscar “{msg.suggestedQuery}”
                          </button>
                        )}
                      </div>
                      {onRetryEditedQuery ? (
                        <form
                          className="flex flex-wrap items-center gap-2"
                          onSubmit={(e) => {
                            e.preventDefault();
                            if (queryDraft.trim()) onRetryEditedQuery(msg, queryDraft.trim(), artistDraft.trim());
                          }}
                        >
                          <input
                            aria-label="Editar busca"
                            value={queryDraft}
                            onChange={(e) => setErrorQueryDrafts((c) => ({ ...c, [msg.id]: e.target.value }))}
                            className="flex-1 min-w-[140px] min-h-[44px] px-3 rounded-[10px] bg-bg border border-border-strong text-text text-[13px]"
                          />
                          {msg.mode === "album" && (
                            <input
                              aria-label="Editar artista"
                              placeholder="Artista (opcional)"
                              value={artistDraft}
                              onChange={(e) => setAlbumArtistDrafts((c) => ({ ...c, [msg.id]: e.target.value }))}
                              className="flex-1 min-w-[120px] min-h-[44px] px-3 rounded-[10px] bg-bg border border-border-strong text-text text-[13px]"
                            />
                          )}
                          <button type="submit" className="primary-button min-h-[44px] text-[12px]" disabled={busy || !queryDraft.trim()}>
                            Tentar de novo
                          </button>
                        </form>
                      ) : (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            className="secondary-button min-h-[44px] text-[12px]"
                            disabled={busy}
                            onClick={() => onRetrySearch(msg)}
                          >
                            Tentar de novo
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            }

            // Loading state for pending turn
            if (msg.loading) {
              const searchingStatus = (
                <div className="rounded-[10px] border border-border bg-surface px-3 py-2 text-[13px] text-text-muted flex items-center gap-2.5">
                  <RefreshCw size={15} className="spin-icon text-accent shrink-0" aria-hidden="true" />
                  <span>{msg.text || `Buscando “${msg.normalizedQuery}”…`}</span>
                </div>
              );
              const aiElements = renderAiElements(msg, onCorrectIntentChip, {
                activeQueryMeta: renderActiveQueryBar(),
                searchingStatus,
              });
              return (
                <div key={msg.id} data-testid={`app-turn-${msg.id}`} className="grid gap-2.5">
                  {aiElements}
                  {isMobile && (
                    <div className="grid gap-2" data-testid="chat-loading-skeleton" aria-label="Carregando resultados">
                      {[0, 1].map((idx) => (
                        <div key={idx} className="mobile-skeleton-card">
                          <div className="mobile-skeleton-box" />
                          <div className="flex-1 grid gap-2">
                            <div className="mobile-skeleton-line w-2/3" />
                            <div className="mobile-skeleton-line w-2/5" />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            }

            // Album disambiguation inside active turn
            if ((msg.albumCandidates?.length ?? 0) > 0 || (msg.albumOtherCandidates?.length ?? 0) > 0) {
              const albums = msg.albumCandidates ?? [];
              const others = msg.albumOtherCandidates ?? [];
              const artists = msg.albumArtists ?? [];
              const artistFilterQuery = (artistFilters[msg.id] ?? "").trim().toLowerCase();
              const filteredAlbums = artistFilterQuery
                ? albums.filter((c) => c.artist.toLowerCase().includes(artistFilterQuery))
                : albums;
              const filteredOthers = artistFilterQuery
                ? others.filter((c) => c.artist.toLowerCase().includes(artistFilterQuery))
                : others;
              const totalCount = albums.length + others.length;
              return (
                <div key={msg.id} data-testid={`app-turn-${msg.id}`} className="assistant-response pt-0 grid gap-2.5">
                  {renderActiveQueryBar()}
                  {!isMobile && msg.command && (
                    <div className="command-row">
                      <div className="command-toggle trace-bar glass-control">
                        <code>&gt;_</code>
                        <span>{msg.command}</span>
                      </div>
                    </div>
                  )}
                  {renderAiElements(msg, onCorrectIntentChip)}
                  {totalCount > 1 && (
                    <div className="mobile-artist-filter">
                      <User size={15} className="shrink-0 text-text-muted" aria-hidden="true" />
                      <input
                        aria-label="Filtrar por artista"
                        placeholder="Filtrar por artista..."
                        value={artistFilters[msg.id] ?? ""}
                        onChange={(e) => setArtistFilters((c) => ({ ...c, [msg.id]: e.target.value }))}
                      />
                      {artistFilterQuery && (
                        <button
                          type="button"
                          className="mobile-field-clear"
                          aria-label="Limpar filtro de artista"
                          onClick={() => setArtistFilters((c) => ({ ...c, [msg.id]: "" }))}
                        >
                          <X size={13} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  )}
                  <div className="album-picker glass-card">
                    <div className="picker-head">
                      <div>
                        <h2 className="picker-title">Qual álbum você quer revisar?</h2>
                        <p className="picker-sub">
                          Lista oficial via MusicBrainz. Nada será baixado antes de confirmar.
                        </p>
                      </div>
                    </div>
                    {artists.length > 1 && (
                      <div className="artist-bar" aria-label="Filtrar por artista">
                        <span>Artista:</span>
                        {artists.map((artistName) => (
                          <button
                            key={artistName}
                            type="button"
                            className="mini-chip glass-control min-h-[44px]"
                            disabled={!isLatestInteractive || busy}
                            onClick={() => onSelectAlbumArtist(msg, artistName)}
                          >
                            {artistName}
                          </button>
                        ))}
                      </div>
                    )}
                    <div>
                      {filteredAlbums.map((cand, pos) => (
                        <article key={cand.id} className="album-opt min-w-0 max-w-full">
                          <div className="disc-badge overflow-hidden" aria-hidden="true">
                            {cand.cover_url ? (
                              <CoverImage src={cand.cover_url} alt={cand.title} className="h-full w-full object-cover" fallback={<Disc3 size={18} />} />
                            ) : (
                              <Disc3 size={18} />
                            )}
                          </div>
                          <div className="result-info min-w-0 max-w-full">
                            <div className="result-title min-w-0 max-w-full truncate" title={cand.title}>{cand.title}</div>
                            <div className="result-meta tabular-nums">
                              <span>{cand.artist}</span>
                              {formatCandidateDate(cand) && (
                                <>
                                  <span>·</span>
                                  <span>{formatCandidateDate(cand)}</span>
                                </>
                              )}
                              <span
                                className={`type-pill ${
                                  (cand.primary_type || "").toLowerCase() === "album" ? "album" : "single"
                                }`}
                              >
                                {cand.primary_type}
                                {cand.secondary_types.length ? ` (${cand.secondary_types.join(", ")})` : ""}
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            aria-label="Revisar faixas"
                            className={`${filteredAlbums.length === 1 || pos === 0 ? "btn-solid" : "btn-dl"} min-h-[44px] shrink-0`}
                            disabled={!isLatestInteractive || busy}
                            onClick={() => onSelectAlbumCandidate(msg, cand)}
                          >
                            <span>{isMobile ? "Revisar" : "Revisar faixas"}</span>
                            <ArrowRight size={14} aria-hidden="true" />
                          </button>
                        </article>
                      ))}
                      {others.length > 0 &&
                        msg.showOtherTypes &&
                        filteredOthers.map((cand) => (
                          <article key={cand.id} className="album-opt min-w-0 max-w-full">
                            <div className="disc-badge overflow-hidden" aria-hidden="true">
                              {cand.cover_url ? (
                                <CoverImage src={cand.cover_url} alt={cand.title} className="h-full w-full object-cover" fallback={<Disc3 size={18} />} />
                              ) : (
                                <Disc3 size={18} />
                              )}
                            </div>
                            <div className="result-info min-w-0 max-w-full">
                              <div className="result-title min-w-0 max-w-full truncate" title={cand.title}>{cand.title}</div>
                              <div className="result-meta tabular-nums">
                                <span>{cand.artist}</span>
                                {formatCandidateDate(cand) && (
                                  <>
                                    <span>·</span>
                                    <span>{formatCandidateDate(cand)}</span>
                                  </>
                                )}
                                <span
                                  className={`type-pill ${
                                    (cand.primary_type || "").toLowerCase() === "album" ? "album" : "single"
                                  }`}
                                >
                                  {cand.primary_type}
                                  {cand.secondary_types.length ? ` (${cand.secondary_types.join(", ")})` : ""}
                                </span>
                              </div>
                            </div>
                            <button
                              type="button"
                              aria-label="Revisar faixas"
                              className="btn-dl min-h-[44px] shrink-0"
                              disabled={!isLatestInteractive || busy}
                              onClick={() => onSelectAlbumCandidate(msg, cand)}
                            >
                              <span>{isMobile ? "Revisar" : "Revisar faixas"}</span>
                              <ArrowRight size={14} aria-hidden="true" />
                            </button>
                          </article>
                        ))}
                    </div>
                    <div className="picker-foot">
                      {others.length > 0 ? (
                        <button
                          type="button"
                          className="mini-chip glass-control min-h-[44px]"
                          onClick={() => onToggleOtherAlbumTypes(msg.id)}
                          aria-expanded={Boolean(msg.showOtherTypes)}
                        >
                          {msg.showOtherTypes
                            ? "Ocultar outros tipos"
                            : `Mostrar outros tipos (${others.length})`}
                        </button>
                      ) : (
                        <span />
                      )}
                      <span className="text-[11.5px] text-text-muted">Metadados verificados</span>
                    </div>
                  </div>
                </div>
              );
            }

            // Album empty state inside active turn
            if (msg.mode === "album" && msg.albumCandidates?.length === 0 && !msg.results) {
              const artistDraft = albumArtistDrafts[msg.id] ?? msg.intentSlotsHint?.artist ?? "";
              const queryDraft = errorQueryDrafts[msg.id] ?? msg.normalizedQuery;
              return (
                <div key={msg.id} data-testid={`app-turn-${msg.id}`} className="grid gap-2.5">
                  {renderActiveQueryBar()}
                  {renderAiElements(msg, onCorrectIntentChip)}
                  <form
                    className="glass-card rounded-[16px] p-4 grid gap-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (onRetryEditedQuery && queryDraft.trim() !== msg.normalizedQuery) {
                        onRetryEditedQuery(msg, queryDraft.trim(), artistDraft.trim());
                      } else {
                        onRetryEmptyAlbumSearch(msg, artistDraft);
                      }
                    }}
                  >
                  <div>
                    <h2 className="text-[15px] font-semibold text-text">Nenhum álbum encontrado</h2>
                    <p className="text-[13px] text-text-muted mt-0.5">
                      Não encontrei esse álbum para “{msg.normalizedQuery}”. Ajuste o título, informe o artista ou tente com Hybrid.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {onRetryWithHybrid && activeIntentMode !== "hybrid" && (
                      <button
                        type="button"
                        className="secondary-button min-h-[44px] px-3 text-[12.5px] inline-flex items-center gap-1.5"
                        disabled={!isLatestInteractive || busy}
                        onClick={() => onRetryWithHybrid(msg)}
                      >
                        <Cpu size={14} aria-hidden="true" />
                        Tentar com Hybrid
                      </button>
                    )}
                    {msg.suggestedQuery && onRetryEditedQuery && (
                      <button
                        type="button"
                        className="secondary-button min-h-[44px] px-3 text-[12.5px] inline-flex items-center gap-1.5"
                        disabled={!isLatestInteractive || busy}
                        onClick={() => onRetryEditedQuery(msg, msg.suggestedQuery!, artistDraft)}
                      >
                        <RotateCw size={14} aria-hidden="true" />
                        Buscar “{msg.suggestedQuery}”
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      aria-label="Editar título do álbum"
                      placeholder="Nome do álbum"
                      value={queryDraft}
                      onChange={(e) => setErrorQueryDrafts((c) => ({ ...c, [msg.id]: e.target.value }))}
                      className="flex-1 min-w-[140px] min-h-[44px] px-3 rounded-[10px] bg-bg border border-border-strong text-text text-[13px] placeholder:text-text-muted"
                    />
                    <input
                      aria-label="Informar artista"
                      placeholder="Nome do artista (ex: Polyphia)"
                      value={artistDraft}
                      onChange={(e) => {
                        const val = e.target.value;
                        setAlbumArtistDrafts((c) => ({ ...c, [msg.id]: val }));
                        onUpdateEmptyAlbumArtist(msg.id, val);
                      }}
                      className="flex-1 min-w-[140px] min-h-[44px] px-3 rounded-[10px] bg-bg border border-border-strong text-text text-[13px] placeholder:text-text-muted"
                    />
                    <button type="submit" className="primary-button min-h-[44px]" disabled={!isLatestInteractive || busy}>
                      Tentar de novo
                    </button>
                  </div>
                  </form>
                </div>
              );
            }

            // Artist disambiguation for latest
            if ((msg.artistCandidates?.length ?? 0) > 0) {
              return (
                <div
                  key={msg.id}
                  data-testid={`app-turn-${msg.id}`}
                  className="glass-card rounded-[20px] p-4 grid gap-3"
                >
                  {renderAiElements(msg, onCorrectIntentChip)}
                  <div>
                    <h2 className="text-[16px] font-semibold text-text">
                      {msg.artistFuzzyFallback
                        ? `Não encontrei “${msg.normalizedQuery}” exato. Algum destes artistas corresponde?`
                        : "Qual artista você quis dizer?"}
                    </h2>
                    <p className="text-[12px] text-text-muted mt-0.5">Selecione um artista para consultar os lançamentos.</p>
                  </div>
                  <div className="grid gap-2">
                    {(msg.artistCandidates ?? []).map((artist) => (
                      <button
                        key={artist.id}
                        type="button"
                        disabled={!isLatestInteractive || busy}
                        className="min-h-[44px] w-full min-w-0 max-w-full overflow-hidden flex items-center justify-between gap-3 rounded-[10px] border border-border-strong bg-bg px-3 py-2 text-left hover:border-accent"
                        onClick={() => onSelectArtistCandidate(msg, artist)}
                      >
                        <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-text">{artist.name}</span>
                        <span className="min-w-0 max-w-[45%] truncate text-right text-[12px] text-text-muted">
                          {[artist.country, artist.begin_year ? `desde ${artist.begin_year}` : null, artist.disambiguation]
                            .filter(Boolean)
                            .join(" · ") || "Artista"}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            }

            if (msg.pendingLatestChoice) {
              const choice = msg.pendingLatestChoice;
              return (
                <div
                  key={msg.id}
                  data-testid={`app-turn-${msg.id}`}
                  className="glass-card rounded-[20px] p-4 grid gap-3"
                >
                  {renderAiElements(msg, onCorrectIntentChip)}
                  <div>
                    <h2 className="text-[16px] font-semibold text-text">{choice.artist.name}</h2>
                    <p className="text-[13px] text-text-muted mt-0.5">
                      Você prefere as músicas mais recentes ou os álbuns mais recentes?
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="primary-button min-h-[44px]"
                      disabled={!isLatestInteractive || busy}
                      onClick={() => onSelectLatestChoice(msg, "tracks")}
                    >
                      Músicas
                    </button>
                    <button
                      type="button"
                      className="secondary-button min-h-[44px]"
                      disabled={!isLatestInteractive || busy}
                      onClick={() => onSelectLatestChoice(msg, "albums")}
                    >
                      Álbum
                    </button>
                  </div>
                </div>
              );
            }

            if (msg.pendingClarification) {
              const clarification = msg.pendingClarification;
              return (
                <div
                  key={msg.id}
                  data-testid={`clarification-card-${msg.id}`}
                  className="glass-card rounded-[20px] p-4 grid gap-3"
                >
                  {renderAiElements(msg, onCorrectIntentChip)}
                  <div>
                    <h2 className="text-[16px] font-semibold text-text">Qual opção você quis dizer?</h2>
                    <p className="text-[13px] text-text-muted mt-0.5">{clarification.question}</p>
                  </div>
                  <div className="grid gap-2">
                    {clarification.options.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        disabled={!isLatestInteractive || busy}
                        className="min-h-[44px] w-full min-w-0 max-w-full overflow-hidden break-words rounded-[10px] border border-border-strong bg-bg px-3.5 py-2.5 text-left text-[13px] text-text hover:border-accent"
                        onClick={() => onSelectClarificationOption?.(msg, option)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            }

            // Track search results (bound to this turn's normalizedQuery & requestId)
            const relevant = msg.results ?? [];
            const fallbackResults = msg.showAnyway ? (msg.irrelevantResults ?? []) : [];
            const shownResults = relevant.length > 0 ? relevant : fallbackResults;
            const isCmdExpanded = Boolean(expandedCommands[msg.id]);

            return (
              <div key={msg.id} data-testid={`app-turn-${msg.id}`} className="assistant-response pt-0">
                <div className="command-row">
                  <button
                    type="button"
                    className="command-toggle trace-bar glass-control"
                    aria-expanded={isCmdExpanded}
                    onClick={() => onToggleStepCommand?.(msg.id)}
                  >
                    <code>&gt;_</code>
                    <span>{msg.command || `Buscar ${shownResults.length} resultados para “${msg.normalizedQuery}”`}</span>
                    {isCmdExpanded ? <ChevronDown /> : <ChevronRight />}
                  </button>
                  {isCmdExpanded && (
                    <pre className="terminal">
                      <span>$ ytsearch3:{msg.normalizedQuery} audio</span>
                      {shownResults.map((result) => (
                        <span key={result.id} className="terminal-line">
                          ✓ {result.title} · {result.channel}
                        </span>
                      ))}
                    </pre>
                  )}
                </div>
                {renderAiElements(msg, onCorrectIntentChip)}

                {shownResults.length === 0 ? (
                  <div className="glass-card rounded-[20px] p-4 mt-3 grid gap-3">
                    <p className="text-[14px] text-text m-0">
                      Não encontrei nada para “{msg.normalizedQuery}”. Confira a grafia ou tente outro termo.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className="btn-solid min-h-[44px]"
                        disabled={!isLatestInteractive || busy}
                        onClick={() => onRetrySearch(msg)}
                      >
                        Tentar de novo
                      </button>
                      {(msg.irrelevantResults?.length ?? 0) > 0 && !msg.showAnyway && (
                        <button
                          type="button"
                          className="btn-ghost-sm glass-control min-h-[44px]"
                          disabled={!isLatestInteractive || busy}
                          onClick={() => onShowAnyway(msg)}
                        >
                          Mostrar mesmo assim
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="response-copy">
                      {msg.text && !msg.text.startsWith("Buscando ") && !msg.text.startsWith("Buscando “")
                        ? msg.text
                        : replaceTarget
                          ? "Encontrei estas opções. Escolha a nova versão para substituir a faixa atual."
                          : "Encontrei estas opções. Escolha uma para revisar o plano de download."}
                    </p>
                    <p className="search-query-label">
                      {isMobile ? "Toque na capa para ouvir a prévia" : "Passe o mouse na capa para ouvir a prévia"} · Busca usada: “{msg.normalizedQuery}”
                    </p>
                    <div className="results-panel glass-card">
                      <div className="result-list">
                        {shownResults.map((result, index) => {
                          const previewKey = `search:${msg.id}:${result.id}`;
                          const isPreviewOpen = activePreviewKey === previewKey;
                          return (
                            <div key={result.id}>
                              <article className="result-card track-result min-w-0 max-w-full">
                                <button
                                  type="button"
                                  className={`thumb-wrap secondary-button min-h-[44px]${isPreviewOpen ? " previewing" : ""}`}
                                  aria-label={isPreviewOpen ? "Ocultar prévia" : "Prévia"}
                                  aria-expanded={isPreviewOpen}
                                  title="Ouvir prévia"
                                  disabled={!isLatestInteractive || busy}
                                  onClick={() => togglePreviewKey(previewKey)}
                                >
                                  <CoverImage
                                    src={result.coverRef}
                                    alt=""
                                    className="h-full w-full object-cover"
                                    fallback={
                                      <>
                                        <Music2 size={18} aria-hidden="true" />
                                        <span className="sr-only">0{index + 1}</span>
                                      </>
                                    }
                                  />
                                  <span className="thumb-play" aria-hidden="true">
                                    {isPreviewOpen ? <Pause size={16} /> : <Play size={16} />}
                                  </span>
                                </button>
                                <div className="result-info min-w-0 max-w-full">
                                  <h3
                                    className="result-title min-w-0 max-w-full truncate"
                                    title={result.title}
                                  >
                                    {result.title}
                                  </h3>
                                  <div className="result-meta tabular-nums">
                                    <span>{result.channel}</span>
                                    {result.is_topic && (
                                      <span
                                        data-testid="topic-badge"
                                        className="inline-flex items-center rounded-full bg-accent/15 px-2 py-0.5 text-[10.5px] font-semibold text-accent"
                                      >
                                        Tema
                                      </span>
                                    )}
                                    <span>·</span>
                                    <span>{formatDuration(result.duration_sec)}</span>
                                    {isPreviewOpen && (
                                      <span className="text-accent font-medium">· Tocando prévia</span>
                                    )}
                                  </div>
                                  {result.similar_in_library && (
                                    <div className="similar">
                                      <Search size={13} /> Parecido na biblioteca: {result.similar_track_title}
                                    </div>
                                  )}
                                </div>
                                <div className="result-actions">
                                  {result.channel && onPinArtist && (
                                    <button
                                      type="button"
                                      aria-label="Fixar artista"
                                      title="Fixar artista na busca"
                                      className="btn-ghost-sm glass-control min-h-[44px]"
                                      disabled={!isLatestInteractive || busy}
                                      onClick={() => onPinArtist(result.channel)}
                                    >
                                      <Pin size={13} aria-hidden="true" />
                                      <span>Fixar</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="btn-dl min-h-[44px]"
                                    disabled={!isLatestInteractive || busy}
                                    onClick={() => {
                                      setActivePreviewKey(null);
                                      onDownloadResult(msg, result);
                                    }}
                                  >
                                    {replaceTarget ? <RefreshCw size={15} /> : <Download size={15} />}
                                    <span>{replaceTarget ? "Substituir" : "Baixar"}</span>
                                  </button>
                                </div>
                              </article>
                              {isPreviewOpen && (
                                <div className="px-4 pb-3">
                                  <YouTubeEmbedPreview
                                    candidateId={result.candidate_id}
                                    videoId={result.id}
                                    getCandidateAudioPreview={getCandidateAudioPreview}
                                    getCandidateEmbed={getCandidateEmbed}
                                  />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      <div className="refine-footer">
                        <div className="chip-strip">
                          <button
                            type="button"
                            className="mini-chip quick-chip glass-control min-h-[44px]"
                            disabled={!isLatestInteractive || busy}
                            onClick={() => (onRejectCandidates ? onRejectCandidates(msg, shownResults) : onRetryLive?.(msg))}
                          >
                            Nenhum destes · buscar outros
                          </button>
                          {REFINEMENT_SEARCH_TAGS.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              className="mini-chip quick-chip glass-control min-h-[44px]"
                              disabled={!isLatestInteractive || busy}
                              onClick={() =>
                                onRejectCandidates ? onRejectCandidates(msg, shownResults, tag) : onRetryLive?.(msg, tag)
                              }
                            >
                              {tag}
                            </button>
                          ))}
                          {(() => {
                            const msgEvents = chatEvents.filter((ev) => !ev.refMessageId || ev.refMessageId === msg.id);
                            if (msgEvents.length === 0) return null;
                            const isActOpen = Boolean(expandedActivities[msg.id]);
                            return (
                              <button
                                type="button"
                                className="mini-chip glass-control min-h-[44px]"
                                aria-expanded={isActOpen}
                                onClick={() => setExpandedActivities((c) => ({ ...c, [msg.id]: !isActOpen }))}
                              >
                                <Clock size={13} />
                                <span>Ver atividade ({msgEvents.length})</span>
                                {isActOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              </button>
                            );
                          })()}
                        </div>
                        <form
                          className="inline-cmd glass-control"
                          onSubmit={(event) => {
                            event.preventDefault();
                            const suffix = (refinementDrafts[msg.id] ?? "").trim();
                            if (!suffix || !isLatestInteractive || busy) return;
                            if (onRejectCandidates) onRejectCandidates(msg, shownResults, suffix);
                            else onRetryLive?.(msg, suffix);
                            setRefinementDrafts((current) => ({ ...current, [msg.id]: "" }));
                          }}
                        >
                          <label className="sr-only" htmlFor={`search-refinement-${msg.id}`}>
                            Outro refinamento de busca
                          </label>
                          <input
                            id={`search-refinement-${msg.id}`}
                            type="text"
                            value={refinementDrafts[msg.id] ?? ""}
                            placeholder="Refinar busca (ex.: acústico, live, remaster…)"
                            disabled={!isLatestInteractive || busy}
                            onChange={(event) =>
                              setRefinementDrafts((current) => ({ ...current, [msg.id]: event.target.value }))
                            }
                          />
                          <button
                            type="submit"
                            aria-label="Aplicar refinamento"
                            className={`min-h-[44px]${(refinementDrafts[msg.id] ?? "").trim() ? " ready" : ""}`}
                            disabled={!isLatestInteractive || busy || !(refinementDrafts[msg.id] ?? "").trim()}
                          >
                            Aplicar
                          </button>
                        </form>
                        {expandedActivities[msg.id] && (
                          <ul className="rounded-[12px] border border-border bg-bg/50 p-3 grid gap-1.5 text-[12px] list-none m-0 mt-2.5">
                            {chatEvents
                              .filter((ev) => !ev.refMessageId || ev.refMessageId === msg.id)
                              .map((ev) => {
                                const formatted = formatChatEventPtBr(ev);
                                const time = new Date(ev.ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
                                return (
                                  <li key={ev.id} className="flex items-start gap-2 text-text-muted">
                                    <span className="font-mono text-[11px] shrink-0">{time}</span>
                                    <span className="text-text">{formatted.label}</span>
                                    {formatted.detail && <span className="text-text-muted">— {formatted.detail}</span>}
                                  </li>
                                );
                              })}
                          </ul>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {!isNearBottom && (
        <button
          type="button"
          data-testid="scroll-to-bottom"
          aria-label="Ir para o fim"
          onClick={scrollToBottom}
          className="scroll-to-bottom-btn"
        >
          <ArrowDown size={18} />
          <span>Ir para o fim</span>
          {hasUnreadBelow && <span className="status-dot" data-testid="unread-dot" />}
        </button>
      )}
    </div>
  );
}
