import { useCallback, useEffect, useRef, useState } from "react";
import type { LibraryFacets, LibraryFilters, LibraryQueryResult, Track } from "@udeck/contracts";

export const LIBRARY_PAGE_SIZE = 100;
const LOAD_ALL_PAGE_SIZE = 500;
const MAX_AUTO_PAGES = 50;

const EMPTY_FACETS: LibraryFacets = {
  artists: [],
  albums: [],
  genres: [],
  labels: [],
  formats: [
    { value: "m4a", count: 0 },
    { value: "opus", count: 0 },
    { value: "mp3", count: 0 },
  ],
  statuses: [
    { value: "all", count: 0 },
    { value: "present", count: 0 },
    { value: "duplicates", count: 0 },
    { value: "missing", count: 0 },
    { value: "incomplete_tags", count: 0 },
  ],
};

export interface UsePaginatedLibraryOptions {
  filters: LibraryFilters;
  refreshSignal: number;
  queryLibrary: (
    filters?: Partial<LibraryFilters>,
    options?: { cursor?: string | null; limit?: number; signal?: AbortSignal },
  ) => Promise<LibraryQueryResult>;
  pageSize?: number;
  loadAll?: boolean;
}

export interface UsePaginatedLibraryResult {
  result: LibraryQueryResult;
  loading: boolean;
  loadingMore: boolean;
  errorMsg: string | null;
  hasMore: boolean;
  loadMore: () => Promise<void>;
  reload: () => Promise<void>;
  patchTracks: (updatedTracks: Track[]) => void;
}

function mergeUniqueTracks(existing: Track[], incoming: Track[]): Track[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((t) => t.id));
  const merged = [...existing];
  for (const track of incoming) {
    if (!seen.has(track.id)) {
      seen.add(track.id);
      merged.push(track);
    }
  }
  return merged;
}

/**
 * Cursor-paginated library loader that resets on filter/refresh changes,
 * aborts stale requests, deduplicates appended chunks, and preserves facets
 * across subsequent pages.
 */
