import { useState } from "react";
import { ChevronDown, ChevronRight, Music2, X } from "lucide-react";
import { CoverImage } from "./CoverImage";
import { isYoutubeAuthError, YOUTUBE_AUTH_FRIENDLY_MESSAGE } from "../lib/youtubeErrors";
import { classifyDownloadError } from "../lib/downloadErrors";
import {
  deriveDownloadBatch,
  getJobBatchId,
  getJobErrorMessage,
  type DownloadJob,
  type ReviewReason,
} from "@udeck/contracts";

export type GroupedDownloadEntry =
  | { type: "single"; job: DownloadJob }
  | { type: "batch"; batchId: string; jobs: DownloadJob[] };

const ACTIVE_STATUSES = new Set([
  "queued",
  "resolving",
  "downloading",
  "converting",
  "tagging",
  "indexing",
]);

const IN_PROGRESS_STATUSES = new Set([
  "resolving",
  "downloading",
  "converting",
  "tagging",
  "indexing",
]);

export function isActiveJobStatus(status: string): boolean {
  return ACTIVE_STATUSES.has(status);
}

export function isInProgressJobStatus(status: string): boolean {
  return IN_PROGRESS_STATUSES.has(status);
}

export function countActiveJobs(jobs: DownloadJob[]): number {
  return jobs.filter((job) => ACTIVE_STATUSES.has(job.status)).length;
}

export function groupDownloadEntries(jobs: DownloadJob[]): GroupedDownloadEntry[] {
  const batches = new Map<string, DownloadJob[]>();
  const orderedEntries: GroupedDownloadEntry[] = [];
  for (const job of jobs) {
    const batchId = getJobBatchId(job);
    if (batchId) {
      const existing = batches.get(batchId);
      if (existing) {
        existing.push(job);
      } else {
        const list = [job];
        batches.set(batchId, list);
        orderedEntries.push({ type: "batch", batchId, jobs: list });
      }
    } else {
      orderedEntries.push({ type: "single", job });
    }
  }
  for (const entry of orderedEntries) {
    if (entry.type === "batch") {
      entry.jobs.sort((a, b) => {
        const discDiff = (a.disc_number ?? 1) - (b.disc_number ?? 1);
        if (discDiff !== 0) return discDiff;
        const trackDiff = (a.track_number ?? 9999) - (b.track_number ?? 9999);
        if (trackDiff !== 0) return trackDiff;
        return a.job_id.localeCompare(b.job_id);
      });
    }
  }
  return orderedEntries;
}

interface DownloadQueuePanelProps {
  jobs: DownloadJob[];
  busy: boolean;
  hasOpenPlan: boolean;
  jobActionId: string | null;
  variant: "rail" | "drawer" | "page";
  onCloseDrawer?: () => void;
  onClearLogs: () => void;
  onCancelJob: (job: DownloadJob) => void;
  onRequestCancelBatch: (batchId: string, title: string, activeCount: number) => void;
  onCopyText: (label: string, text: string, id: string, setter: (v: string | null) => void) => void;
  onGoToChatMessage?: (chatId: string | null | undefined, batchId: string | null | undefined, jobId: string) => void;
  onReplaceJob?: (job: DownloadJob) => void;
  onRetryJob?: (job: DownloadJob) => void;
  onRetryAllFailed?: () => void;
  onOpenCookiesSettings?: () => void;
  onConnectYoutubeAndRetry?: (job: DownloadJob) => void;
}

const REVIEW_REASON_FRIENDLY_PT_BR: Record<ReviewReason, string> = {
  no_confident_match: "Nenhuma opção confiável encontrada. Escolha no chat.",
  ambiguous: "Mais de uma opção parecida. Escolha no chat.",
  already_in_library: "Essa faixa já existe na sua biblioteca.",
  duration_mismatch: "A duração encontrada difere da esperada.",
};

