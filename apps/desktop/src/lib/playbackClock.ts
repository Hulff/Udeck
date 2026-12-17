import { useRef, useSyncExternalStore } from "react";
import type {
  ChangeEvent,
  FocusEvent,
  KeyboardEvent,
  MouseEvent,
  PointerEvent,
  TouchEvent,
} from "react";
import type { PlayerState, PlayerStatus, QueueItem } from "@udeck/contracts";

/**
 * Forward/backward-compatible player state accepted by the desktop playback clock
 * whether `packages/contracts` has `durationSec: number` or `number | null`,
 * and optional `songId` / `state`.
 */
export type PlaybackStateInput = Omit<PlayerState, "durationSec"> & {
  durationSec: number | null;
  songId?: string | null;
  state?: PlayerStatus;
};

/**
 * Forward/backward-compatible queue item with optional `songId`.
 */
export type QueueItemInput = QueueItem & {
  songId?: string | null;
};

export interface PlaybackClockSnapshot {
  songId: string | null;
  trackId: string | null;
  state: PlayerStatus;
  elapsedSec: number;
  durationSec: number | null;
  receivedAt: number; // Date.now() ms
}

export interface PlaybackClockStoreState extends PlaybackClockSnapshot {
  isDragging: boolean;
  dragSec: number | null;
  showRemaining: boolean;
  nowMs: number;
}

export interface UsePlaybackClockResult {
  snapshot: PlaybackClockSnapshot;
  storeState: PlaybackClockStoreState;
  songId: string | null;
  trackId: string | null;
  state: PlayerStatus;
  isPlaying: boolean;
  elapsedSec: number;
  displayedElapsed: number;
  durationSec: number | null;
  effectiveDurationSec: number | null;
  isDragging: boolean;
  dragSec: number | null;
  showRemaining: boolean;
  toggleShowRemaining: () => void;
  beginSeekDrag: (sec: number) => void;
  updateSeekDrag: (sec: number) => void;
  commitSeekDrag: (sec: number, nowMs?: number) => void;
}

const TICK_INTERVAL_MS = 500;

export function getPlayerSongId(state: PlaybackStateInput | null | undefined): string | null {
  if (!state) return null;
  return typeof state.songId === "string" && state.songId.length > 0 ? state.songId : null;
}

export function getQueueItemSongId(item: QueueItemInput | null | undefined): string | null {
  if (!item) return null;
  return typeof item.songId === "string" && item.songId.length > 0 ? item.songId : null;
}

export function resolveEffectiveDuration(
  durationSec: number | null | undefined,
  fallbackDurationSec?: number | null,
): number | null {
  if (durationSec !== null && durationSec !== undefined && Number.isFinite(durationSec) && durationSec > 0) {
    return durationSec;
  }
  if (
    fallbackDurationSec !== null &&
    fallbackDurationSec !== undefined &&
    Number.isFinite(fallbackDurationSec) &&
    fallbackDurationSec > 0
  ) {
    return fallbackDurationSec;
  }
  return null;
}

/**
 * Pure interpolation for the displayed elapsed playback time in seconds.
 * - Returns `dragSec` while dragging.
 * - Interpolates linearly while `state === "play"`, clamped at `effectiveDuration` if positive.
 * - Returns frozen `elapsedSec` while paused, stopped, or offline.
 */
export function computeDisplayedElapsed(
  snapshot: PlaybackClockSnapshot & { isDragging?: boolean; dragSec?: number | null },
  nowMs: number,
  fallbackDurationSec?: number | null,
  drag?: { isDragging: boolean; dragSec: number | null },
): number {
  const isDragging = drag?.isDragging ?? snapshot.isDragging ?? false;
  const dragSec = drag ? drag.dragSec : (snapshot.dragSec ?? null);
  if (isDragging && dragSec !== null && Number.isFinite(dragSec)) {
    return Math.max(0, dragSec);
  }

  const baseElapsed = Number.isFinite(snapshot.elapsedSec) ? Math.max(0, snapshot.elapsedSec) : 0;
  const effectiveDuration = resolveEffectiveDuration(snapshot.durationSec, fallbackDurationSec);

  if (snapshot.state === "play") {
    const deltaSec = Math.max(0, (nowMs - snapshot.receivedAt) / 1000);
    const raw = baseElapsed + deltaSec;
    if (effectiveDuration !== null) {
      return Math.min(raw, effectiveDuration);
    }
    return raw;
  }

  return baseElapsed;
}

