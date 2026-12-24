import { useCallback, useEffect, useState } from "react";

const STORAGE_KEY = "udeck.favorites.v1";

function loadFavorites(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((item): item is string => typeof item === "string" && item.length > 0));
    }
  } catch {
    /* ignore storage errors */
  }
  return new Set();
}

let sharedFavorites: Set<string> | null = null;
const listeners = new Set<() => void>();

function getSharedFavorites(): Set<string> {
  if (!sharedFavorites) {
    sharedFavorites = loadFavorites();
  }
  return sharedFavorites;
}

function persistAndNotify(next: Set<string>) {
  sharedFavorites = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(next)));
  } catch {
    /* ignore storage errors */
  }
  for (const listener of listeners) {
    listener();
  }
}

export function transferFavorite(oldTrackId: string, newTrackId: string): void {
  if (!oldTrackId || !newTrackId || oldTrackId === newTrackId) return;
  const current = getSharedFavorites();
  if (!current.has(oldTrackId)) return;
  const next = new Set(current);
  next.delete(oldTrackId);
  next.add(newTrackId);
  persistAndNotify(next);
}

export function useFavorites() {
  const [favorites, setFavorites] = useState<Set<string>>(() => getSharedFavorites());

  useEffect(() => {
    const sync = () => {
      setFavorites(new Set(getSharedFavorites()));
    };
    listeners.add(sync);
    return () => {
      listeners.delete(sync);
    };
  }, []);

  const isFavorite = useCallback((trackId: string) => favorites.has(trackId), [favorites]);

  const toggleFavorite = useCallback((trackId: string) => {
    if (!trackId) return;
    const next = new Set(getSharedFavorites());
    if (next.has(trackId)) {
      next.delete(trackId);
    } else {
      next.add(trackId);
    }
    persistAndNotify(next);
  }, []);

  return { favorites, isFavorite, toggleFavorite };
}
