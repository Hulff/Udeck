import { useSyncExternalStore } from "react";

let openCount = 0;
let mobileToastVisible = false;
const listeners = new Set<() => void>();
const mobileToastListeners = new Set<() => void>();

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

export function hasOpenOverlay(): boolean {
  return openCount > 0;
}

export function useHasOpenOverlay(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function setMobileToastVisible(visible: boolean): void {
  if (mobileToastVisible === visible) return;
  mobileToastVisible = visible;
  for (const listener of mobileToastListeners) listener();
}

function subscribeMobileToast(listener: () => void): () => void {
  mobileToastListeners.add(listener);
  return () => mobileToastListeners.delete(listener);
}

function getMobileToastSnapshot(): boolean {
  return mobileToastVisible;
}

export function useHasMobileToast(): boolean {
  return useSyncExternalStore(subscribeMobileToast, getMobileToastSnapshot, getMobileToastSnapshot);
}