function createInitialStoreState(): PlaybackClockStoreState {
  return {
    songId: null,
    trackId: null,
    state: "stop",
    elapsedSec: 0,
    durationSec: null,
    receivedAt: 0,
    isDragging: false,
    dragSec: null,
    showRemaining: false,
    nowMs: 0,
  };
}

let storeState: PlaybackClockStoreState = createInitialStoreState();
export interface PlaybackMeta {
  songId: string | null;
  trackId: string | null;
  state: PlayerStatus;
  isPlaying: boolean;
}
let metaSnapshot: PlaybackMeta = {
  songId: storeState.songId,
  trackId: storeState.trackId,
  state: storeState.state,
  isPlaying: storeState.state === "play",
};
let lastAppliedState: PlaybackStateInput | null = null;
let appliedStates = new WeakSet<PlaybackStateInput>();
let tickerId: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();
const metaListeners = new Set<() => void>();

function syncMetaSnapshot(): boolean {
  if (
    metaSnapshot.songId !== storeState.songId ||
    metaSnapshot.trackId !== storeState.trackId ||
    metaSnapshot.state !== storeState.state
  ) {
    metaSnapshot = {
      songId: storeState.songId,
      trackId: storeState.trackId,
      state: storeState.state,
      isPlaying: storeState.state === "play",
    };
    return true;
  }
  return false;
}

function getMetaSnapshot(): PlaybackMeta {
  return metaSnapshot;
}

function notifyListeners(): void {
  const metaChanged = syncMetaSnapshot();
  for (const listener of listeners) {
    listener();
  }
  if (metaChanged) {
    for (const listener of metaListeners) {
      listener();
    }
  }
}

function stopTicker(): void {
  if (tickerId !== null) {
    clearInterval(tickerId);
    tickerId = null;
  }
}