function sanitizeDiagnosticLine(line: string): string {
  return line
    .replace(/https?:\/\/[^\s"'<>]+|(?:www\.)?(?:youtube\.com|youtu\.be)\/[^\s"'<>]+/gi, "[link removido]")
    .replace(/[A-Za-z]:\\(?:[^\s\\/:*?"<>|]+\\)*[^\s\\/:*?"<>|]*/g, "[caminho]")
    .replace(/(^|[\s=:"'(\[])(\/(?:[^\s/"'<>]+\/){2,}[^\s"'<>]*)/g, "$1[caminho]");
}

function getHumanReviewMessage(job: DownloadJob): string {
  const raw = job.reviewMessage?.trim();
  if (raw && !/NEEDS_REVIEW:|score=|https?:\/\/|youtube\.com|youtu\.be/i.test(raw)) {
    return sanitizeDiagnosticLine(raw);
  }
  if (job.reviewReason && REVIEW_REASON_FRIENDLY_PT_BR[job.reviewReason]) {
    return REVIEW_REASON_FRIENDLY_PT_BR[job.reviewReason];
  }
  return "Precisa de revisão no chat.";
}

function getHumanErrorMessage(job: DownloadJob): string | null {
  const raw = getJobErrorMessage(job)?.trim();
  if (!raw) return null;
  if (/^NEEDS_REVIEW:/i.test(raw)) return null;
  return sanitizeDiagnosticLine(raw);
}

type DownloadJobWithMeta = DownloadJob & {
  artist?: string | null;
  album?: string | null;
  batchTitle?: string | null;
};

function formatCleanTrackTitle(job: DownloadJob): string {
  const meta = job as DownloadJobWithMeta;
  let title = (job.query ?? "").trim();
  const artist = (meta.artist ?? "").trim();
  if (artist) {
    const escaped = artist.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const artistPrefix = new RegExp(`^${escaped}\\s+[-–—]\\s+`, "i");
    title = title.replace(artistPrefix, "");
  } else {
    const dashMatch = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    if (dashMatch) title = dashMatch[2];
  }
  title = title
    .replace(/\s*[\[(](?:official\s*(?:audio|video|music\s*video|lyric\s*video|visualizer)|lyrics?|audio|visualizer|hd|4k)[\])]\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return title || (job.query ?? "").trim();
}

function getCompletedAlbumKey(job: DownloadJob): string {
  const meta = job as DownloadJobWithMeta;
  return (meta.album ?? meta.batchTitle ?? "").trim() || "Avulsas";
}

function slugifyAlbumKey(album: string): string {
  return album
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "avulsas";
}

const INDETERMINATE_STAGES = new Set([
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

const INDETERMINATE_STAGE_HINTS: Record<string, string> = {
  queued: "Aguardando",
  resolving: "Buscando faixa…",
  extracting: "Buscando faixa…",
  extraction: "Buscando faixa…",
  preparing: "Preparando…",
  solving_challenge: "Resolvendo desafio…",
  downloading: "Iniciando…",
  converting: "FFmpeg…",
  embedding_cover: "Capa e tags…",
  saving: "Gravando…",
  tagging: "Metadados…",
  indexing: "Biblioteca…",
};

function downloadStatusLabel(stageOrStatus: string) {
  const labels: Record<string, string> = {
    queued: "Na fila",
    resolving: "Obtendo informações",
    extracting: "Obtendo informações",
    extraction: "Obtendo informações",
    preparing: "Obtendo informações",
    solving_challenge: "Verificando YouTube",
    downloading: "Baixando",
    converting: "Convertendo áudio",
    embedding_cover: "Adicionando capa",
    saving: "Salvando arquivo",
    tagging: "Aplicando tags",
    indexing: "Indexando",
    done: "Concluído",
    completed: "Concluído",
    error: "Falhou",
    failed: "Falhou",
    interrupted: "Interrompido",
    needs_review: "Precisa de revisão",
    canceled: "Cancelado",
    cancelled: "Cancelado",
    skipped: "Ignorado",
  };
  return labels[stageOrStatus] ?? stageOrStatus;
}

function formatProgressMeta(
  job: DownloadJob,
  stageKey: string,
  isIndeterminate: boolean,
  pct: number,
  speedText: string,
  etaText: string,
): string {
  const fmt = (job.format || "m4a").toUpperCase();
  const detail = (job.stageDetail ?? job.stage_detail ?? "").trim();

  if (job.status === "queued") {
    return `${fmt} · Aguardando`;
  }
  if (job.status === "done") {
    return `${fmt} · 100%`;
  }
  if (!isActiveJobStatus(job.status)) {
    return fmt;
  }
  if (isIndeterminate) {
    const hint = detail || INDETERMINATE_STAGE_HINTS[stageKey] || "Aguarde…";
    return `${fmt} · ${hint}`;
  }
  return [fmt, `${pct}%`, speedText, etaText, detail].filter(Boolean).join(" · ");
}

function formatSpeed(bytesPerSec?: number | null) {
  if (!bytesPerSec || bytesPerSec <= 0) return "";
  if (bytesPerSec >= 1_000_000) return `${(bytesPerSec / 1_000_000).toFixed(1)} MB/s`;
  return `${Math.round(bytesPerSec / 1000)} KB/s`;
}

function formatEta(seconds?: number | null) {
  if (seconds === null || seconds === undefined || seconds < 0) return "";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatDuration(seconds?: number | null) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return "--:--";
  }
  const totalSeconds = Math.round(seconds);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function DownloadQueuePanel({
  jobs,
  busy,
  hasOpenPlan,
  jobActionId,
  variant,
  onCloseDrawer,
  onClearLogs,
  onCancelJob,
  onRequestCancelBatch,
  onCopyText,
  onGoToChatMessage,
  onReplaceJob,
  onRetryJob,
  onRetryAllFailed,
  onOpenCookiesSettings,
  onConnectYoutubeAndRetry,
}: DownloadQueuePanelProps) {
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const [expandedErrors, setExpandedErrors] = useState<Record<string, boolean>>({});
  const [expandedBatches, setExpandedBatches] = useState<Record<string, boolean>>({});
  const [expandedCompletedAlbums, setExpandedCompletedAlbums] = useState<Record<string, boolean>>({});
  const [copiedLogId, setCopiedLogId] = useState<string | null>(null);
  const [copiedErrorId, setCopiedErrorId] = useState<string | null>(null);

  if (jobs.length === 0) {
    return null;
  }

  const orderedEntries = groupDownloadEntries(jobs);
  const topLevelCount = orderedEntries.length;

  const activeEntries: GroupedDownloadEntry[] = [];
  const completedByAlbum = new Map<string, { album: string; jobs: DownloadJob[] }>();
  for (const entry of orderedEntries) {
    if (entry.type === "single" && entry.job.status === "done") {
      const album = getCompletedAlbumKey(entry.job);
      const key = album.toLowerCase();
      const existing = completedByAlbum.get(key);
      if (existing) existing.jobs.push(entry.job);
      else completedByAlbum.set(key, { album, jobs: [entry.job] });
      continue;
    }
    activeEntries.push(entry);
  }
  const completedAlbumGroups = Array.from(completedByAlbum.entries());

  const renderSingleCard = (job: DownloadJob) => {
    const isFailed = job.status === "error" || job.status === "failed";
    const isInterrupted = job.status === "interrupted";
    const isNeedsReview = job.status === "needs_review";
    const logLines = (job.log_tail ?? []).map(sanitizeDiagnosticLine);
    const isLogExpanded = expandedLogs[job.job_id] ?? (isFailed && logLines.length > 0);
    const isTerminal = !isActiveJobStatus(job.status);
    const stageKey = isTerminal ? job.status : String(job.stage || job.status);
    const isIndeterminate =
      isActiveJobStatus(job.status) &&
      job.status !== "queued" &&
      (job.progress === null || INDETERMINATE_STAGES.has(stageKey));
    const pct = Math.max(0, Math.min(100, Math.round(job.progress ?? job.progress_pct ?? 0)));
    const speedText = formatSpeed(job.speed);
    const etaText = formatEta(job.eta);
    const progressMeta = formatProgressMeta(job, stageKey, isIndeterminate, pct, speedText, etaText);
    const rawError = getJobErrorMessage(job);
    const classifiedError = classifyDownloadError(rawError);
    const isAuthError = isFailed && (classifiedError.isAuthError || isYoutubeAuthError(rawError));
    const isNetworkError = isFailed && classifiedError.isNetworkError;
    const shortError = isNeedsReview
      ? null
      : isAuthError
        ? YOUTUBE_AUTH_FRIENDLY_MESSAGE
        : isNetworkError
          ? classifiedError.friendlyMessage
          : getHumanErrorMessage(job);
    const rawErrorSanitized = rawError ? sanitizeDiagnosticLine(rawError) : null;
    const hasDistinctRawError = Boolean(
      (isAuthError || isNetworkError) && rawErrorSanitized && rawErrorSanitized !== shortError,
    );
    const canExpandError = Boolean(
      shortError &&
        (hasDistinctRawError || shortError.length > 90 || shortError.includes("\n")),
    );
    const isErrorExpanded = Boolean(expandedErrors[job.job_id]);
    const expandErrorLabel = isNetworkError
      ? isErrorExpanded
        ? "Ocultar detalhes"
        : "Detalhes"
      : isErrorExpanded
        ? "Ocultar erro"
        : "Ver erro completo";

    const cleanTitle = formatCleanTrackTitle(job);

    return (
      <article className="download-job w-full min-w-0 shrink-0 flex-col items-stretch" key={job.job_id} data-testid={`download-job-${job.job_id}`}>
        <div className="download-job-main w-full min-w-0">
          <div className="flex items-center gap-2.5 min-w-0 w-full">
            <div className="w-10 h-10 rounded-[8px] bg-surface-raised border border-border overflow-hidden shrink-0 grid place-items-center text-text-muted">
              <CoverImage
                src={job.coverRef}
                alt=""
                className="h-full w-full object-cover"
                fallback={<Music2 size={16} aria-hidden="true" />}
              />
            </div>
            <div className="min-w-0 flex-1 grid gap-1 w-full">
              <div className="download-job-title">
                <strong title={job.query}>{cleanTitle}</strong>
                <div className="download-job-badges">
                  <span className={`job-status ${job.status}`}>{downloadStatusLabel(stageKey)}</span>
                  <span className="job-format-progress">{progressMeta}</span>
                </div>
              </div>
            </div>
          </div>
          <div
            className={`job-progress w-full ${isIndeterminate ? "indeterminate" : ""}`}
            role="progressbar"
            aria-label={`Progresso de ${cleanTitle}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={isIndeterminate ? undefined : pct}
          >
            <span style={isIndeterminate ? undefined : { width: `${pct}%` }} />
          </div>
          {isNeedsReview && (
            <div className="flex flex-wrap items-center justify-between gap-2 mt-1.5">
              <p className="text-[12px] text-warning m-0 leading-snug">{getHumanReviewMessage(job)}</p>
              {onGoToChatMessage && (
                <button
                  type="button"
                  className="secondary-button min-h-[44px] px-3 text-[12px] shrink-0"
                  onClick={() => onGoToChatMessage(job.chatId, getJobBatchId(job), job.job_id)}
                >
                  Ir para o chat
                </button>
              )}
            </div>
          )}
          {job.musicbrainz_duration_match === false && (
            <p className="text-[12px] text-warning m-0 leading-snug" role="status">
              Duração diferente do MusicBrainz: catálogo {formatDuration(job.musicbrainz_duration_ms != null ? job.musicbrainz_duration_ms / 1000 : null)};
              arquivo {formatDuration(job.musicbrainz_duration_sec)}.
            </p>
          )}
          {shortError && (
            <div className="job-error-wrap flex flex-col gap-1.5 min-w-0 w-full">
              <p className={isErrorExpanded ? "job-error" : "job-error clamped"}>{shortError}</p>
              {canExpandError && (
                <div className="job-error-actions flex flex-wrap items-center gap-3 mt-0">
                  <button
                    type="button"
                    className="text-link-button"
                    aria-expanded={isErrorExpanded}
                    onClick={() =>
                      setExpandedErrors((current) => ({
                        ...current,
                        [job.job_id]: !isErrorExpanded,
                      }))
                    }
                  >
                    {expandErrorLabel}
                  </button>
                  {isErrorExpanded && (
                    <button
                      type="button"
                      className="text-link-button"
                      onClick={() =>
                        onCopyText(
                          "erro",
                          rawErrorSanitized || shortError,
                          job.job_id,
                          setCopiedErrorId,
                        )
                      }
                    >
                      {copiedErrorId === job.job_id ? "Copiado" : "Copiar erro"}
                    </button>
                  )}
                </div>
              )}
              {isErrorExpanded && hasDistinctRawError && (
                <pre
                  data-testid={`job-full-error-${job.job_id}`}
                  className="m-0 whitespace-pre-wrap break-words rounded-[8px] border border-border bg-surface-raised p-2 font-mono text-[11px] leading-relaxed text-text-muted"
                >
                  {rawErrorSanitized}
                </pre>
              )}
              {isAuthError && (onConnectYoutubeAndRetry || onOpenCookiesSettings) && (
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {onConnectYoutubeAndRetry && (
                    <button
                      type="button"
                      className="primary-button min-h-[36px] px-2.5 text-[12px] shrink-0"
                      disabled={busy}
                      onClick={() => onConnectYoutubeAndRetry(job)}
                    >
                      Conectar YouTube e retentar
                    </button>
                  )}
                  {onOpenCookiesSettings && (
                    <button
                      type="button"
                      className="secondary-button min-h-[36px] px-2.5 text-[12px] shrink-0"
                      onClick={onOpenCookiesSettings}
                    >
                      Configurar cookies
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          {logLines.length > 0 && (
            <div className="job-log-wrap">
              <div className="job-log-bar">
                <button
                  type="button"
                  className="job-log-toggle"
                  aria-expanded={isLogExpanded}
                  onClick={() => setExpandedLogs((current) => ({ ...current, [job.job_id]: !isLogExpanded }))}
                >
                  <code>&gt;_</code>
                  <span>Ver detalhes ({logLines.length})</span>
                  {isLogExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                </button>
                {isLogExpanded && (
                  <button
                    type="button"
                    className="text-link-button"
                    onClick={() => onCopyText("detalhes", logLines.join("\n"), job.job_id, setCopiedLogId)}
                  >
                    {copiedLogId === job.job_id ? "Copiado" : "Copiar"}
                  </button>
                )}
              </div>
              {isLogExpanded && (
                <pre
                  className="job-terminal"
                  ref={(el) => {
                    if (el) el.scrollTop = el.scrollHeight;
                  }}
                >
                  {logLines.map((line, idx) => (
                    <span
                      key={idx}
                      className={isFailed && idx >= Math.max(0, logLines.length - 3) ? "job-terminal-highlight" : ""}
                    >
                      {line}
                    </span>
                  ))}
                </pre>
              )}
            </div>
          )}
        </div>
        {["queued", "resolving", "downloading", "converting", "tagging", "indexing"].includes(job.status) && (
          <div className="download-job-actions">
            <button
              className="secondary-button"
              onClick={() => onCancelJob(job)}
              disabled={jobActionId === job.job_id || hasOpenPlan}
              aria-label={`Cancelar download de ${job.query}`}
            >
              {jobActionId === job.job_id ? "Aguarde…" : "Cancelar"}
            </button>
          </div>
        )}
        {(isFailed || isInterrupted) && onRetryJob && (
          <div className="download-job-actions">
            <button
              type="button"
              className="primary-button min-h-[44px] px-3 text-[12px]"
              onClick={() => onRetryJob(job)}
              disabled={jobActionId === job.job_id || hasOpenPlan || busy}
            >
              {isInterrupted ? "Retomar" : "Tentar novamente"}
            </button>
          </div>
        )}
        {job.status === "done" && job.trackId && onReplaceJob && (
          <div className="download-job-actions">
            <button
              type="button"
              className="secondary-button min-h-[44px] px-3 text-[12px]"
              onClick={() => onReplaceJob(job)}
              disabled={hasOpenPlan}
              title={`Substituir ${job.query}`}
            >
              Substituir
            </button>
          </div>
        )}
      </article>
    );
  };

  return (
    <section
      className={`downloads-panel flex-1 min-h-0 min-w-0 max-w-full flex flex-col ${
        variant === "page" ? "overflow-visible" : "overflow-hidden"
      }`}
      aria-label="Fila de downloads"
    >
      <header className="sticky top-0 z-10 bg-bg border-b border-border px-4 py-3 flex flex-wrap items-center justify-between gap-2 shrink-0 min-w-0 max-w-full">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <h2 className="text-[14px] font-semibold text-text m-0 truncate">Downloads</h2>
          <span className="text-[12px] text-text-muted shrink-0">·</span>
          <span className="text-[12px] text-text-muted whitespace-nowrap shrink-0" data-testid="downloads-count">
            {topLevelCount} {topLevelCount === 1 ? "item" : "itens"}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {onRetryAllFailed &&
            jobs.some((job) => ["error", "failed", "interrupted"].includes(job.status)) && (
              <button
                type="button"
                className="primary-button min-h-[44px] px-3 text-[12px] shrink-0"
                onClick={onRetryAllFailed}
                disabled={busy || hasOpenPlan}
              >
                Tentar todas as falhas
              </button>
            )}
          {jobs.some((job) => ["done", "error", "failed", "interrupted", "needs_review", "canceled", "skipped"].includes(job.status)) && (
            <button type="button" className="secondary-button min-h-[44px] px-3 text-[12px] shrink-0" onClick={onClearLogs} disabled={busy || hasOpenPlan}>
              Limpar
            </button>
          )}
          {variant === "drawer" && onCloseDrawer && (
            <button
              type="button"
              className="icon-button w-[44px] h-[44px] shrink-0"
              aria-label="Fechar downloads"
              onClick={onCloseDrawer}
            >
              <X size={18} />
            </button>
          )}
        </div>
      </header>
      <div className="download-list">
        {activeEntries.map((entry) => {
          if (entry.type === "single") return renderSingleCard(entry.job);
          const { batchId, jobs: batchJobs } = entry;
          const derived = deriveDownloadBatch(batchId, batchJobs);
          const {
            title,
            completed: doneCount,
            active: activeCount,
            inProgress: derivedInProgress,
            queued: derivedQueued,
            failed: failedCount,
            needsReviewCount,
            skipped: skippedCount,
            progressPct: avgPct,
          } = derived;
          const queuedCount =
            typeof derivedQueued === "number"
              ? derivedQueued
              : batchJobs.filter((j) => j.status === "queued").length;
          const inProgressCount =
            typeof derivedInProgress === "number"
              ? derivedInProgress
              : batchJobs.filter((j) => isInProgressJobStatus(j.status)).length;
          const isOpen = expandedBatches[batchId] ?? (failedCount > 0 || needsReviewCount > 0);

          return (
            <article className="download-job w-full shrink-0 flex-col items-stretch min-w-0 max-w-full" key={`batch-${batchId}`} data-testid={`batch-card-${batchId}`}>
              <div className="sticky top-0 z-[5] bg-surface pb-2 grid gap-2 w-full min-w-0 max-w-full" data-testid={`batch-header-${batchId}`}>
                <div className="flex items-center justify-between gap-2 w-full min-w-0">
                  <div className="min-w-0 flex-1">
                    <div className="download-job-title">
                      <strong title={title}>{title}</strong>
                      <span className="job-format-progress">{avgPct}%</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-text-muted mt-1" data-testid={`batch-counters-${batchId}`}>
                      <span className="text-accent">Concluídas: {doneCount}/{batchJobs.length}</span>
                      {inProgressCount > 0 && <span>· Em andamento: {inProgressCount}</span>}
                      {queuedCount > 0 && <span>· Na fila: {queuedCount}</span>}
                      {needsReviewCount > 0 && <span className="text-warning">· Revisar: {needsReviewCount}</span>}
                      {failedCount > 0 && <span className="text-warning">· Falhas: {failedCount}</span>}
                      {skippedCount > 0 && <span>· Ignoradas/Canceladas: {skippedCount}</span>}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="secondary-button min-w-[44px] min-h-[44px] px-2.5 shrink-0 inline-grid place-items-center"
                    aria-expanded={isOpen}
                    aria-label={`Alternar faixas de ${title}`}
                    onClick={() => setExpandedBatches((c) => ({ ...c, [batchId]: !isOpen }))}
                  >
                    {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                </div>
                <div className="job-progress w-full my-0" role="progressbar" aria-label={`Progresso de ${title}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={avgPct}>
                  <span style={{ width: `${avgPct}%` }} />
                </div>
                {activeCount > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="secondary-button min-h-[44px] px-3 text-[12px]"
                      disabled={hasOpenPlan}
                      onClick={() => onRequestCancelBatch(batchId, title, activeCount)}
                    >
                      Cancelar lote
                    </button>
                  </div>
                )}
              </div>
              {isOpen && (
                <div
                  data-testid={`batch-tracks-${batchId}`}
                  className={
                    variant === "rail"
                      ? "max-h-[360px] overflow-y-auto overflow-x-hidden flex flex-col gap-2 border-t border-border pt-2.5 w-full min-w-0 max-w-full"
                      : "flex flex-col gap-2 border-t border-border pt-2.5 w-full min-w-0 max-w-full"
                  }
                >
                  {batchJobs.map(renderSingleCard)}
                </div>
              )}
            </article>
          );
        })}
        {completedAlbumGroups.length > 0 && (
          <div className="grid gap-1.5 pt-1" data-testid="completed-downloads-section">
            <span className="text-[11px] font-medium text-text-muted px-0.5">Concluídos</span>
            {completedAlbumGroups.map(([albumKey, group]) => {
              const hasWarning = group.jobs.some((j) => j.musicbrainz_duration_match === false);
              const isOpen = expandedCompletedAlbums[albumKey] ?? hasWarning;
              const slug = slugifyAlbumKey(group.album);
              return (
                <article
                  key={`done-album-${albumKey}`}
                  data-testid={`completed-album-group-${slug}`}
                  className="rounded-[10px] border border-border-strong bg-surface px-3 py-2 grid gap-1.5"
                >
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setExpandedCompletedAlbums((c) => ({ ...c, [albumKey]: !isOpen }))}
                    className="flex min-h-[36px] w-full items-center justify-between gap-2 text-left bg-transparent border-0 p-0 text-text cursor-pointer"
                  >
                    <div className="min-w-0 flex-1 flex items-center gap-2">
                      <span className="truncate text-[13px] font-semibold">{group.album}</span>
                      <span className="shrink-0 text-[11px] text-text-muted tabular-nums">
                        {group.jobs.length} {group.jobs.length === 1 ? "faixa" : "faixas"}
                      </span>
                      <span className="shrink-0 text-[11px] text-accent">Concluído</span>
                    </div>
                    {isOpen ? <ChevronDown size={15} className="shrink-0 text-text-muted" /> : <ChevronRight size={15} className="shrink-0 text-text-muted" />}
                  </button>
                  {isOpen && (
                    <ul className="m-0 list-none border-t border-border pt-1.5 grid gap-1.5 p-0">
                      {group.jobs.map((job) => (
                        <li
                          key={job.job_id}
                          data-testid={`download-job-${job.job_id}`}
                          className="grid gap-1 text-[12px] text-text min-w-0"
                        >
                          <div className="flex items-center justify-between gap-2 min-w-0">
                            <span className="truncate">{formatCleanTrackTitle(job)}</span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="text-[11px] text-accent">Concluído</span>
                              {job.trackId && onReplaceJob && (
                                <button
                                  type="button"
                                  className="secondary-button min-h-[44px] px-3 text-[12px]"
                                  onClick={() => onReplaceJob(job)}
                                  disabled={hasOpenPlan}
                                  title={`Substituir ${job.query}`}
                                >
                                  Substituir
                                </button>
                              )}
                            </div>
                          </div>
                          {job.musicbrainz_duration_match === false && (
                            <p className="text-[11px] text-warning m-0 leading-snug" role="status">
                              Duração diferente do MusicBrainz: catálogo {formatDuration(job.musicbrainz_duration_ms != null ? job.musicbrainz_duration_ms / 1000 : null)};
                              arquivo {formatDuration(job.musicbrainz_duration_sec)}.
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
