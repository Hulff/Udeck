import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Track } from "@udeck/contracts";
import type { ArtistAlbumSection } from "../../lib/libraryViews";

export type AlbumSelectionState = "none" | "partial" | "all";

export interface AlbumSelectionSummary {
  selectedCount: number;
  totalCount: number;
  state: AlbumSelectionState;
}

export function useArtistAlbumSelection(
  sections: ArtistAlbumSection[],
  artistKey: string | null,
) {
  const [expandedAlbumKeys, setExpandedAlbumKeys] = useState<Set<string>>(() => new Set());
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const pushedHistoryRef = useRef(false);

  // Reset expanded/selection state when switching artist or closing sheet
  useEffect(() => {
    setExpandedAlbumKeys(new Set());
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, [artistKey]);

  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, []);

  // Android hardware back button exits selection mode before closing the sheet
  useEffect(() => {
    if (!selectionMode || typeof window === "undefined") return;

    if (!pushedHistoryRef.current) {
      try {
        window.history.pushState({ udeckArtistSelection: true }, "");
        pushedHistoryRef.current = true;
      } catch {
        // Ignore history errors in restricted environments
      }
    }

    const onPopState = () => {
      if (pushedHistoryRef.current) {
        pushedHistoryRef.current = false;
        exitSelectionMode();
      }
    };

    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
      if (pushedHistoryRef.current) {
        pushedHistoryRef.current = false;
        try {
          if (window.history.state?.udeckArtistSelection) {
            window.history.back();
          }
        } catch {
          // Ignore history errors
        }
      }
    };
  }, [selectionMode, exitSelectionMode]);

  const toggleAlbumExpanded = useCallback((albumKey: string) => {
    setExpandedAlbumKeys((prev) => {
      const next = new Set(prev);
      if (next.has(albumKey)) {
        next.delete(albumKey);
      } else {
        next.add(albumKey);
      }
      return next;
    });
  }, []);

  const enterSelectionMode = useCallback(() => {
    setSelectionMode(true);
  }, []);

  const enterSelectionWithTrack = useCallback((trackId: string) => {
    setSelectionMode(true);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.add(trackId);
      return next;
    });
  }, []);

  const toggleTrack = useCallback((trackId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(trackId)) {
        next.delete(trackId);
      } else {
        next.add(trackId);
      }
      return next;
    });
  }, []);

  const toggleAlbumSelection = useCallback(
    (sectionKey: string) => {
      const section = sections.find((s) => s.key === sectionKey);
      if (!section || section.tracks.length === 0) return;

      setSelectedIds((prev) => {
        const next = new Set(prev);
        const allSelected = section.tracks.every((t) => next.has(t.id));
        if (allSelected) {
          for (const t of section.tracks) {
            next.delete(t.id);
          }
        } else {
          for (const t of section.tracks) {
            next.add(t.id);
          }
        }
        return next;
      });
    },
    [sections],
  );

  const allTracks = useMemo(() => sections.flatMap((s) => s.tracks), [sections]);

  useEffect(() => {
    const validIds = new Set(allTracks.map((t) => t.id));
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [allTracks]);

  const selectAll = useCallback(() => {
    setSelectionMode(true);
    setSelectedIds(new Set(allTracks.map((t) => t.id)));
  }, [allTracks]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const getAlbumSelectionSummary = useCallback(
    (section: ArtistAlbumSection): AlbumSelectionSummary => {
      const totalCount = section.tracks.length;
      let selectedCount = 0;
      for (const t of section.tracks) {
        if (selectedIds.has(t.id)) selectedCount += 1;
      }
      const state: AlbumSelectionState =
        selectedCount === 0
          ? "none"
          : selectedCount === totalCount
            ? "all"
            : "partial";
      return { selectedCount, totalCount, state };
    },
    [selectedIds],
  );

  const selectedTracks: Track[] = useMemo(
    () => allTracks.filter((t) => selectedIds.has(t.id)),
    [allTracks, selectedIds],
  );

  const selectedPlayableIds: string[] = useMemo(
    () => selectedTracks.filter((t) => t.status !== "missing").map((t) => t.id),
    [selectedTracks],
  );

  return {
    expandedAlbumKeys,
    toggleAlbumExpanded,
    selectionMode,
    enterSelectionMode,
    enterSelectionWithTrack,
    exitSelectionMode,
    selectedIds,
    toggleTrack,
    toggleAlbumSelection,
    selectAll,
    clearSelection,
    getAlbumSelectionSummary,
    selectedTracks,
    selectedPlayableIds,
    totalTrackCount: allTracks.length,
  };
}
