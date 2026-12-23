const SAFE_API_COVER_RE = /^\/api\/(?:tracks|jobs|candidates)\/([^/?#]+)\/cover(\?[^#]*)?$/;

export function resolveSafeCoverUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(file:|data:text|javascript:)/i.test(trimmed)) return null;
  if (/[?&](token|access_token|auth|key|secret)=/i.test(trimmed)) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (
        (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]") &&
        trimmed.includes("..")
      ) {
        return null;
      }
      return trimmed;
    } catch {
      return null;
    }
  }
  if (/^data:image\//i.test(trimmed) || /^blob:/i.test(trimmed)) {
    return trimmed;
  }
  if (/^udeck:\/\/cover\//i.test(trimmed) && !trimmed.includes("..")) {
    return trimmed;
  }
  if (/^https?:\/\/udeck\.localhost\/cover\//i.test(trimmed) && !trimmed.includes("..")) {
    return trimmed;
  }
  const apiMatch = trimmed.match(SAFE_API_COVER_RE);
  if (apiMatch && apiMatch[1] !== "." && apiMatch[1] !== "..") {
    return `/local-api${trimmed}`;
  }
  if (trimmed.startsWith("/local-api/") && !trimmed.includes("..")) {
    return trimmed;
  }
  return null;
}

export function toCoverSizeUrl(
  raw?: string | null,
  size: "thumb" | "full" = "thumb",
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(?:udeck:\/\/cover\/|https?:\/\/udeck\.localhost\/cover\/)/i.test(trimmed)) {
    const [base, query = ""] = trimmed.split("?");
    const params = new URLSearchParams(query);
    params.set("size", size);
    return `${base}?${params.toString()}`;
  }
  return trimmed;
}

export function formatClock(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "0:00";
  const safe = Math.max(0, Math.floor(sec));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function formatRemainingClock(elapsedSec: number, durationSec: number): string {
  const safeDuration = Number.isFinite(durationSec) ? Math.max(0, Math.floor(durationSec)) : 0;
  const safeElapsed = Number.isFinite(elapsedSec) ? Math.max(0, Math.floor(elapsedSec)) : 0;
  const remaining = Math.max(0, safeDuration - safeElapsed);
  return `-${formatClock(remaining)}`;
}

export function formatQueueDuration(totalSec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0));
  if (safe < 60) {
    return formatClock(safe);
  }
  const totalMinutes = Math.round(safe / 60);
  if (totalMinutes < 60) {
    return `${totalMinutes} min`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours} h ${mins} min` : `${hours} h`;
}
