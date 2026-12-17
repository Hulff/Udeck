export type ToastKind = "success" | "info" | "warning" | "error";

export interface ToastItem {
  id: string;
  kind: ToastKind;
  title: string;
  description?: string;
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
  durationMs?: number;
  retryLabel?: string;
  onRetry?: () => void | Promise<void>;
}

type Listener = (toasts: ToastItem[]) => void;
type HistoryListener = (items: NotificationEntry[]) => void;

const MAX_VISIBLE = 3;
const MAX_HISTORY = 50;
let counter = 1;
let store: ToastItem[] = [];
let history: NotificationEntry[] = [];
const listeners = new Set<Listener>();
const historyListeners = new Set<HistoryListener>();

function emit() {
  const snapshot = [...store];
  for (const listener of listeners) listener(snapshot);
}

function emitHistory() {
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
};
