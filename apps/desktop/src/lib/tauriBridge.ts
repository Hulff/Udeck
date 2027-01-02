import {
  DEFAULT_DESKTOP_CAPABILITIES,
  RuntimeCapabilitiesSchema,
  type RuntimeCapabilities,
} from "@udeck/contracts";
import { parseMusicFolderRequiredError } from "./musicFolderError";

export interface TauriApiConnection {
  baseUrl: string;
  token: string;
}

interface TauriInternalsLike {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  transformCallback?: (callback: (payload: unknown) => void, once?: boolean) => number;
}

export interface TauriWindowLike {
  __TAURI_INTERNALS__?: TauriInternalsLike;
}

function getTauriInvoke(win: TauriWindowLike | undefined): TauriInternalsLike["invoke"] | null {
  if (!win || typeof win !== "object") return null;
  const invoke = win.__TAURI_INTERNALS__?.invoke;
  return typeof invoke === "function" ? invoke : null;
}

export function isTauriRuntime(
  win: TauriWindowLike | undefined = typeof window !== "undefined"
    ? (window as unknown as TauriWindowLike)
    : undefined,
): boolean {
  return getTauriInvoke(win) !== null;
}

export function extractTauriErrorMessage(err: unknown, cmd: string): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === "string" && err.trim()) return err.trim();
  if (err && typeof err === "object") {
    const rec = err as Record<string, unknown>;
    if (typeof rec.message === "string" && rec.message.trim()) return rec.message.trim();
    if (typeof rec.error === "string" && rec.error.trim()) return rec.error.trim();
  }
  return `Falha ao executar comando ${cmd}`;
}

export async function tauriInvoke<T>(
  cmd: string,
  args?: Record<string, unknown>,
  win: TauriWindowLike | undefined = typeof window !== "undefined"
    ? (window as unknown as TauriWindowLike)
    : undefined,
): Promise<T> {
  const invoke = getTauriInvoke(win);
  if (!invoke) {
    throw new Error(`Tauri runtime unavailable for command: ${cmd}`);
  }
  try {
    return (await invoke(cmd, args)) as T;
  } catch (err) {
    const folderErr = parseMusicFolderRequiredError(err);
    if (folderErr) throw folderErr;
    if (err instanceof Error) throw err;
    throw new Error(extractTauriErrorMessage(err, cmd));
  }
}

export function tauriListen<T>(
  event: string,
  handler: (payload: T) => void,
  win: TauriWindowLike | undefined = typeof window !== "undefined"
    ? (window as unknown as TauriWindowLike)
    : undefined,
): () => void {
  const internals = win?.__TAURI_INTERNALS__;
  if (!internals?.invoke || !internals.transformCallback) {
    return () => {};
  }
  let unlistenId: number | null = null;
  let disposed = false;
  const callbackId = internals.transformCallback((raw: unknown) => {
    const payload =
      raw && typeof raw === "object" && "payload" in raw
        ? (raw as { payload: T }).payload
        : (raw as T);
    handler(payload);
  }, false);

  void internals
    .invoke("plugin:event|listen", {
      event,
      target: { kind: "Any" },
      handler: callbackId,
    })
    .then((id) => {
      if (typeof id === "number") {
        unlistenId = id;
        if (disposed) {
          void internals.invoke?.("plugin:event|unlisten", { event, eventId: id });
        }
      }
    })
    .catch(() => {});

  return () => {
    disposed = true;
    if (unlistenId !== null) {
      void internals.invoke?.("plugin:event|unlisten", { event, eventId: unlistenId });
    }
  };
}

export async function getRuntimeCapabilities(
  win: TauriWindowLike | undefined = typeof window !== "undefined"
    ? (window as unknown as TauriWindowLike)
    : undefined,
): Promise<RuntimeCapabilities> {
  if (!isTauriRuntime(win)) {
    return DEFAULT_DESKTOP_CAPABILITIES;
  }
  try {
    const raw = await tauriInvoke<unknown>("get_runtime_capabilities", undefined, win);
    return RuntimeCapabilitiesSchema.parse(raw);
  } catch {
    return DEFAULT_DESKTOP_CAPABILITIES;
  }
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
  win: TauriWindowLike | undefined = typeof window !== "undefined"
    ? (window as unknown as TauriWindowLike)
    : undefined,
): Promise<TauriApiConnection | null> {
  const invoke = getTauriInvoke(win);
  if (!invoke) return null;
  try {
    const raw = await invoke("get_api_connection");
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const rawBaseUrl =
      typeof record.baseUrl === "string"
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