export function usePaginatedLibrary({
  filters,
  refreshSignal,
  queryLibrary,
  pageSize = LIBRARY_PAGE_SIZE,
  loadAll = false,
}: UsePaginatedLibraryOptions): UsePaginatedLibraryResult {
  const [result, setResult] = useState<LibraryQueryResult>({
    items: [],
    filtered_count: 0,
    total_count: 0,
    total_duration_sec: 0,
    next_cursor: null,
    facets: EMPTY_FACETS,
  });
  const [loading, setLoading] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const requestIdRef = useRef<number>(0);
  const abortRef = useRef<AbortController | null>(null);
  const loadingMoreRef = useRef<boolean>(false);
  const loadingRef = useRef<boolean>(false);
  const nextCursorRef = useRef<string | null>(null);
  const filtersRef = useRef(filters);
  const queryLibraryRef = useRef(queryLibrary);
  const pageSizeRef = useRef(pageSize);
  const loadAllRef = useRef(loadAll);

  filtersRef.current = filters;
  queryLibraryRef.current = queryLibrary;
  pageSizeRef.current = pageSize;
  loadAllRef.current = loadAll;
  nextCursorRef.current = result.next_cursor;
  loadingRef.current = loading;

  const fetchPage = useCallback(
    async (activeFilters: LibraryFilters, cursor: string | null = null, append = false) => {
      if (append) {
        if (loadingMoreRef.current || loadingRef.current) return;
        loadingMoreRef.current = true;
      } else {
        abortRef.current?.abort();
        loadingMoreRef.current = false;
      }

      const controller = new AbortController();
      if (!append) {
        abortRef.current = controller;
      }
      const reqId = ++requestIdRef.current;

      if (append) {
        setLoadingMore(true);
      } else {
        loadingRef.current = true;
        setLoading(true);
      }
      setErrorMsg(null);

      try {
        const effectiveLimit = loadAllRef.current ? LOAD_ALL_PAGE_SIZE : pageSizeRef.current;
        const res = await queryLibraryRef.current(activeFilters, {
          cursor,
          limit: effectiveLimit,
          signal: controller.signal,
        });
        if (controller.signal.aborted || reqId !== requestIdRef.current) return;

        let accumulatedItems = res.items;
        let nextCursor = res.next_cursor;
        let pageCount = 1;

        while (loadAllRef.current && nextCursor && pageCount < MAX_AUTO_PAGES) {
          const nextRes = await queryLibraryRef.current(activeFilters, {
            cursor: nextCursor,
            limit: LOAD_ALL_PAGE_SIZE,
            signal: controller.signal,
          });
          if (controller.signal.aborted || reqId !== requestIdRef.current) return;
          accumulatedItems = mergeUniqueTracks(accumulatedItems, nextRes.items);
          if (!nextRes.next_cursor || nextRes.next_cursor === nextCursor) {
            nextCursor = null;
            break;
          }
          nextCursor = nextRes.next_cursor;
          pageCount += 1;
        }

        setResult((prev) => {
          const items = append ? mergeUniqueTracks(prev.items, accumulatedItems) : accumulatedItems;
          nextCursorRef.current = nextCursor;
          return {
            ...res,
            items,
            next_cursor: nextCursor,
            facets: append ? prev.facets : res.facets,
          };
        });
      } catch (err) {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
          return;
        }
        if (reqId !== requestIdRef.current) return;
        setErrorMsg(err instanceof Error ? err.message : "Não foi possível carregar a biblioteca.");
      } finally {
        if (reqId === requestIdRef.current) {
          if (append) {
            loadingMoreRef.current = false;
            setLoadingMore(false);
          } else {
            loadingRef.current = false;
            setLoading(false);
            setLoadingMore(false);
          }
        } else if (append) {
          loadingMoreRef.current = false;
        }
      }
    },
    [],
  );

  useEffect(() => {
    void fetchPage(filters, null, false);
    return () => {
      abortRef.current?.abort();
    };
  }, [filters, refreshSignal, fetchPage]);

  const loadMore = useCallback(async () => {
    const cursor = nextCursorRef.current;
    if (!cursor || loadingRef.current || loadingMoreRef.current) return;
    await fetchPage(filtersRef.current, cursor, true);
  }, [fetchPage]);

  useEffect(() => {
    if (!loadAll || !result.next_cursor || loading || loadingMore) return;
    void loadMore();
  }, [loadAll, result.next_cursor, loading, loadingMore, loadMore]);

  const reload = useCallback(async () => {
    await fetchPage(filtersRef.current, null, false);
  }, [fetchPage]);

  const patchTracks = useCallback((updatedTracks: Track[]) => {
    if (updatedTracks.length === 0) return;
    const byId = new Map(updatedTracks.map((t) => [t.id, t]));
    const activeFilters = filtersRef.current;
    setResult((prev) => {
      let changed = false;
      let removedCount = 0;
      const nextItems: Track[] = [];
      for (const item of prev.items) {
        const updated = byId.get(item.id);
        if (!updated) {
          nextItems.push(item);
          continue;
        }
        if (updated !== item) {
          changed = true;
        }
        const isComplete =
          updated.tagsComplete ??
          (Boolean(updated.title.trim()) && Boolean(updated.artist.trim()) && Boolean(updated.album.trim()));
        if (activeFilters.status === "incomplete_tags" && isComplete) {
          changed = true;
          removedCount += 1;
          continue;
        }
        nextItems.push(updated);
      }
      if (!changed) return prev;
      return {
        ...prev,
        items: nextItems,
        filtered_count: Math.max(0, prev.filtered_count - removedCount),
      };
    });
  }, []);

  return {
    result,
    loading,
    loadingMore,
    errorMsg,
    hasMore: Boolean(result.next_cursor),
    loadMore,
    reload,
    patchTracks,
  };
}
