import { isTauriRuntime, tauriInvoke } from "./tauriBridge";

const MAX_COVER_DIAG = 20;
const coverDiagSeen = new Set<string>();

let debugEnabled =
  Boolean(import.meta.env.DEV) || import.meta.env.VITE_UDECK_DEBUG === "1";
let cspListenerInstalled = false;

export function isDebugDiagEnabled(): boolean {
  return debugEnabled;
}

export function initDebugDiagnostics(): void {
  if (typeof window === "undefined") return;

  if (!cspListenerInstalled) {
    cspListenerInstalled = true;
    window.addEventListener("securitypolicyviolation", (event) => {
      if (!debugEnabled) return;
      console.warn("[UdeckDebug][CSP]", {
        blockedURI: event.blockedURI,
        violatedDirective: event.violatedDirective,
        effectiveDirective: event.effectiveDirective,
      });
    });
  }

  if (isTauriRuntime()) {
    void tauriInvoke<boolean>("is_debug_build")
      .then((res) => {
        debugEnabled = Boolean(res);
      })
      .catch(() => {});
  }
}

export function logCoverDiag(event: "load" | "error", src: string): void {
  if (!debugEnabled) return;
  const key = `${event}:${src}`;
  if (coverDiagSeen.has(key) || coverDiagSeen.size >= MAX_COVER_DIAG) {
    return;
  }
  coverDiagSeen.add(key);
  console.debug(`[UdeckDebug][Cover:${event}] src=${src} count=${coverDiagSeen.size}`);
}
