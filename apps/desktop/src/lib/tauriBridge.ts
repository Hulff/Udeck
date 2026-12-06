export interface TauriApiConnection {
  baseUrl: string;
  token: string;
}

interface TauriInternalsLike {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

export interface TauriWindowLike {
  __TAURI_INTERNALS__?: TauriInternalsLike;
}

function getTauriInvoke(win: TauriWindowLike | undefined): TauriInternalsLike["invoke"] | null {
  if (!win || typeof win !== "object") return null;
  const invoke = win.__TAURI_INTERNALS__?.invoke;
  return typeof invoke === "function" ? invoke : null;
}

export function isTauriRuntime(win: TauriWindowLike | undefined = typeof window !== "undefined" ? (window as unknown as TauriWindowLike) : undefined): boolean {
  return getTauriInvoke(win) !== null;
}

function isValidLoopbackBaseUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim().replace(/\/$/, "");
  if (!trimmed.startsWith("http://127.0.0.1:")) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || !parsed.port) {
      return null;
    }
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return null;
    }
    return `http://127.0.0.1:${portNum}`;
  } catch {
    return null;
  }
}

export async function getTauriApiConnection(
  win: TauriWindowLike | undefined = typeof window !== "undefined" ? (window as unknown as TauriWindowLike) : undefined,
): Promise<TauriApiConnection | null> {
  const invoke = getTauriInvoke(win);
  if (!invoke) return null;
  try {
    const raw = await invoke("get_api_connection");
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const rawBaseUrl = typeof record.baseUrl === "string"
      ? record.baseUrl
      : typeof record.base_url === "string"
        ? record.base_url
        : "";
    const token = typeof record.token === "string" ? record.token.trim() : "";
    const baseUrl = isValidLoopbackBaseUrl(rawBaseUrl);
    if (!baseUrl || !token) return null;
    return { baseUrl, token };
  } catch {
    return null;
  }
}
