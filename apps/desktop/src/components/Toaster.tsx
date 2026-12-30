import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { CircleCheck, Info, Loader2, TriangleAlert, X } from "lucide-react";
import { deriveDownloadBatch, getJobBatchId, type DownloadJob } from "@udeck/contracts";
import { notify, type ToastItem } from "../lib/notify";
import { cn } from "../lib/cn";
import { useIsMobile } from "../hooks/useIsMobile";
import { setMobileToastVisible } from "../lib/overlayState";

const MOBILE_TOAST_DURATION_MS = 3000;
const MOBILE_UNDO_TOAST_DURATION_MS = 5000;
const SWIPE_DISMISS_X_PX = 48;
const SWIPE_DISMISS_Y_PX = 36;

function ToastCard({ toast, isMobile }: { toast: ToastItem; isMobile: boolean }) {
  const timerRef = useRef<number | null>(null);
  const pausedRef = useRef(false);
  const [retrying, setRetrying] = useState(false);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const swipeRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    dx: number;
    dy: number;
  }>({ active: false, startX: 0, startY: 0, dx: 0, dy: 0 });

  const effectiveDurationMs = isMobile
    ? toast.kind === "error"
      ? Infinity
      : toast.onRetry || toast.retryLabel
        ? MOBILE_UNDO_TOAST_DURATION_MS
        : MOBILE_TOAST_DURATION_MS
    : toast.durationMs;

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const startTimer = () => {
    clearTimer();
    if (pausedRef.current || retrying || !Number.isFinite(effectiveDurationMs)) return;
    timerRef.current = window.setTimeout(() => notify.dismiss(toast.id), effectiveDurationMs);
  };

  useEffect(() => {
    startTimer();
    return clearTimer;
  }, [toast.id, toast.updatedAt, effectiveDurationMs, retrying]);

  const handlePause = () => {
    pausedRef.current = true;
    clearTimer();
  };

  const handleResume = () => {
    pausedRef.current = false;
    startTimer();
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!isMobile) return;
    if ((event.target as HTMLElement | null)?.closest("button")) return;
    swipeRef.current = {
      active: true,
      startX: event.clientX,
      startY: event.clientY,
      dx: 0,
      dy: 0,
    };
    handlePause();
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const swipe = swipeRef.current;
    if (!swipe.active) return;
    const dx = event.clientX - swipe.startX;
    const dy = event.clientY - swipe.startY;
    swipe.dx = dx;
    swipe.dy = dy;
    setDragOffset({ x: dx, y: Math.max(0, dy) });
  };

  const handlePointerUp = () => {
    const swipe = swipeRef.current;
    if (!swipe.active) return;
    swipe.active = false;
    if (Math.abs(swipe.dx) >= SWIPE_DISMISS_X_PX || swipe.dy >= SWIPE_DISMISS_Y_PX) {
      notify.dismiss(toast.id);
      return;
    }
    setDragOffset({ x: 0, y: 0 });
    handleResume();
  };

  const handlePointerCancel = () => {
    if (!swipeRef.current.active) return;
    swipeRef.current.active = false;
    setDragOffset({ x: 0, y: 0 });
    handleResume();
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
      className={cn("toast-card", toast.kind, isMobile && "is-mobile")}
      role={toast.kind === "error" ? "alert" : "status"}
      tabIndex={-1}
      style={
        isMobile && (dragOffset.x !== 0 || dragOffset.y !== 0)
          ? { transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)` }
          : undefined
      }
      onMouseEnter={handlePause}
      onMouseLeave={handleResume}
      onFocus={handlePause}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          handleResume();
        }
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          event.preventDefault();
          notify.dismiss(toast.id);
        }
      }}
    >
      <span className="toast-icon" aria-hidden="true">
        <Icon size={isMobile ? 16 : 18} />
      </span>
      <div className="toast-body">
        <strong className={cn("toast-title", isMobile && "truncate")}>{toast.title}</strong>
        {!isMobile && toast.description && (
          <p className="toast-description" title={toast.description}>
            {toast.description}
          </p>
        )}
        {!isMobile && (toast.kind === "error" || Boolean(toast.retryLabel)) && toast.onRetry && (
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
      {isMobile && (toast.kind === "error" || Boolean(toast.retryLabel)) && toast.onRetry && (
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
      <button
        type="button"
        className="toast-dismiss"
        aria-label="Fechar notificação"
        onClick={() => notify.dismiss(toast.id)}
      >
        <X size={isMobile ? 14 : 16} />
      </button>
    </div>
  );
}

function computeMobileKeyboardBottomPx(): number | null {
  if (typeof window === "undefined") return null;
  const vv = window.visualViewport;
  if (!vv) return null;
  const keyboardInset = Math.max(0, Math.round(window.innerHeight - (vv.height + (vv.offsetTop ?? 0))));
  if (keyboardInset <= 0) return null;

  let bottomPx = keyboardInset + 8;
  if (typeof document !== "undefined") {
    const activeEl = document.activeElement;
    if (activeEl instanceof HTMLElement && activeEl.matches("input, textarea, [contenteditable='true']")) {
      const rect = activeEl.getBoundingClientRect();
      if (rect.height > 0) {
        const toastBottomY = window.innerHeight - bottomPx;
        const toastTopY = toastBottomY - 52;
        if (rect.bottom > toastTopY && rect.top < toastBottomY) {
          bottomPx = Math.max(bottomPx, Math.round(window.innerHeight - rect.top + 8));
        }
      }
    }
  }
  return bottomPx;
}

export function Toaster({ hidden = false }: { hidden?: boolean } = {}) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const isMobile = useIsMobile();
  const [keyboardBottomPx, setKeyboardBottomPx] = useState<number | null>(() =>
    isMobile ? computeMobileKeyboardBottomPx() : null,
  );

  useEffect(() => notify.subscribe(setToasts), []);

  const visibleToasts = isMobile ? toasts.slice(-1) : toasts;

  useEffect(() => {
    if (!isMobile || toasts.length <= 1) return;
    for (const stale of toasts.slice(0, -1)) {
      notify.dismiss(stale.id);
    }
  }, [isMobile, toasts]);

  useEffect(() => {
    const activeMobileToast = !hidden && isMobile && visibleToasts.length > 0;
    if (typeof document !== "undefined") {
      document.documentElement.classList.toggle("has-mobile-toast", activeMobileToast);
    }
    setMobileToastVisible(activeMobileToast);
    return () => {
      if (typeof document !== "undefined") {
        document.documentElement.classList.remove("has-mobile-toast");
      }
      setMobileToastVisible(false);
    };
  }, [hidden, isMobile, visibleToasts.length]);

  useEffect(() => {
    if (!isMobile || typeof window === "undefined") {
      setKeyboardBottomPx(null);
      return;
    }
    const update = () => setKeyboardBottomPx(computeMobileKeyboardBottomPx());
    update();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
    };
  }, [isMobile]);

  useEffect(() => {
    if (hidden || visibleToasts.length === 0) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector('[role="dialog"]')) return;
      const latest = visibleToasts[visibleToasts.length - 1];
      if (latest) notify.dismiss(latest.id);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [hidden, visibleToasts]);

  if (hidden) return null;

  return (
    <div
      className={cn("toast-region", isMobile && "is-mobile")}
      data-mobile={isMobile ? "true" : undefined}
      style={
        isMobile
          ? {
              bottom:
                keyboardBottomPx !== null
                  ? `${keyboardBottomPx}px`
                  : "calc(var(--mobile-nav-h) + env(safe-area-inset-bottom) + 8px)",
            }
          : undefined
      }
      aria-live="polite"
      aria-relevant="additions text"
    >
      {visibleToasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} isMobile={isMobile} />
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

  if (hidden || !activeBatch || dismissedBatchKey === activeBatch.key) {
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
