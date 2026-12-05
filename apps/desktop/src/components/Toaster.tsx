import { useEffect, useRef } from "react";
import { CircleCheck, TriangleAlert, X } from "lucide-react";

export type ToastKind = "success" | "error";

export interface ToastItem {
  id: string;
  kind: ToastKind;
  title: string;
  description?: string;
  groupKey?: string;
  count?: number;
  retryLabel?: string;
  onRetry?: () => void;
}

interface ToasterProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

const AUTO_DISMISS_MS = 4000;

function ToastCard({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: string) => void }) {
  const timerRef = useRef<number | null>(null);
  const pausedRef = useRef(false);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const startTimer = () => {
    clearTimer();
    if (pausedRef.current) return;
    timerRef.current = window.setTimeout(() => onDismiss(toast.id), AUTO_DISMISS_MS);
  };

  useEffect(() => {
    startTimer();
    return clearTimer;
  }, [toast.id, toast.count, toast.title, toast.description]);

  const handlePause = () => {
    pausedRef.current = true;
    clearTimer();
  };

  const handleResume = () => {
    pausedRef.current = false;
    startTimer();
  };

  return (
    <div
      className={`toast-card ${toast.kind}`}
      role={toast.kind === "error" ? "alert" : "status"}
      onMouseEnter={handlePause}
      onMouseLeave={handleResume}
      onFocus={handlePause}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          handleResume();
        }
      }}
    >
      <span className="toast-icon" aria-hidden="true">
        {toast.kind === "error" ? <TriangleAlert size={17} /> : <CircleCheck size={17} />}
      </span>
      <div className="toast-body">
        <strong className="toast-title">{toast.title}</strong>
        {toast.description && (
          <p className="toast-description" title={toast.description}>
            {toast.description}
          </p>
        )}
      </div>
      {toast.kind === "error" && toast.onRetry && (
        <button
          type="button"
          className="secondary-button toast-retry"
          onClick={() => {
            onDismiss(toast.id);
            toast.onRetry?.();
          }}
        >
          {toast.retryLabel ?? "Tentar de novo"}
        </button>
      )}
      <button
        type="button"
        className="toast-dismiss"
        aria-label="Fechar notificação"
        onClick={() => onDismiss(toast.id)}
      >
        <X size={16} />
      </button>
    </div>
  );
}

export function Toaster({ toasts, onDismiss }: ToasterProps) {
  useEffect(() => {
    if (toasts.length === 0) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector('[role="dialog"]')) return;
      const latest = toasts[toasts.length - 1];
      if (latest) onDismiss(latest.id);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [toasts, onDismiss]);

  return (
    <div className="toast-region" aria-live="polite" aria-relevant="additions text">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
