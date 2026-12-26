import { useEffect, useMemo, useRef, useState } from "react";
import { CircleCheck, Info, Loader2, TriangleAlert, X } from "lucide-react";
import { deriveDownloadBatch, getJobBatchId, type DownloadJob } from "@udeck/contracts";
import { notify, type ToastItem } from "../lib/notify";
import { useHasOpenOverlay } from "../lib/overlayState";
import { cn } from "../lib/cn";

function ToastCard({ toast }: { toast: ToastItem }) {
  const timerRef = useRef<number | null>(null);
  const pausedRef = useRef(false);
  const [retrying, setRetrying] = useState(false);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const startTimer = () => {
    clearTimer();
    if (pausedRef.current || retrying) return;
    timerRef.current = window.setTimeout(() => notify.dismiss(toast.id), toast.durationMs);
  };

  useEffect(() => {
    startTimer();
    return clearTimer;
  }, [toast.id, toast.updatedAt, toast.durationMs, retrying]);

  const handlePause = () => {
    pausedRef.current = true;
    clearTimer();
  };

  const handleResume = () => {
    pausedRef.current = false;
    startTimer();
  };

  const handleRetry = async () => {
    if (!toast.onRetry || retrying) return;
    setRetrying(true);
    clearTimer();
    try {
      await toast.onRetry();
      notify.dismiss(toast.id);
    } finally {
      setRetrying(false);
    }
  };

  const Icon =
    toast.kind === "error" || toast.kind === "warning"
      ? TriangleAlert
      : toast.kind === "info"
        ? Info
        : CircleCheck;

  return (
    <div
      className={`toast-card ${toast.kind}`}
      role={toast.kind === "error" ? "alert" : "status"}
      tabIndex={-1}
      onMouseEnter={handlePause}
      onMouseLeave={handleResume}
      onFocus={handlePause}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          handleResume();
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          event.preventDefault();
          notify.dismiss(toast.id);
        }
      }}
    >
      <span className="toast-icon" aria-hidden="true">
        <Icon size={18} />
      </span>
      <div className="toast-body">
        <strong className="toast-title">{toast.title}</strong>
        {toast.description && (
          <p className="toast-description" title={toast.description}>
            {toast.description}
          </p>
        )}
        {(toast.kind === "error" || Boolean(toast.retryLabel)) && toast.onRetry && (
          <button
            type="button"
            className="toast-retry"
            disabled={retrying}
            aria-busy={retrying}
            onClick={() => void handleRetry()}
          >
            {retrying ? "Tentando…" : (toast.retryLabel ?? "Tentar de novo")}
          </button>
        )}
      </div>
      <button
        type="button"
        className="toast-dismiss"
        aria-label="Fechar notificação"
        onClick={() => notify.dismiss(toast.id)}
      >
        <X size={16} />
      </button>
    </div>
  );
}

export function Toaster({ hidden = false }: { hidden?: boolean } = {}) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => notify.subscribe(setToasts), []);

  useEffect(() => {
    if (hidden || toasts.length === 0) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector('[role="dialog"]')) return;
      const latest = toasts[toasts.length - 1];
      if (latest) notify.dismiss(latest.id);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [hidden, toasts]);

  if (hidden) return null;

  return (
    <div className="toast-region" aria-live="polite" aria-relevant="additions text">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} />
      ))}
    </div>
  );
}

const IN_PROGRESS_STATUSES = new Set([
  "resolving",
  "downloading",
  "converting",
  "tagging",
  "indexing",
  "retrying",
  "started",
  "running",
]);

export interface BatchProgressToastProps {
  jobs: DownloadJob[];
  isMobile?: boolean;
  hidden?: boolean;
  onOpenDownloads?: () => void;
}

export function BatchProgressToast({
  jobs,
  isMobile = false,
  hidden = false,
  onOpenDownloads,
}: BatchProgressToastProps) {
  const hasOpenOverlay = useHasOpenOverlay();
  const [dismissedBatchKey, setDismissedBatchKey] = useState<string | null>(null);

  const activeBatch = useMemo(() => {
    const batchIds: string[] = [];
    const seen = new Set<string>();
    for (const job of jobs) {
      const bid = getJobBatchId(job);
      if (bid && !seen.has(bid)) {
        seen.add(bid);
        batchIds.push(bid);
      }
    }
    for (const bid of batchIds) {
      const derived = deriveDownloadBatch(bid, jobs);
      if (derived.active > 0) {
        const inProgress = derived.jobs.filter((j) => IN_PROGRESS_STATUSES.has(j.status)).length;
        const pending = derived.jobs.filter((j) => j.status === "queued").length;
        return {
          ...derived,
          inProgress,
          pending,
          key: `${bid}:${derived.total}`,
        };
      }
    }
    return null;
  }, [jobs]);

  if (hidden || hasOpenOverlay || !activeBatch || dismissedBatchKey === activeBatch.key) {
    return null;
  }

  const pct = Math.max(0, Math.min(100, activeBatch.progressPct));

  return (
    <section
      aria-label="Progresso do lote de downloads"
      data-testid="batch-progress-toast"
      className={cn(
        "fixed z-[31] flex flex-col gap-1.5 rounded-[12px] border border-border-strong bg-surface/95 p-2.5 text-text shadow-lg backdrop-blur-sm",
        isMobile ? "left-3 right-3" : "bottom-4 right-4 w-[360px] max-w-[calc(100vw-32px)]",
      )}
      style={
        isMobile
          ? { bottom: "calc(var(--mobile-nav-h) + env(safe-area-inset-bottom) + 8px)" }
          : undefined
      }
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onOpenDownloads?.()}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <Loader2 size={16} className="shrink-0 animate-spin text-accent" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[12.5px] font-semibold text-text">
                {activeBatch.title}
              </span>
              <span className="shrink-0 text-[11.5px] font-semibold tabular-nums text-accent">
                {pct}%
              </span>
            </div>
            <div className="truncate text-[11px] text-text-muted tabular-nums">
              {activeBatch.completed} {activeBatch.completed === 1 ? "concluída" : "concluídas"}
              {` · ${activeBatch.inProgress} em andamento`}
              {` · ${activeBatch.pending} ${activeBatch.pending === 1 ? "pendente" : "pendentes"}`}
              {activeBatch.failed > 0
                ? ` · ${activeBatch.failed} ${activeBatch.failed === 1 ? "erro" : "erros"}`
                : ""}
            </div>
          </div>
        </button>
        <button
          type="button"
          aria-label="Ocultar progresso do lote"
          onClick={() => setDismissedBatchKey(activeBatch.key)}
          className="inline-grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[8px] text-text-muted hover:bg-surface-raised hover:text-text"
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-raised">
        <div
          className="h-full bg-accent transition-all duration-200"
          style={{ width: `${pct}%` }}
        />
      </div>
    </section>
  );
}
