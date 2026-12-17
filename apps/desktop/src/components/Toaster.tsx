import { useEffect, useRef, useState } from "react";
import { CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { notify, type ToastItem } from "../lib/notify";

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
