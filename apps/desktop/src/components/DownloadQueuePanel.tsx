import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { DownloadJob, SearchResult } from "@udeck/contracts";

interface DownloadQueuePanelProps {
  jobs: DownloadJob[];
  engineMode: "api" | "demo";
  connection: "connecting" | "connected" | "disconnected";
  streamState: "inactive" | "connecting" | "connected" | "disconnected";
  busy: boolean;
  hasOpenPlan: boolean;
  jobActionId: string | null;
  onClearLogs: () => void;
  onReconnectStream: () => void;
  onCancelJob: (job: DownloadJob) => void;
  onRetryJob: (job: DownloadJob) => void;
  onDeleteJob: (job: DownloadJob) => void;
  onCancelBatch: (batchId: string) => void;
  onRetryBatch: (batchId: string) => void;
  onPickReviewCandidate: (job: DownloadJob, candidate: SearchResult) => void;
  onCopyText: (label: string, text: string, id: string, setter: (v: string | null) => void) => void;
}

function downloadStatusLabel(status: DownloadJob["status"]) {
  const labels: Record<DownloadJob["status"], string> = {
    queued: "Na fila",
    resolving: "Resolvendo",
    downloading: "Baixando",
    converting: "Convertendo",
    tagging: "Aplicando tags",
    indexing: "Indexando",
    done: "Concluído",
    error: "Falhou",
    failed: "Falhou",
    needs_review: "Revisar faixa",
    canceled: "Cancelado",
  };
  return labels[status] ?? status;
}