function syncTicker(): void {
  const shouldRun = listeners.size > 0 && storeState.state === "play";
  if (shouldRun && tickerId === null) {
    tickerId = setInterval(() => {
      if (storeState.state !== "play" || listeners.size === 0) {
        stopTicker();
        return;
      }
      storeState = {
        ...storeState,
        nowMs: Date.now(),
      };
      notifyListeners();
    }, TICK_INTERVAL_MS);
  } else if (!shouldRun && tickerId !== null) {
    stopTicker();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  syncTicker();
  return () => {
    listeners.delete(listener);
    syncTicker();
  };
}

function subscribeMeta(listener: () => void): () => void {
  metaListeners.add(listener);
  return () => {
    metaListeners.delete(listener);
  };
}

function getSnapshot(): PlaybackClockStoreState {
  return storeState;
}

export function applySnapshot(next: PlaybackStateInput, nowMs = Date.now()): void {
  lastAppliedState = next;
  appliedStates.add(next);
  if (storeState.isDragging) {
    return;
  }
  const nextState: PlayerStatus = next.state ?? next.status;
  const nextSongId = getPlayerSongId(next);
  const nextTrackId = next.trackId ?? null;
  const nextElapsedSec = Number.isFinite(next.elapsedSec) ? Math.max(0, next.elapsedSec) : 0;
  const nextDurationSec =
    next.durationSec !== null && next.durationSec !== undefined && Number.isFinite(next.durationSec)
      ? Math.max(0, next.durationSec)
      : null;

  storeState = {
    ...storeState,
    songId: nextSongId,
    trackId: nextTrackId,
    state: nextState,
    elapsedSec: nextElapsedSec,
    durationSec: nextDurationSec,
    receivedAt: nowMs,
    nowMs,
  };
  syncTicker();
  notifyListeners();
}

/**
 * Applies `next` only if it has not already been applied by reference.
 * Prevents standalone views from resetting `receivedAt` when mounting mid-track.
 */
export function syncSnapshot(next: PlaybackStateInput, nowMs = Date.now()): void {
  if (lastAppliedState === next || appliedStates.has(next)) return;
  applySnapshot(next, nowMs);
}

export function beginSeekDrag(sec: number): void {
  const safeSec = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  storeState = {
    ...storeState,
    isDragging: true,
    dragSec: safeSec,
  };
  notifyListeners();
}

export function updateSeekDrag(sec: number): void {
  const safeSec = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  storeState = {
    ...storeState,
    isDragging: true,
    dragSec: safeSec,
  };
  notifyListeners();
}

export function commitSeekDrag(sec: number, nowMs = Date.now()): void {
  const safeSec = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  storeState = {
    ...storeState,
    isDragging: false,
    dragSec: null,
    elapsedSec: safeSec,
    receivedAt: nowMs,
    nowMs,
  };
  syncTicker();
  notifyListeners();
}

export function toggleShowRemaining(): void {
  storeState = {
    ...storeState,
    showRemaining: !storeState.showRemaining,
    nowMs: storeState.state === "play" ? Date.now() : storeState.nowMs,
  };
  notifyListeners();
}

export function resetPlaybackClockStore(): void {
  stopTicker();
  lastAppliedState = null;
  appliedStates = new WeakSet<PlaybackStateInput>();
  storeState = createInitialStoreState();
  notifyListeners();
}

export const playbackClockStore = {
  subscribe,
  getSnapshot,
  applySnapshot,
  syncSnapshot,
  beginSeekDrag,
  updateSeekDrag,
  commitSeekDrag,
  toggleShowRemaining,
  reset: resetPlaybackClockStore,
};

export function usePlaybackMeta(): PlaybackMeta {
  return useSyncExternalStore(subscribeMeta, getMetaSnapshot, getMetaSnapshot);
}

export function usePlaybackClock(fallbackDurationSec?: number | null): UsePlaybackClockResult {
  const snapshotState = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const effectiveDurationSec = resolveEffectiveDuration(snapshotState.durationSec, fallbackDurationSec);
  const displayedElapsed = computeDisplayedElapsed(snapshotState, snapshotState.nowMs, fallbackDurationSec);

  return {
    snapshot: snapshotState,
    storeState: snapshotState,
    songId: snapshotState.songId,
    trackId: snapshotState.trackId,
    state: snapshotState.state,
    isPlaying: snapshotState.state === "play",
    elapsedSec: snapshotState.elapsedSec,
    displayedElapsed,
    durationSec: snapshotState.durationSec,
    effectiveDurationSec,
    isDragging: snapshotState.isDragging,
    dragSec: snapshotState.dragSec,
    showRemaining: snapshotState.showRemaining,
    toggleShowRemaining,
    beginSeekDrag,
    updateSeekDrag,
    commitSeekDrag,
  };
}

/**
 * Shared seek-slider handlers so dragging freezes incoming snapshots until release
 * while keyboard adjustments and direct change events commit immediately.
 */
export function useSeekSlider(
  clock: Pick<UsePlaybackClockResult, "isDragging" | "dragSec" | "beginSeekDrag" | "updateSeekDrag" | "commitSeekDrag">,
  onSeek: (elapsedSec: number) => void,
) {
  const draggingRef = useRef(false);

  const startDrag = (rawValue: string) => {
    if (draggingRef.current) return;
    const val = Number(rawValue);
    if (!Number.isFinite(val)) return;
    draggingRef.current = true;
    clock.beginSeekDrag(val);
  };

  const endDrag = (rawValue: string) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    const parsed = Number(rawValue);
    const liveDragSec = playbackClockStore.getSnapshot().dragSec;
    const val = liveDragSec ?? (Number.isFinite(parsed) ? parsed : 0);
    clock.commitSeekDrag(val);
    onSeek(val);
  };

  const handleChange = (rawValue: string) => {
    const val = Number(rawValue);
    if (!Number.isFinite(val)) return;
    if (draggingRef.current || playbackClockStore.getSnapshot().isDragging) {
      clock.updateSeekDrag(val);
    } else {
      clock.commitSeekDrag(val);
      onSeek(val);
    }
  };

  return {
    onPointerDown: (e: PointerEvent<HTMLInputElement>) => startDrag(e.currentTarget.value),
    onMouseDown: (e: MouseEvent<HTMLInputElement>) => startDrag(e.currentTarget.value),
    onTouchStart: (e: TouchEvent<HTMLInputElement>) => startDrag(e.currentTarget.value),
    onChange: (e: ChangeEvent<HTMLInputElement>) => handleChange(e.target.value),
    onPointerUp: (e: PointerEvent<HTMLInputElement>) => endDrag(e.currentTarget.value),
    onMouseUp: (e: MouseEvent<HTMLInputElement>) => endDrag(e.currentTarget.value),
    onTouchEnd: (e: TouchEvent<HTMLInputElement>) => endDrag(e.currentTarget.value),
    onBlur: (e: FocusEvent<HTMLInputElement>) => endDrag(e.currentTarget.value),
    onKeyUp: (e: KeyboardEvent<HTMLInputElement>) => endDrag(e.currentTarget.value),
  };
}
