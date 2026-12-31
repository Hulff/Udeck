export interface DiscCoverAdjustment {
  x: number;
  y: number;
  zoom: number;
}

export const MIN_DISC_COVER_ZOOM = 1;
export const MAX_DISC_COVER_ZOOM = 3;

export const DEFAULT_DISC_COVER_ADJUSTMENT: DiscCoverAdjustment = {
  x: 0,
  y: 0,
  zoom: 1,
};

const STORAGE_KEY = "udeck.discCoverAdjustments.v1";
export const DISC_COVER_ADJUSTED_EVENT = "udeck:disc-cover-adjusted";

function normalizeZero(value: number): number {
  return Object.is(value, -0) || Math.abs(value) < 1e-6 ? 0 : value;
}

/**
 * Clamps zoom to [1, 3] and pan offsets (x, y) to [-(zoom - 1) / 2, +(zoom - 1) / 2]
 * so the scaled cover image always covers 100% of the circular disc without empty edges.
 */
export function clampDiscCoverAdjustment(
  adj: Partial<DiscCoverAdjustment> | null | undefined,
): DiscCoverAdjustment {
  const rawZoom = typeof adj?.zoom === "number" && Number.isFinite(adj.zoom) ? adj.zoom : 1;
  const zoom = Math.min(MAX_DISC_COVER_ZOOM, Math.max(MIN_DISC_COVER_ZOOM, rawZoom));
  const maxOffset = (zoom - 1) / 2;

  const rawX = typeof adj?.x === "number" && Number.isFinite(adj.x) ? adj.x : 0;
  const rawY = typeof adj?.y === "number" && Number.isFinite(adj.y) ? adj.y : 0;

  const x = normalizeZero(Math.min(maxOffset, Math.max(-maxOffset, rawX)));
  const y = normalizeZero(Math.min(maxOffset, Math.max(-maxOffset, rawY)));

  return { x, y, zoom };
}

function readAllAdjustments(): Record<string, DiscCoverAdjustment> {
  if (typeof window === "undefined" || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, DiscCoverAdjustment>;
  } catch {
    return {};
  }
}

function writeAllAdjustments(map: Record<string, DiscCoverAdjustment>): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    if (Object.keys(map).length === 0) {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function dispatchAdjustedEvent(trackId: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(DISC_COVER_ADJUSTED_EVENT, { detail: { trackId } }));
}

export function getDiscCoverAdjustment(trackId?: string | null): DiscCoverAdjustment {
  if (!trackId) return DEFAULT_DISC_COVER_ADJUSTMENT;
  const all = readAllAdjustments();
  const entry = all[trackId];
  if (!entry) return DEFAULT_DISC_COVER_ADJUSTMENT;
  return clampDiscCoverAdjustment(entry);
}

export function setDiscCoverAdjustment(
  trackId: string,
  adj: Partial<DiscCoverAdjustment>,
): DiscCoverAdjustment {
  const clamped = clampDiscCoverAdjustment(adj);
  const all = readAllAdjustments();
  if (clamped.zoom === 1 && clamped.x === 0 && clamped.y === 0) {
    delete all[trackId];
  } else {
    all[trackId] = clamped;
  }
  writeAllAdjustments(all);
  dispatchAdjustedEvent(trackId);
  return clamped;
}

export function resetDiscCoverAdjustment(trackId: string): void {
  if (!trackId) return;
  const all = readAllAdjustments();
  if (trackId in all) {
    delete all[trackId];
    writeAllAdjustments(all);
  }
  dispatchAdjustedEvent(trackId);
}

export function resetDiscCoverAdjustments(trackIds: string[]): void {
  if (!trackIds.length) return;
  const all = readAllAdjustments();
  let changed = false;
  for (const id of trackIds) {
    if (id in all) {
      delete all[id];
      changed = true;
    }
  }
  if (changed) {
    writeAllAdjustments(all);
  }
  for (const id of trackIds) {
    dispatchAdjustedEvent(id);
  }
}

export function getDiscCoverTransform(
  adj: DiscCoverAdjustment | null | undefined,
): string | undefined {
  if (!adj) return undefined;
  const clamped = clampDiscCoverAdjustment(adj);
  if (clamped.zoom === 1 && clamped.x === 0 && clamped.y === 0) {
    return undefined;
  }
  return `translate(${(clamped.x * 100).toFixed(3)}%, ${(clamped.y * 100).toFixed(3)}%) scale(${clamped.zoom.toFixed(3)})`;
}
