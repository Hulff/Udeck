export type ToastKind = "success" | "info" | "warning" | "error";

export interface ToastItem {
  id: string;
  kind: ToastKind;
  title: string;
  description?: string;
  errorLog?: string;
  durationMs: number;
  retryLabel?: string;
  onRetry?: () => void | Promise<void>;
  updatedAt: number;
}

export interface NotificationEntry extends ToastItem {
  read: boolean;
}

export interface NotifyOptions {
  id?: string;
  title: string;
  description?: string;
  errorLog?: string;
  durationMs?: number;
  retryLabel?: string;
  onRetry?: () => void | Promise<void>;
}

type Listener = (toasts: ToastItem[]) => void;
type HistoryListener = (items: NotificationEntry[]) => void;

const MAX_VISIBLE = 3;
const MAX_HISTORY = 50;
const STORAGE_KEY = "udeck.notifications.v1";
let counter = 1;
let store: ToastItem[] = [];
let history: NotificationEntry[] = loadPersistedHistory();
let globalCaptureInstalled = false;
const listeners = new Set<Listener>();
const historyListeners = new Set<HistoryListener>();

function loadPersistedHistory(): NotificationEntry[] {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry) => entry && typeof entry.id === "string" && typeof entry.title === "string")
      .slice(0, MAX_HISTORY)
      .map((entry) => ({
        id: String(entry.id),
        kind: (entry.kind === "success" || entry.kind === "info" || entry.kind === "warning" || entry.kind === "error"
          ? entry.kind
          : "info") as ToastKind,
        title: String(entry.title),
        description: typeof entry.description === "string" ? entry.description : undefined,
        errorLog: typeof entry.errorLog === "string" ? entry.errorLog : undefined,
        durationMs: Number(entry.durationMs) || 4000,
        retryLabel: typeof entry.retryLabel === "string" ? entry.retryLabel : undefined,
        updatedAt: Number(entry.updatedAt) || Date.now(),
        read: Boolean(entry.read),
      }));
  } catch {
    return [];
  }
}

function persistHistory(items: NotificationEntry[]): void {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return;
  try {
    const serializable = items.slice(0, MAX_HISTORY).map(({ onRetry: _fn, ...rest }) => rest);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(serializable));
  } catch {
    // Ignore quota or restricted storage errors.
  }
}

declare const __UDECK_APP_VERSION__: string | undefined;

function resolveAppVersion(): string {
  if (typeof globalThis !== "undefined") {
    const override = (globalThis as { __UDECK_APP_VERSION__?: unknown }).__UDECK_APP_VERSION__;
    if (typeof override === "string" && override.trim()) {
      return override.trim();
    }
  }
  if (typeof __UDECK_APP_VERSION__ === "string" && __UDECK_APP_VERSION__.trim()) {
    return __UDECK_APP_VERSION__.trim();
  }
  return "dev";
}

