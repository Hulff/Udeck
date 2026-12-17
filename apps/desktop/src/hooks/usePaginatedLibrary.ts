import { useCallback, useEffect, useRef, useState } from "react";
import type { LibraryFacets, LibraryFilters, LibraryQueryResult, Track } from "@udeck/contracts";

export const LIBRARY_PAGE_SIZE = 100;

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
}

export interface UsePaginatedLibraryResult {
  result: LibraryQueryResult;
  loading: boolean;
  loadingMore: boolean;
  errorMsg: string | null;
  hasMore: boolean;
  loadMore: () => Promise<void>;
  reload: () => Promise<void>;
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

  filtersRef.current = filters;
  queryLibraryRef.current = queryLibrary;
  pageSizeRef.current = pageSize;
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
        const res = await queryLibraryRef.current(activeFilters, {
          cursor,
          limit: pageSizeRef.current,
          signal: controller.signal,
        });
        if (controller.signal.aborted || reqId !== requestIdRef.current) return;

        setResult((prev) => {
          const items = append ? mergeUniqueTracks(prev.items, res.items) : res.items;
          nextCursorRef.current = res.next_cursor;
          return {
            ...res,
            items,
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

  const reload = useCallback(async () => {
    await fetchPage(filtersRef.current, null, false);
  }, [fetchPage]);

  return {
    result,
    loading,
    loadingMore,
    errorMsg,
    hasMore: Boolean(result.next_cursor),
    loadMore,
    reload,
  };
}
