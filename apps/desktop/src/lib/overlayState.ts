import { useSyncExternalStore } from "react";

let openCount = 0;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function acquireOverlay(): void {
  openCount += 1;
  notify();
}

export function releaseOverlay(): void {
  if (openCount > 0) {
    openCount -= 1;
    notify();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): boolean {
  return openCount > 0;
}

export function useHasOpenOverlay(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