export function formatErrorLog(
  action: string,
  error: unknown,
  context?: Record<string, unknown>,
): string {
  const lines: string[] = [
    `[${new Date().toISOString()}] ${action}`,
    `appVersion: ${resolveAppVersion()}`,
  ];
  if (context) {
    for (const [key, value] of Object.entries(context)) {
      if (value !== undefined && value !== null && value !== "") {
        lines.push(`${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
      }
    }
  }
  if (typeof navigator !== "undefined" && navigator.userAgent) {
    lines.push(`userAgent: ${navigator.userAgent}`);
  }
  if (error instanceof Error) {
    lines.push(`error: ${error.name}: ${error.message}`);
    if (error.stack) {
      lines.push(`stack:\n${error.stack}`);
    }
  } else if (typeof error === "string") {
    lines.push(`error: ${error}`);
  } else {
    try {
      lines.push(`error: ${JSON.stringify(error, null, 2)}`);
    } catch {
      lines.push(`error: ${String(error)}`);
    }
  }
  return lines.join("\n");
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand on restricted WebViews.
  }
  if (typeof document === "undefined" || !document.body) return false;
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = typeof document.execCommand === "function" ? document.execCommand("copy") : false;
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function installGlobalErrorCapture(): void {
  if (globalCaptureInstalled || typeof window === "undefined") return;
  globalCaptureInstalled = true;

  window.addEventListener("error", (event) => {
    const err = event.error ?? event.message ?? "Erro de execução";
    const msg = event.error instanceof Error ? event.error.message : String(event.message || err);
    notify.error({
      id: `err:window:${msg.slice(0, 60)}`,
      title: "Erro de execução",
      description: msg.split("\n")[0] || "Erro inesperado.",
      errorLog: formatErrorLog("window.error", err, {
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
      }),
    });
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const msg = reason instanceof Error ? reason.message : String(reason ?? "Promise rejeitada");
    notify.error({
      id: `err:promise:${msg.slice(0, 60)}`,
      title: "Falha assíncrona",
      description: msg.split("\n")[0] || "Promise rejeitada sem tratamento.",
      errorLog: formatErrorLog("unhandledrejection", reason),
    });
  });
}

function emit() {
  const snapshot = [...store];
  for (const listener of listeners) listener(snapshot);
}

function emitHistory() {
  persistHistory(history);
  const snapshot = [...history];
  for (const listener of historyListeners) listener(snapshot);
}

function upsert(kind: ToastKind, options: NotifyOptions): string {
  const id = options.id?.trim() || `toast-${counter++}`;
  const defaultDuration = kind === "error" ? 8000 : 4000;
  const item: ToastItem = {
    id,
    kind,
    title: options.title,
    description: options.description,
    errorLog: options.errorLog,
    durationMs: options.durationMs ?? defaultDuration,
    retryLabel: options.retryLabel,
    onRetry: options.onRetry,
    updatedAt: Date.now(),
  };

  const existingIdx = store.findIndex((entry) => entry.id === id);
  if (existingIdx >= 0) {
    store = store.map((entry, idx) => (idx === existingIdx ? item : entry));
  } else {
    store = [...store, item].slice(-MAX_VISIBLE);
  }
  const historyEntry: NotificationEntry = { ...item, read: false };
  const histIdx = history.findIndex((entry) => entry.id === id);
  if (histIdx >= 0) {
    history = [historyEntry, ...history.filter((_, idx) => idx !== histIdx)].slice(0, MAX_HISTORY);
  } else {
    history = [historyEntry, ...history].slice(0, MAX_HISTORY);
  }
  emit();
  emitHistory();
  return id;
}

export const notify = {
  success(options: NotifyOptions): string {
    return upsert("success", options);
  },
  info(options: NotifyOptions): string {
    return upsert("info", options);
  },
  warning(options: NotifyOptions): string {
    return upsert("warning", options);
  },
  error(options: NotifyOptions): string {
    return upsert("error", options);
  },
  dismiss(id: string): void {
    const next = store.filter((item) => item.id !== id);
    if (next.length !== store.length) {
      store = next;
      emit();
    }
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    listener([...store]);
    return () => {
      listeners.delete(listener);
    };
  },
  subscribeHistory(listener: HistoryListener): () => void {
    historyListeners.add(listener);
    listener([...history]);
    return () => {
      historyListeners.delete(listener);
    };
  },
  markAllRead(): void {
    if (history.some((entry) => !entry.read)) {
      history = history.map((entry) => (entry.read ? entry : { ...entry, read: true }));
      emitHistory();
    }
  },
  removeHistory(id: string): void {
    const next = history.filter((entry) => entry.id !== id);
    if (next.length !== history.length) {
      history = next;
      emitHistory();
    }
  },
  clearHistory(): void {
    if (history.length > 0) {
      history = [];
      emitHistory();
    }
  },
  getErrorLogsText(): string {
    return history
      .filter((n) => n.kind === "error" || Boolean(n.errorLog))
      .map((n) => n.errorLog || `[${new Date(n.updatedAt).toISOString()}] ${n.title}\n${n.description ?? ""}`)
      .join("\n\n---\n\n");
  },
};