function streamStatusLabel(status: "inactive" | "connecting" | "connected" | "disconnected") {
  const labels = {
    inactive: "Eventos inativos",
    connecting: "Conectando eventos…",
    connected: "Eventos ao vivo",
    disconnected: "Eventos desconectados",
  };
  return labels[status];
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

export function DownloadQueuePanel({
  jobs,
  engineMode,
  connection,
  streamState,
  busy,
  hasOpenPlan,
  jobActionId,
  onClearLogs,
  onReconnectStream,
  onCancelJob,
  onRetryJob,
  onDeleteJob,
  onCancelBatch,
  onRetryBatch,
  onPickReviewCandidate,
  onCopyText,
}: DownloadQueuePanelProps) {
  const [expandedErrors, setExpandedErrors] = useState<Record<string, boolean>>({});
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const [expandedBatches, setExpandedBatches] = useState<Record<string, boolean>>({});
  const [copiedErrorId, setCopiedErrorId] = useState<string | null>(null);
  const [copiedLogId, setCopiedLogId] = useState<string | null>(null);

  if (!(jobs.length > 0 || (engineMode === "api" && connection === "connected"))) {
    return null;
  }

  const batches = new Map<string, DownloadJob[]>();
  const orderedEntries: Array<{ type: "single"; job: DownloadJob } | { type: "batch"; batchId: string; jobs: DownloadJob[] }> = [];
  for (const job of jobs) {
    if (job.album_batch_id) {
      const existing = batches.get(job.album_batch_id);
      if (existing) {
        existing.push(job);
      } else {
        const list = [job];
        batches.set(job.album_batch_id, list);
        orderedEntries.push({ type: "batch", batchId: job.album_batch_id, jobs: list });
      }
    } else {
      orderedEntries.push({ type: "single", job });
    }
  }

  const renderSingleCard = (job: DownloadJob) => {
    const isErrorExpanded = Boolean(expandedErrors[job.job_id]);
    const isFailed = job.status === "error" || job.status === "failed" || job.status === "needs_review";
    const logLines = job.log_tail ?? [];
    const isLogExpanded = expandedLogs[job.job_id] ?? (isFailed && logLines.length > 0);
    const stageKey = (job.stage ?? job.status) as DownloadJob["status"];
    const isIndeterminate = job.progress === null;
    const pct = Math.round(job.progress ?? job.progress_pct);
    const speedText = formatSpeed(job.speed);
    const etaText = formatEta(job.eta);
    const candidates = job.needs_review_candidates ?? [];

    return (
      <article className="download-job" key={job.job_id}>
        <div className="download-job-main">
          <div className="download-job-title">
            <strong>{job.query}</strong>
            <div className="download-job-badges">
              <span className={`job-status ${job.status}`}>{downloadStatusLabel(stageKey)}</span>
              <span className="job-format-progress">
                {job.format.toUpperCase()} · {isIndeterminate ? "…" : `${pct}%`}
                {speedText ? ` · ${speedText}` : ""}
                {etaText ? ` · ${etaText}` : ""}
              </span>
            </div>
          </div>
          <div
            className={`job-progress ${isIndeterminate ? "indeterminate" : ""}`}
            role="progressbar"
            aria-label={`Progresso de ${job.query}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={isIndeterminate ? undefined : pct}
          >
            <span style={isIndeterminate ? undefined : { width: `${pct}%` }} />
          </div>
          {job.error_message && (
            <div className="job-error-wrap">
              <p className={`job-error ${isErrorExpanded ? "expanded" : "clamped"}`}>{job.error_message}</p>
              <div className="job-error-actions">
                <button
                  type="button"
                  className="text-link-button"
                  onClick={() => setExpandedErrors((current) => ({ ...current, [job.job_id]: !isErrorExpanded }))}
                  aria-expanded={isErrorExpanded}
                >
                  {isErrorExpanded ? "Recolher" : "Expandir"}
                </button>
                <button
                  type="button"
                  className="text-link-button"
                  onClick={() => onCopyText("erro", job.error_message ?? "", job.job_id, setCopiedErrorId)}
                >
                  {copiedErrorId === job.job_id ? "Copiado" : "Copiar"}
                </button>
              </div>
            </div>
          )}
          {job.status === "needs_review" && candidates.length > 0 && (
            <div className="mt-2 grid gap-1.5">
              {candidates.slice(0, 3).map((cand) => (
                <div
                  key={cand.id}
                  className="flex items-center justify-between gap-2 rounded-[8px] border border-border bg-bg px-2.5 py-1.5 text-[12px]"
                >
                  <span className="min-w-0 truncate text-text-muted" title={cand.title}>
                    {cand.title} · {cand.channel}
                  </span>
                  <button
                    type="button"
                    className="secondary-button shrink-0 text-[12px]"
                    onClick={() => onPickReviewCandidate(job, cand)}
                  >
                    Baixar esta
                  </button>
                </div>
              ))}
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
        <div className="download-job-actions">
          {["queued", "resolving", "downloading", "converting", "tagging", "indexing"].includes(job.status) && (
            <button
              className="secondary-button"
              onClick={() => onCancelJob(job)}
              disabled={jobActionId === job.job_id || hasOpenPlan}
              aria-label={`Cancelar download de ${job.query}`}
            >
              {jobActionId === job.job_id ? "Aguarde…" : "Cancelar"}
            </button>
          )}
          {(job.status === "error" || job.status === "failed") && (
            <button
              className="secondary-button"
              onClick={() => onRetryJob(job)}
              disabled={hasOpenPlan}
              aria-label={`Repetir download de ${job.query}`}
            >
              Repetir
            </button>
          )}
          {["done", "error", "failed", "needs_review", "canceled"].includes(job.status) && (
            <button
              className="secondary-button"
              onClick={() => onDeleteJob(job)}
              disabled={jobActionId === job.job_id || hasOpenPlan}
              aria-label={`Apagar log de ${job.query}`}
            >
              Apagar
            </button>
          )}
        </div>
      </article>
    );
  };

  return (
    <section className="download-queue" aria-label="Fila de downloads">
      <header>
        <h2>Downloads</h2>
        <span>
          {jobs.length} {jobs.length === 1 ? "item" : "itens"}
        </span>
        <span className={`stream-status ${streamState}`}>{streamStatusLabel(streamState)}</span>
        {jobs.some((job) => ["done", "error", "failed", "needs_review", "canceled"].includes(job.status)) && (
          <button className="secondary-button queue-clear" onClick={onClearLogs} disabled={busy || hasOpenPlan}>
            Limpar logs
          </button>
        )}
        {engineMode === "api" && connection === "connected" && streamState === "disconnected" && (
          <button className="secondary-button stream-reconnect" onClick={onReconnectStream}>
            Reconectar eventos
          </button>
        )}
      </header>
      {jobs.length === 0 ? (
        <p className="queue-empty">Nenhum download nesta sessão.</p>
      ) : (
        <div className="download-list">
          {orderedEntries.map((entry) => {
            if (entry.type === "single") return renderSingleCard(entry.job);
            const { batchId, jobs: batchJobs } = entry;
            const title = batchJobs[0]?.album_title || "Lote de álbum";
            const doneCount = batchJobs.filter((j) => j.status === "done").length;
            const activeCount = batchJobs.filter((j) =>
              ["queued", "resolving", "downloading", "converting", "tagging", "indexing"].includes(j.status),
            ).length;
            const failedCount = batchJobs.filter((j) => ["error", "failed", "needs_review"].includes(j.status)).length;
            const avgPct = Math.round(batchJobs.reduce((s, j) => s + (j.progress ?? j.progress_pct), 0) / batchJobs.length);
            const isOpen = expandedBatches[batchId] ?? failedCount > 0;

            return (
              <article className="download-job flex-col items-stretch" key={`batch-${batchId}`}>
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="download-job-title">
                      <strong>
                        {title} · {doneCount} de {batchJobs.length}
                      </strong>
                      <span className="job-format-progress">{avgPct}%</span>
                    </div>
                    <div className="job-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={avgPct}>
                      <span style={{ width: `${avgPct}%` }} />
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {activeCount > 0 && (
                      <button type="button" className="secondary-button" onClick={() => onCancelBatch(batchId)}>
                        Cancelar lote
                      </button>
                    )}
                    {failedCount > 0 && (
                      <button type="button" className="secondary-button" onClick={() => onRetryBatch(batchId)}>
                        Repetir falhas
                      </button>
                    )}
                    <button
                      type="button"
                      className="secondary-button min-w-[44px] px-2.5"
                      aria-expanded={isOpen}
                      aria-label={`Alternar faixas de ${title}`}
                      onClick={() => setExpandedBatches((c) => ({ ...c, [batchId]: !isOpen }))}
                    >
                      {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    </button>
                  </div>
                </div>
                {isOpen && <div className="grid gap-2 mt-2 pl-2 border-l border-border">{batchJobs.map(renderSingleCard)}</div>}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
