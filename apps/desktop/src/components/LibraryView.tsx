import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  DEFAULT_LIBRARY_FILTERS,
  countActiveLibraryFilterGroups,
  hasActiveLibraryFilters,
  normalizeLibraryText,
  normalizeTrackFormat,
  trackHasCompleteTags,
  type AlbumCandidate,
  type BulkEditPlan,
  type LibraryAddedPreset,
  type LibraryFilters,
  type LibraryFormat,
  type LibraryQueryResult,
  type LibrarySortKey,
  type LibrarySortOrder,
  type LibraryStatusFilter,
  type MetadataSuggestField,
  type MusicBrainzMetadataSuggestion,
  type SearchResult,
  type Track,
  type TrackTagsPatch,
} from "@udeck/contracts";
import {
  ArrowUpDown,
  Check,
  Disc3,
  FileUp,
  Image as ImageIcon,
  Library,
  ListPlus,
  MoreVertical,
  Music2,
  Pencil,
  Play,
  RefreshCw,
  Share2,
  Shuffle,
  SlidersHorizontal,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  expandSearchTracksForViewMode,
  formatMissingTagsTooltip,
  getGridColumnCount,
  getMissingTagFields,
  type LibraryViewMode,
} from "../lib/libraryViews";
import { useFavorites } from "../hooks/useFavorites";
import { useIsMobile } from "../hooks/useIsMobile";
import { LIBRARY_PAGE_SIZE, usePaginatedLibrary } from "../hooks/usePaginatedLibrary";
import { CoverImage } from "./CoverImage";
import { DeferredCover } from "./DeferredCover";
import { toCoverSizeUrl } from "../lib/media";
import { LibraryAlbumsView } from "./LibraryAlbumsView";
import { LibraryGridView } from "./LibraryGridView";
import { MobileAlbumsView } from "./mobile/MobileAlbumsView";
import { TrackActionMenuSheet } from "./mobile/TrackActionMenuSheet";
import { TrackClassificationSheet } from "./mobile/TrackClassificationSheet";
import { TrackCoverSheet } from "../features/covers/TrackCoverSheet";
import { MobileArtistsView } from "./mobile/MobileArtistsView";
import { MobileLibraryControls, type MobileLibraryViewMode } from "./mobile/MobileLibraryControls";
import { ImportSelectionSheet, type ImportDownloadPayload } from "./mobile/ImportSelectionSheet";
import { MobileSheet } from "./mobile/MobileSheet";
import { MobileTrackRow } from "./mobile/MobileTrackRow";
import { TrackNormalizeSheet } from "../features/normalization";
import { TrackTagEditorDrawer } from "./TrackTagEditorDrawer";
import { ClearableInput } from "./ui/ClearableInput";
import {
  serializeUdeckSelection,
  shareOrDownloadUdeckSelection,
  type UdeckTrackEntry,
} from "../utils/udeckSelection";

const STORAGE_KEY = "udeck.library.filters.v1";

const FORMAT_LABELS: Record<LibraryFormat, string> = {
  m4a: "M4A",
  opus: "Opus",
  mp3: "MP3",
};

const STATUS_OPTIONS: Array<{ value: LibraryStatusFilter; label: string }> = [
  { value: "all", label: "Todas" },
  { value: "present", label: "Na biblioteca" },
  { value: "duplicates", label: "Duplicadas" },
  { value: "missing", label: "Arquivo não encontrado" },
  { value: "incomplete_tags", label: "Sem tags completas" },
];

const ADDED_OPTIONS: Array<{ value: LibraryAddedPreset; label: string }> = [
  { value: "all", label: "Qualquer data" },
  { value: "today", label: "Hoje" },
  { value: "7d", label: "7 dias" },
  { value: "30d", label: "30 dias" },
  { value: "year", label: "Este ano" },
  { value: "custom", label: "Intervalo personalizado" },
];

type SortOptionValue =
  | "recent:desc"
  | "recent:asc"
  | "title:asc"
  | "title:desc"
  | "artist:asc"
  | "artist:desc"
  | "duration:desc"
  | "duration:asc";

const SORT_OPTIONS: Array<{
  value: SortOptionValue;
  sort: LibrarySortKey;
  order: LibrarySortOrder;
  label: string;
}> = [
  { value: "recent:desc", sort: "recent", order: "desc", label: "Mais recentes" },
  { value: "recent:asc", sort: "recent", order: "asc", label: "Mais antigas" },
  { value: "title:asc", sort: "title", order: "asc", label: "Título (A-Z)" },
  { value: "title:desc", sort: "title", order: "desc", label: "Título (Z-A)" },
  { value: "artist:asc", sort: "artist", order: "asc", label: "Artista (A-Z)" },
  { value: "artist:desc", sort: "artist", order: "desc", label: "Artista (Z-A)" },
  { value: "duration:desc", sort: "duration", order: "desc", label: "Mais longas" },
  { value: "duration:asc", sort: "duration", order: "asc", label: "Mais curtas" },
];

export function loadPersistedLibraryFilters(): LibraryFilters {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LIBRARY_FILTERS };
    const parsed = JSON.parse(raw) as Partial<LibraryFilters>;
    return {
      ...DEFAULT_LIBRARY_FILTERS,
      ...parsed,
      artists: Array.isArray(parsed.artists) ? parsed.artists.filter((x) => typeof x === "string") : [],
      albums: Array.isArray(parsed.albums) ? parsed.albums.filter((x) => typeof x === "string") : [],
      formats: Array.isArray(parsed.formats)
        ? parsed.formats.filter((x): x is LibraryFormat => x === "m4a" || x === "opus" || x === "mp3")
        : [],
    };
  } catch {
    return { ...DEFAULT_LIBRARY_FILTERS };
  }
}

function savePersistedLibraryFilters(filters: LibraryFilters): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(filters));
  } catch {
    // Ignore storage quota errors in restricted environments.
  }
}

function formatTotalDuration(totalSec: number): string {
  if (!totalSec || totalSec <= 0) return "";
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes} min`;
  return `${totalSec}s`;
}

function formatTrackDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function shuffleIds(ids: string[]): string[] {
  const copy = [...ids];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export interface LibraryViewProps {
  engineMode: "demo" | "local";
  refreshSignal: number;
  entranceActive?: boolean;
  trackPatches?: { version: number; tracks: Track[] };
  viewMode?: LibraryViewMode;
  onViewModeChange?: (mode: LibraryViewMode) => void;
  onNavigateOrganizeTags?: () => void;
  queryLibrary: (
    filters?: Partial<LibraryFilters>,
    options?: { cursor?: string | null; limit?: number; signal?: AbortSignal }
  ) => Promise<LibraryQueryResult>;
  queryLibraryTrackIds?: (
    filters?: Partial<LibraryFilters>,
    options?: { signal?: AbortSignal }
  ) => Promise<string[]>;
  suggestMetadata: (field: MetadataSuggestField, query: string) => Promise<string[]>;
  suggestMusicBrainzMetadata?: (
    trackId: string,
    overrides?: { title?: string; artist?: string; album?: string; forceRefresh?: boolean },
  ) => Promise<MusicBrainzMetadataSuggestion>;
  onSaveTrackTags: (trackId: string, patch: TrackTagsPatch) => Promise<string | null | void>;
  onUndoTrackTags?: (activityId: string) => Promise<void>;
  onRequestBulkEditPlan: (plan: BulkEditPlan, tracks: Track[]) => void;
  onRequestTrashTracks?: (tracks: Track[]) => void;
  onReplaceTrack?: (track: Track) => void;
  onRedownloadMissing: (track: Track) => void;
  onRequestRemoveMissing: (track: Track) => void;
  onRequestCoverBackfill?: () => void;
  coverBackfillBusy?: boolean;
  onTracksLoaded?: (tracks: Track[]) => void;
  onPlayTracks?: (trackIds: string[], startIndex?: number) => void;
  onEnqueueTracks?: (trackIds: string[], mode: "end" | "next") => void;
  onNavigateNewDownload?: () => void;
  activeTrackId?: string | null;
  isPlaying?: boolean;
  onTogglePlayPause?: () => void;
  onOpenFullPlayer?: () => void;
  onScrollActivity?: (scrolling: boolean) => void;
  onDownloadMissingTracks?: (candidate: AlbumCandidate, releaseId: string | null, missingPositions: number[]) => void;
  onImportSearchTrack?: (entry: UdeckTrackEntry) => Promise<SearchResult[]>;
  onImportStartDownload?: (payload: ImportDownloadPayload) => Promise<unknown>;
}

export function LibraryViewImpl({
  engineMode,
  refreshSignal,
  entranceActive = false,
  trackPatches,
  viewMode = "list",
  onViewModeChange,
  onNavigateOrganizeTags,
  queryLibrary,
  queryLibraryTrackIds,
  suggestMetadata,
  suggestMusicBrainzMetadata,
  onSaveTrackTags,
  onUndoTrackTags,
  onRequestBulkEditPlan,
  onRequestTrashTracks,
  onReplaceTrack,
  onRedownloadMissing,
  onRequestRemoveMissing,
  onRequestCoverBackfill,
  coverBackfillBusy = false,
  onTracksLoaded,
  onPlayTracks,
  onEnqueueTracks,
  onNavigateNewDownload,
  activeTrackId = null,
  isPlaying: _isPlaying = false,
  onTogglePlayPause: _onTogglePlayPause,
  onOpenFullPlayer: _onOpenFullPlayer,
  onScrollActivity,
  onDownloadMissingTracks,
  onImportSearchTrack,
  onImportStartDownload,
}: LibraryViewProps) {
  const [filters, setFilters] = useState<LibraryFilters>(() => loadPersistedLibraryFilters());
  const [searchDraft, setSearchDraft] = useState<string>(() => loadPersistedLibraryFilters().q);
  const expandGroupedSearch =
    (viewMode === "albums" || viewMode === "artists") && filters.q.trim().length > 0;
  const effectiveQueryFilters = useMemo(
    () => (expandGroupedSearch ? { ...filters, q: "" } : filters),
    [expandGroupedSearch, filters],
  );
  const {
    result,
    loading,
    loadingMore,
    errorMsg,
    hasMore,
    loadMore,
    reload,
    patchTracks,
  } = usePaginatedLibrary({
    filters: effectiveQueryFilters,
    refreshSignal,
    queryLibrary,
    pageSize: LIBRARY_PAGE_SIZE,
    loadAll: viewMode === "albums" || viewMode === "artists",
  });
  const lastTrackPatchVersionRef = useRef<number>(0);
  useEffect(() => {
    if (!trackPatches || trackPatches.version === 0) return;
    if (trackPatches.version === lastTrackPatchVersionRef.current) return;
    lastTrackPatchVersionRef.current = trackPatches.version;
    patchTracks(trackPatches.tracks);
  }, [trackPatches, patchTracks]);
  const displayedItems = useMemo(
    () => expandSearchTracksForViewMode(result.items, filters.q, viewMode),
    [result.items, filters.q, viewMode],
  );
  const [popoverOpen, setPopoverOpen] = useState<boolean>(false);
  const [artistQuery, setArtistQuery] = useState<string>("");
  const [albumQuery, setAlbumQuery] = useState<string>("");
  const [showAllArtists, setShowAllArtists] = useState(false);
  const [showAllAlbums, setShowAllAlbums] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingTracks, setEditingTracks] = useState<Track[] | null>(null);
  const [normalizeTrack, setNormalizeTrack] = useState<Track | null>(null);
  const [coverTrack, setCoverTrack] = useState<Track | null>(null);
  const [classificationTrack, setClassificationTrack] = useState<Track | null>(null);
  const [suggestedCover, setSuggestedCover] = useState<{ url: string; label: string } | null>(null);
  const [sortSheetOpen, setSortSheetOpen] = useState<boolean>(false);
  const [actionTrack, setActionTrack] = useState<Track | null>(null);
  const [controlsCollapsed, setControlsCollapsed] = useState<boolean>(false);
  const [mobileSelectionMode, setMobileSelectionMode] = useState<boolean>(false);
  const [importSheetOpen, setImportSheetOpen] = useState<boolean>(false);
  const isMobile = useIsMobile();
  const { isFavorite, toggleFavorite } = useFavorites();
  const lastScrollTopRef = useRef(0);
  const scrollIdleTimerRef = useRef<number | null>(null);

  const filterButtonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const scrollRegionRef = useRef<HTMLDivElement | null>(null);
  const onTracksLoadedRef = useRef(onTracksLoaded);
  onTracksLoadedRef.current = onTracksLoaded;

  const [containerWidth, setContainerWidth] = useState<number>(() => {
    if (typeof window !== "undefined") return window.innerWidth;
    return 1280;
  });

  useEffect(() => {
    const readWidth = () => {
      const elWidth = scrollRegionRef.current?.clientWidth ?? 0;
      const nextWidth = elWidth > 0 ? elWidth : typeof window !== "undefined" ? window.innerWidth : 1280;
      setContainerWidth(nextWidth);
    };
    readWidth();
    const el = scrollRegionRef.current;
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver((entries) => {
        const entryWidth = entries[0]?.contentRect?.width ?? 0;
        if (entryWidth > 0) {
          setContainerWidth(entryWidth);
        } else {
          readWidth();
        }
      });
      observer.observe(el);
    }
    window.addEventListener("resize", readWidth);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", readWidth);
    };
  }, []);

  const gridColumns = getGridColumnCount(containerWidth);

  // Persist filters on every change.
  useEffect(() => {
    savePersistedLibraryFilters(filters);
  }, [filters]);

  // Debounce text search ~200ms into filters.q (clear immediately when emptied).
  useEffect(() => {
    if (searchDraft === filters.q) return;
    if (searchDraft === "") {
      setFilters((prev) => (prev.q === "" ? prev : { ...prev, q: "" }));
      return;
    }
    const timer = window.setTimeout(() => {
      setFilters((prev) => (prev.q === searchDraft ? prev : { ...prev, q: searchDraft }));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [searchDraft, filters.q]);

  useEffect(() => {
    onTracksLoadedRef.current?.(result.items);
    setSelectedIds((prev) => {
      if (prev.length === 0) return prev;
      const present = new Set(result.items.map((t) => t.id));
      const next = prev.filter((id) => present.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [result.items]);

  // Close popover on Escape (returning focus to Filtros button) or outside click.
  useEffect(() => {
    if (!popoverOpen || isMobile) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setPopoverOpen(false);
        filterButtonRef.current?.focus();
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || filterButtonRef.current?.contains(target)) {
        return;
      }
      setPopoverOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [popoverOpen, isMobile]);

  const clearAllFilters = () => {
    setSearchDraft("");
    setArtistQuery("");
    setAlbumQuery("");
    setFilters({ ...DEFAULT_LIBRARY_FILTERS });
  };

  const toggleArtist = (artist: string) => {
    setFilters((prev) => ({
      ...prev,
      artists: prev.artists.includes(artist)
        ? prev.artists.filter((a) => a !== artist)
        : [...prev.artists, artist],
    }));
  };

  const toggleAlbum = (album: string) => {
    setFilters((prev) => ({
      ...prev,
      albums: prev.albums.includes(album)
        ? prev.albums.filter((a) => a !== album)
        : [...prev.albums, album],
    }));
  };

  const toggleFormat = (fmt: LibraryFormat) => {
    setFilters((prev) => ({
      ...prev,
      formats: prev.formats.includes(fmt)
        ? prev.formats.filter((f) => f !== fmt)
        : [...prev.formats, fmt],
    }));
  };

  const toggleGenre = (genre: string) => {
    setFilters((prev) => ({
      ...prev,
      genres: prev.genres.includes(genre)
        ? prev.genres.filter((g) => g !== genre)
        : [...prev.genres, genre],
    }));
  };

  const toggleLabel = (label: string) => {
    setFilters((prev) => ({
      ...prev,
      labels: prev.labels.includes(label)
        ? prev.labels.filter((l) => l !== label)
        : [...prev.labels, label],
    }));
  };

  const toggleSelectTrack = useCallback((trackId: string) => {
    setSelectedIds((prev) =>
      prev.includes(trackId) ? prev.filter((id) => id !== trackId) : [...prev, trackId]
    );
  }, []);

  const handleLongPressSelectTrack = useCallback((trackId: string) => {
    setSelectedIds((prev) => (prev.includes(trackId) ? prev : [...prev, trackId]));
  }, []);

  const handlePlaySingleTrack = useCallback(
    (trackId: string) => {
      onPlayTracks?.([trackId], 0);
    },
    [onPlayTracks],
  );

  const handleOpenTrackActions = useCallback((track: Track) => {
    setActionTrack(track);
  }, []);

  const handleSwipeEnqueue = useCallback(
    (track: Track) => {
      onEnqueueTracks?.([track.id], "end");
    },
    [onEnqueueTracks],
  );

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const handleExportSelected = useCallback(async () => {
    const chosen = result.items.filter((t) => selectedIdSet.has(t.id));
    if (chosen.length === 0) return;
    const albums = new Set(chosen.map((t) => t.album.trim()).filter(Boolean));
    const name = albums.size === 1 ? Array.from(albums)[0] : undefined;
    const selection = serializeUdeckSelection(chosen, name ? { name } : undefined);
    await shareOrDownloadUdeckSelection(selection);
  }, [result.items, selectedIdSet]);

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.length === 0) return prev;
      if (result.filtered_count === 0) return [];
      if (!hasMore || prev.length > result.filtered_count) {
        const loadedIds = new Set(result.items.map((t) => t.id));
        const filtered = prev.filter((id) => loadedIds.has(id));
        return filtered.length === prev.length ? prev : filtered;
      }
      return prev;
    });
  }, [result.filtered_count, result.items, hasMore]);

  const allFilteredSelected =
    result.filtered_count > 0 && selectedIds.length >= result.filtered_count;

  const playableTrackIds = useMemo(
    () => result.items.filter((t) => t.status !== "missing").map((t) => t.id),
    [result.items],
  );

  const canPlayFiltered = result.filtered_count > 0 && filters.status !== "missing" && (Boolean(queryLibraryTrackIds) || playableTrackIds.length > 0);

  const resolvePlayableQueryIds = useCallback(async (): Promise<string[]> => {
    if (queryLibraryTrackIds) {
      const playableFilters: Partial<LibraryFilters> =
        filters.status === "all" ? { ...filters, status: "present" } : filters;
      const ids = await queryLibraryTrackIds(playableFilters);
      if (ids.length > 0) return ids;
    }
    return playableTrackIds;
  }, [queryLibraryTrackIds, filters, playableTrackIds]);

  const handlePlayAllFiltered = useCallback(async () => {
    if (!onPlayTracks) return;
    const ids = await resolvePlayableQueryIds();
    if (ids.length > 0) onPlayTracks(ids, 0);
  }, [onPlayTracks, resolvePlayableQueryIds]);

  const handleShuffleAllFiltered = useCallback(async () => {
    if (!onPlayTracks) return;
    const ids = await resolvePlayableQueryIds();
    if (ids.length > 0) onPlayTracks(shuffleIds(ids), 0);
  }, [onPlayTracks, resolvePlayableQueryIds]);

  const toggleSelectAllFiltered = async () => {
    if (allFilteredSelected) {
      setSelectedIds([]);
      return;
    }
    if (queryLibraryTrackIds) {
      const allIds = await queryLibraryTrackIds(filters);
      if (allIds.length > 0) {
        setSelectedIds(allIds);
        return;
      }
    }
    const merged = new Set([...selectedIds, ...result.items.map((t) => t.id)]);
    setSelectedIds([...merged]);
  };

  const filteredArtistOptions = useMemo(() => {
    const norm = normalizeLibraryText(artistQuery);
    const list = result.facets.artists;
    if (!norm) return list;
    return list.filter((opt) => normalizeLibraryText(opt.value).includes(norm));
  }, [result.facets.artists, artistQuery]);

  const filteredAlbumOptions = useMemo(() => {
    const norm = normalizeLibraryText(albumQuery);
    const list = result.facets.albums;
    if (!norm) return list;
    return list.filter((opt) => normalizeLibraryText(opt.value).includes(norm));
  }, [result.facets.albums, albumQuery]);

  const activeGroupCount = countActiveLibraryFilterGroups(filters);
  const anyFilterActive = hasActiveLibraryFilters(filters);

  const activeChips = useMemo(() => {
    const chips: Array<{ key: string; label: string; ariaLabel: string; onRemove: () => void }> = [];
    if (filters.q.trim()) {
      chips.push({
        key: "q",
        label: `Busca: "${filters.q.trim()}"`,
        ariaLabel: `Remover filtro busca ${filters.q.trim()}`,
        onRemove: () => {
          setSearchDraft("");
          setFilters((prev) => ({ ...prev, q: "" }));
        },
      });
    }
    for (const artist of filters.artists) {
      chips.push({
        key: `artist:${artist}`,
        label: `Artista: ${artist}`,
        ariaLabel: `Remover filtro artista ${artist}`,
        onRemove: () =>
          setFilters((prev) => ({ ...prev, artists: prev.artists.filter((a) => a !== artist) })),
      });
    }
    for (const album of filters.albums) {
      chips.push({
        key: `album:${album}`,
        label: `Álbum: ${album}`,
        ariaLabel: `Remover filtro álbum ${album}`,
        onRemove: () =>
          setFilters((prev) => ({ ...prev, albums: prev.albums.filter((a) => a !== album) })),
      });
    }
    for (const fmt of filters.formats) {
      chips.push({
        key: `format:${fmt}`,
        label: `Formato: ${FORMAT_LABELS[fmt]}`,
        ariaLabel: `Remover filtro formato ${FORMAT_LABELS[fmt]}`,
        onRemove: () =>
          setFilters((prev) => ({ ...prev, formats: prev.formats.filter((f) => f !== fmt) })),
      });
    }
    if (filters.status !== "all") {
      const label = STATUS_OPTIONS.find((o) => o.value === filters.status)?.label ?? filters.status;
      chips.push({
        key: "status",
        label: `Estado: ${label}`,
        ariaLabel: `Remover filtro estado ${label}`,
        onRemove: () => setFilters((prev) => ({ ...prev, status: "all" })),
      });
    }
    if (filters.addedPreset !== "all") {
      const label =
        filters.addedPreset === "custom"
          ? `${filters.addedFrom || "..."} a ${filters.addedTo || "..."}`
          : ADDED_OPTIONS.find((o) => o.value === filters.addedPreset)?.label ?? filters.addedPreset;
      chips.push({
        key: "added",
        label: `Adicionadas: ${label}`,
        ariaLabel: `Remover filtro adicionadas ${label}`,
        onRemove: () =>
          setFilters((prev) => ({ ...prev, addedPreset: "all", addedFrom: "", addedTo: "" })),
      });
    }
    if (filters.durationMin !== null || filters.durationMax !== null) {
      const minLabel = filters.durationMin !== null ? `${filters.durationMin}s` : "0s";
      const maxLabel = filters.durationMax !== null ? `${filters.durationMax}s` : "∞";
      chips.push({
        key: "duration",
        label: `Duração: ${minLabel} – ${maxLabel}`,
        ariaLabel: "Remover filtro duração",
        onRemove: () => setFilters((prev) => ({ ...prev, durationMin: null, durationMax: null })),
      });
    }
    for (const genre of filters.genres) {
      chips.push({
        key: `genre:${genre}`,
        label: `Gênero: ${genre}`,
        ariaLabel: `Remover filtro gênero ${genre}`,
        onRemove: () =>
          setFilters((prev) => ({ ...prev, genres: prev.genres.filter((g) => g !== genre) })),
      });
    }
    for (const lbl of filters.labels) {
      chips.push({
        key: `label:${lbl}`,
        label: `Etiqueta: ${lbl}`,
        ariaLabel: `Remover filtro etiqueta ${lbl}`,
        onRemove: () =>
          setFilters((prev) => ({ ...prev, labels: prev.labels.filter((l) => l !== lbl) })),
      });
    }
    if (filters.yearMin !== null || filters.yearMax !== null) {
      const minY = filters.yearMin ?? "…";
      const maxY = filters.yearMax ?? "…";
      chips.push({
        key: "year",
        label: `Ano: ${minY} – ${maxY}`,
        ariaLabel: "Remover filtro ano",
        onRemove: () => setFilters((prev) => ({ ...prev, yearMin: null, yearMax: null })),
      });
    }
    return chips;
  }, [filters]);

  const totalLabel =
    result.total_count === 0 && !anyFilterActive
      ? "Biblioteca vazia"
      : `${result.filtered_count} de ${result.total_count} ${result.total_count === 1 ? "faixa" : "faixas"}`;
  const durationLabel = formatTotalDuration(result.total_duration_sec);

  const { allSameFormat, majorityFormat } = useMemo(() => {
    if (result.items.length === 0) return { allSameFormat: true, majorityFormat: null as string | null };
    const counts = new Map<string, number>();
    for (const item of result.items) {
      const fmt = (normalizeTrackFormat(item) ?? item.codec ?? "").toLowerCase();
      if (fmt) counts.set(fmt, (counts.get(fmt) ?? 0) + 1);
    }
    if (counts.size <= 1) {
      const only = counts.keys().next().value ?? null;
      return { allSameFormat: true, majorityFormat: only };
    }
    let bestFmt: string | null = null;
    let bestCount = -1;
    for (const [fmt, cnt] of counts.entries()) {
      if (cnt > bestCount) {
        bestCount = cnt;
        bestFmt = fmt;
      }
    }
    return { allSameFormat: false, majorityFormat: bestFmt };
  }, [result.items]);

  const rowVirtualizer = useVirtualizer({
    count: viewMode === "list" ? result.items.length : 0,
    getScrollElement: () => scrollRegionRef.current,
    estimateSize: () => (isMobile ? 68 : 56),
    overscan: 8,
    initialRect: { width: isMobile ? 390 : 1000, height: 800 },
  });

  const virtualListItems = rowVirtualizer.getVirtualItems();
  const lastVirtualListIndex =
    virtualListItems.length > 0 ? virtualListItems[virtualListItems.length - 1].index : -1;

  useEffect(() => {
    if (viewMode !== "list" || !hasMore || loadingMore || loading) return;
    if (lastVirtualListIndex >= result.items.length - 15) {
      void loadMore();
    }
  }, [viewMode, hasMore, loadingMore, loading, lastVirtualListIndex, result.items.length, loadMore]);

  useEffect(() => {
    setControlsCollapsed(false);
    lastScrollTopRef.current = 0;
  }, [viewMode, isMobile]);

  useEffect(() => {
    if (!isMobile) return;
    const el = scrollRegionRef.current;
    if (!el) return;
    const onScroll = () => {
      const top = el.scrollTop;
      const prev = lastScrollTopRef.current;
      lastScrollTopRef.current = top;
      if (top > 70 && top > prev + 4) {
        setControlsCollapsed(true);
      } else if (top < prev - 6 || top <= 30) {
        setControlsCollapsed(false);
      }
      if (onScrollActivity) {
        onScrollActivity(true);
        if (scrollIdleTimerRef.current !== null) {
          window.clearTimeout(scrollIdleTimerRef.current);
        }
        scrollIdleTimerRef.current = window.setTimeout(() => {
          onScrollActivity(false);
          scrollIdleTimerRef.current = null;
        }, 240);
      }
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (scrollIdleTimerRef.current !== null) {
        window.clearTimeout(scrollIdleTimerRef.current);
      }
    };
  }, [isMobile, onScrollActivity]);

  const incompleteCount = useMemo(() => {
    const facetIncomplete = result.facets.statuses.find((s) => s.value === "incomplete_tags")?.count;
    return typeof facetIncomplete === "number"
      ? facetIncomplete
      : result.items.filter((t) => t.status !== "missing" && !trackHasCompleteTags(t)).length;
  }, [result.facets.statuses, result.items]);

  const filterSectionsContent = (
    <>
      <section className="filter-section">
        <span className="filter-section-title">Formato</span>
        <div className="filter-chip-group">
          {result.facets.formats.map((opt) => {
            const fmt = opt.value as LibraryFormat;
            const selected = filters.formats.includes(fmt);
            return (
              <button
                key={fmt}
                type="button"
                className={`filter-chip ${selected ? "selected" : ""} ${opt.count === 0 ? "opacity-45" : ""}`}
                aria-pressed={selected}
                onClick={() => toggleFormat(fmt)}
              >
                {FORMAT_LABELS[fmt] ?? fmt} ({opt.count})
              </button>
            );
          })}
        </div>
      </section>

      <section className="filter-section">
        <span className="filter-section-title">Estado</span>
        <div className="filter-chip-group">
          {STATUS_OPTIONS.map((opt) => {
            const count = result.facets.statuses.find((s) => s.value === opt.value)?.count ?? 0;
            const selected = filters.status === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                className={`filter-chip ${selected ? "selected" : ""} ${count === 0 ? "opacity-45" : ""}`}
                aria-pressed={selected}
                onClick={() => setFilters((prev) => ({ ...prev, status: opt.value }))}
              >
                {opt.label} ({count})
              </button>
            );
          })}
        </div>
      </section>

      <section className="filter-section">
        <span className="filter-section-title">Adicionadas</span>
        <div className="filter-chip-group">
          {ADDED_OPTIONS.map((opt) => {
            const selected = filters.addedPreset === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                className={`filter-chip ${selected ? "selected" : ""}`}
                aria-pressed={selected}
                onClick={() =>
                  setFilters((prev) => ({
                    ...prev,
                    addedPreset: opt.value,
                    ...(opt.value === "custom" ? {} : { addedFrom: "", addedTo: "" }),
                  }))
                }
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        {filters.addedPreset === "custom" && (
          <div className="filter-range-row">
            <label>
              <span>De</span>
              <input
                type="date"
                value={filters.addedFrom}
                onChange={(e) => setFilters((prev) => ({ ...prev, addedFrom: e.target.value }))}
              />
            </label>
            <label>
              <span>Até</span>
              <input
                type="date"
                value={filters.addedTo}
                onChange={(e) => setFilters((prev) => ({ ...prev, addedTo: e.target.value }))}
              />
            </label>
          </div>
        )}
      </section>

      <section className="filter-section">
        <span className="filter-section-title">Duração (segundos)</span>
        <div className="filter-range-row">
          <label>
            <span>Mínimo (s)</span>
            <ClearableInput
              type="number"
              min={0}
              placeholder="0"
              ariaLabel="Duração mínima (s)"
              value={filters.durationMin ?? ""}
              onChange={(raw) => {
                const val = raw.trim();
                setFilters((prev) => ({
                  ...prev,
                  durationMin: val === "" ? null : Math.max(0, Number.parseInt(val, 10) || 0),
                }));
              }}
            />
          </label>
          <label>
            <span>Máximo (s)</span>
            <ClearableInput
              type="number"
              min={0}
              placeholder="Sem limite"
              ariaLabel="Duração máxima (s)"
              value={filters.durationMax ?? ""}
              onChange={(raw) => {
                const val = raw.trim();
                setFilters((prev) => ({
                  ...prev,
                  durationMax: val === "" ? null : Math.max(0, Number.parseInt(val, 10) || 0),
                }));
              }}
            />
          </label>
        </div>
      </section>

      <section className="filter-section">
        <span className="filter-section-title">Artista</span>
        <ClearableInput
          type="search"
          className="mb-1.5"
          value={artistQuery}
          onChange={setArtistQuery}
          placeholder="Filtrar artistas..."
          ariaLabel="Filtrar artistas"
        />
        {filteredArtistOptions.length === 0 ? (
          <span className="facet-empty">Nenhum disponível</span>
        ) : isMobile ? (
          <div className="flex flex-col gap-1">
            {(showAllArtists ? filteredArtistOptions : filteredArtistOptions.slice(0, 6)).map((opt) => (
              <label key={opt.value} className="facet-checkbox-row">
                <input
                  type="checkbox"
                  checked={filters.artists.includes(opt.value)}
                  onChange={() => toggleArtist(opt.value)}
                />
                <span className="facet-label">{opt.value}</span>
                <span className="facet-count">{opt.count}</span>
              </label>
            ))}
            {filteredArtistOptions.length > 6 && (
              <button
                type="button"
                onClick={() => setShowAllArtists((prev) => !prev)}
                className="self-start py-1 text-[12px] font-medium text-accent"
              >
                {showAllArtists ? "Ver menos" : `Ver mais (${filteredArtistOptions.length - 6})`}
              </button>
            )}
          </div>
        ) : (
          <div className="facet-checkbox-list">
            {filteredArtistOptions.map((opt) => (
              <label key={opt.value} className="facet-checkbox-row">
                <input
                  type="checkbox"
                  checked={filters.artists.includes(opt.value)}
                  onChange={() => toggleArtist(opt.value)}
                />
                <span className="facet-label">{opt.value}</span>
                <span className="facet-count">{opt.count}</span>
              </label>
            ))}
          </div>
        )}
      </section>

      <section className="filter-section">
        <span className="filter-section-title">Álbum</span>
        <ClearableInput
          type="search"
          className="mb-1.5"
          value={albumQuery}
          onChange={setAlbumQuery}
          placeholder="Filtrar álbuns..."
          ariaLabel="Filtrar álbuns"
        />
        {filteredAlbumOptions.length === 0 ? (
          <span className="facet-empty">Nenhum disponível</span>
        ) : isMobile ? (
          <div className="flex flex-col gap-1">
            {(showAllAlbums ? filteredAlbumOptions : filteredAlbumOptions.slice(0, 6)).map((opt) => (
              <label key={opt.value} className="facet-checkbox-row">
                <input
                  type="checkbox"
                  checked={filters.albums.includes(opt.value)}
                  onChange={() => toggleAlbum(opt.value)}
                />
                <span className="facet-label">{opt.value}</span>
                <span className="facet-count">{opt.count}</span>
              </label>
            ))}
            {filteredAlbumOptions.length > 6 && (
              <button
                type="button"
                onClick={() => setShowAllAlbums((prev) => !prev)}
                className="self-start py-1 text-[12px] font-medium text-accent"
              >
                {showAllAlbums ? "Ver menos" : `Ver mais (${filteredAlbumOptions.length - 6})`}
              </button>
            )}
          </div>
        ) : (
          <div className="facet-checkbox-list">
            {filteredAlbumOptions.map((opt) => (
              <label key={opt.value} className="facet-checkbox-row">
                <input
                  type="checkbox"
                  checked={filters.albums.includes(opt.value)}
                  onChange={() => toggleAlbum(opt.value)}
                />
                <span className="facet-label">{opt.value}</span>
                <span className="facet-count">{opt.count}</span>
              </label>
            ))}
          </div>
        )}
      </section>

      <section className="filter-section">
        {(result.facets.genres ?? []).length === 0 ? (
          <div className="flex items-center justify-between gap-2">
            <span className="filter-section-title">Gênero</span>
            <span className="facet-empty">Nenhum disponível</span>
          </div>
        ) : (
          <>
            <span className="filter-section-title">Gênero</span>
            <div className="facet-checkbox-list">
              {(result.facets.genres ?? []).map((opt) => (
                <label key={opt.value} className="facet-checkbox-row">
                  <input
                    type="checkbox"
                    checked={filters.genres.includes(opt.value)}
                    onChange={() => toggleGenre(opt.value)}
                  />
                  <span className="facet-label">{opt.value}</span>
                  <span className="facet-count">{opt.count}</span>
                </label>
              ))}
            </div>
          </>
        )}
      </section>

      <section className="filter-section">
        <span className="filter-section-title">Ano</span>
        <div className="filter-range-row">
          <label>
            <span>Mínimo</span>
            <ClearableInput
              type="number"
              min={1900}
              placeholder="1900"
              ariaLabel="Ano mínimo"
              value={filters.yearMin ?? ""}
              onChange={(raw) => {
                const val = raw.trim();
                setFilters((prev) => ({
                  ...prev,
                  yearMin: val === "" ? null : Number.parseInt(val, 10) || null,
                }));
              }}
            />
          </label>
          <label>
            <span>Máximo</span>
            <ClearableInput
              type="number"
              min={1900}
              placeholder="Atual"
              ariaLabel="Ano máximo"
              value={filters.yearMax ?? ""}
              onChange={(raw) => {
                const val = raw.trim();
                setFilters((prev) => ({
                  ...prev,
                  yearMax: val === "" ? null : Number.parseInt(val, 10) || null,
                }));
              }}
            />
          </label>
        </div>
      </section>

      <section className="filter-section">
        {(result.facets.labels ?? []).length === 0 ? (
          <div className="flex items-center justify-between gap-2">
            <span className="filter-section-title">Etiquetas</span>
            <span className="facet-empty">Nenhuma disponível</span>
          </div>
        ) : (
          <>
            <span className="filter-section-title">Etiquetas</span>
            <div className="facet-checkbox-list">
              {(result.facets.labels ?? []).map((opt) => (
                <label key={opt.value} className="facet-checkbox-row">
                  <input
                    type="checkbox"
                    checked={filters.labels.includes(opt.value)}
                    onChange={() => toggleLabel(opt.value)}
                  />
                  <span className="facet-label">{opt.value}</span>
                  <span className="facet-count">{opt.count}</span>
                </label>
              ))}
            </div>
          </>
        )}
      </section>
    </>
  );

  return (
    <div className="library-view">
      {!isMobile ? (
        <>
          <div
            className={`library-toolbar-wrap${entranceActive ? " enter-el" : ""}`}
            style={
              entranceActive
                ? ({ "--ex": "0px", "--ey": "10px", "--ed": "45ms" } as CSSProperties)
                : undefined
            }
          >
            <div className="library-filter-bar">
              <div className="library-search-field">
                <input
                  type="search"
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  placeholder="Buscar título, artista ou álbum"
                  aria-label="Buscar na biblioteca"
                />
              </div>

              <button
                ref={filterButtonRef}
                type="button"
                className={`secondary-button library-filter-trigger ${activeGroupCount > 0 ? "has-active" : ""}`}
                onClick={() => setPopoverOpen((open) => !open)}
                aria-expanded={popoverOpen}
                aria-controls="library-filters-popover"
              >
                <SlidersHorizontal size={16} />
                <span>Filtros</span>
                {activeGroupCount > 0 && <span className="filter-count-badge">· {activeGroupCount}</span>}
              </button>

              <div className="library-sort-dropdown">
                <ArrowUpDown size={16} className="sort-dropdown-icon" aria-hidden="true" />
                <label htmlFor="library-sort-select" className="sr-only">
                  Ordenar biblioteca por
                </label>
                <select
                  id="library-sort-select"
                  aria-label="Ordenar por"
                  value={
                    SORT_OPTIONS.find((opt) => opt.sort === filters.sort && opt.order === filters.order)?.value ??
                    "recent:desc"
                  }
                  onChange={(e) => {
                    const match = SORT_OPTIONS.find((opt) => opt.value === e.target.value);
                    if (!match) return;
                    setFilters((prev) => ({
                      ...prev,
                      sort: match.sort,
                      order: match.order,
                    }));
                  }}
                >
                  {SORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {onRequestCoverBackfill && (
                <button
                  type="button"
                  className="secondary-button min-h-[44px] inline-flex items-center gap-1.5 px-3 text-[13px] shrink-0 whitespace-nowrap"
                  onClick={onRequestCoverBackfill}
                  disabled={coverBackfillBusy}
                >
                  <Disc3 size={16} aria-hidden="true" />
                  <span>Atualizar capas</span>
                </button>
              )}

              <button
                type="button"
                className="secondary-button min-h-[44px] inline-flex items-center gap-1.5 px-3 text-[13px] shrink-0 whitespace-nowrap"
                onClick={() => setImportSheetOpen(true)}
              >
                <FileUp size={16} aria-hidden="true" />
                <span>Importar .udeck</span>
              </button>
            </div>

            {popoverOpen && (
              <div
                ref={popoverRef}
                id="library-filters-popover"
                className="library-filters-popover"
                role="dialog"
                aria-label="Filtros da biblioteca"
              >
                <div className="popover-header">
                  <strong>Filtros</strong>
                  <button
                    type="button"
                    className="icon-button popover-close-btn"
                    aria-label="Fechar filtros"
                    onClick={() => {
                      setPopoverOpen(false);
                      filterButtonRef.current?.focus();
                    }}
                  >
                    <X size={16} />
                  </button>
                </div>

                <div className="popover-body">{filterSectionsContent}</div>

                <div className="popover-footer">
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={clearAllFilters}
                    disabled={!anyFilterActive}
                  >
                    Limpar filtros
                  </button>
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() => {
                      setPopoverOpen(false);
                      filterButtonRef.current?.focus();
                    }}
                  >
                    Aplicar
                  </button>
                </div>
              </div>
            )}
          </div>

          {activeChips.length > 0 && (
            <div className="active-filters-bar" aria-label="Filtros ativos">
              {activeChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  className="active-filter-chip"
                  aria-label={chip.ariaLabel}
                  onClick={chip.onRemove}
                >
                  <span>{chip.label}</span>
                  <X size={14} aria-hidden="true" />
                </button>
              ))}
              <button type="button" className="secondary-button clear-filters-button" onClick={clearAllFilters}>
                Limpar filtros
              </button>
            </div>
          )}

          <div className="library-summary-slot" aria-live="polite" aria-busy={loading}>
            {selectedIds.length === 0 ? (
              <div className="library-summary-row">
                <div className="library-summary-left">
                  <strong>
                    {totalLabel}
                    {durationLabel ? ` · ${durationLabel}` : ""}
                  </strong>
                  {onPlayTracks && canPlayFiltered && (
                    <>
                      <button
                        type="button"
                        className="primary-button min-h-[44px] inline-flex items-center gap-1.5 px-3.5 text-[12px]"
                        onClick={() => void handlePlayAllFiltered()}
                      >
                        <Play size={14} aria-hidden="true" />
                        <span>Tocar todas</span>
                      </button>
                      <button
                        type="button"
                        className="secondary-button min-h-[44px] inline-flex items-center gap-1.5 px-3 text-[12px]"
                        onClick={() => void handleShuffleAllFiltered()}
                      >
                        <Shuffle size={14} aria-hidden="true" />
                        <span>Embaralhar</span>
                      </button>
                    </>
                  )}
                  {filters.status === "incomplete_tags" && result.items.length > 0 && (
                    <button
                      type="button"
                      className="secondary-button min-h-[44px] px-3 text-[12px]"
                      onClick={() => setEditingTracks(result.items)}
                    >
                      Editar faltantes ({result.items.length})
                    </button>
                  )}
                </div>
                {incompleteCount > 0 && (
                  <button
                    type="button"
                    className="library-amber-outline-btn"
                    aria-pressed={filters.status === "incomplete_tags"}
                    onClick={() =>
                      setFilters((prev) => ({
                        ...prev,
                        status: prev.status === "incomplete_tags" ? "all" : "incomplete_tags",
                      }))
                    }
                  >
                    {incompleteCount} com tags incompletas
                  </button>
                )}
              </div>
            ) : (
              <div className="library-bulk-bar" role="region" aria-label="Ações em lote">
                <strong className="text-[13px] text-text">
                  {selectedIds.length} de {result.filtered_count} selecionadas
                </strong>
                {(onPlayTracks || onEnqueueTracks) && (() => {
                  const selectedPlayableIds = result.items
                    .filter((t) => selectedIds.includes(t.id) && t.status !== "missing")
                    .map((t) => t.id);
                  return (
                    <>
                      {onPlayTracks && (
                        <>
                          <span className="text-text-muted hidden sm:inline">·</span>
                          <button
                            type="button"
                            className="primary-button min-h-[44px] inline-flex items-center gap-1.5 px-3.5 text-[12px]"
                            disabled={selectedPlayableIds.length === 0}
                            onClick={() => onPlayTracks(selectedPlayableIds, 0)}
                          >
                            <Play size={14} aria-hidden="true" />
                            <span>Tocar</span>
                          </button>
                        </>
                      )}
                      {onEnqueueTracks && (
                        <>
                          <span className="text-text-muted hidden sm:inline">·</span>
                          <button
                            type="button"
                            className="secondary-button min-h-[44px] inline-flex items-center gap-1.5 px-3 text-[12px]"
                            disabled={selectedPlayableIds.length === 0}
                            onClick={() => onEnqueueTracks(selectedPlayableIds, "end")}
                          >
                            <ListPlus size={14} aria-hidden="true" />
                            <span>Adicionar à fila</span>
                          </button>
                        </>
                      )}
                    </>
                  );
                })()}
                <span className="text-text-muted hidden sm:inline">·</span>
                <button
                  type="button"
                  className="secondary-button min-h-[44px] px-3 text-[12px]"
                  onClick={() => {
                    const chosen = result.items.filter((t) => selectedIds.includes(t.id));
                    if (chosen.length > 0) setEditingTracks(chosen);
                  }}
                >
                  Editar tags
                </button>
                <span className="text-text-muted hidden sm:inline">·</span>
                <button
                  type="button"
                  className="secondary-button min-h-[44px] inline-flex items-center gap-1.5 px-3 text-[12px]"
                  onClick={() => void handleExportSelected()}
                >
                  <Share2 size={14} aria-hidden="true" />
                  <span>Exportar .udeck</span>
                </button>
                {onRequestTrashTracks && (() => {
                  const selectedTrashable = result.items.filter(
                    (t) => selectedIds.includes(t.id) && t.status !== "missing"
                  );
                  return (
                    <>
                      <span className="text-text-muted hidden sm:inline">·</span>
                      <button
                        type="button"
                        className="secondary-button min-h-[44px] inline-flex items-center gap-1.5 px-3 text-[12px]"
                        disabled={selectedTrashable.length === 0}
                        onClick={() => onRequestTrashTracks(selectedTrashable)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        <span>Apagar</span>
                      </button>
                    </>
                  );
                })()}
                <span className="text-text-muted hidden sm:inline">·</span>
                <button
                  type="button"
                  className="secondary-button min-h-[44px] px-3 text-[12px]"
                  onClick={() => setSelectedIds([])}
                >
                  Limpar seleção
                </button>
              </div>
            )}
          </div>
        </>
      ) : (
        <div
          className={entranceActive ? "enter-el" : undefined}
          style={
            entranceActive
              ? ({ "--ex": "0px", "--ey": "10px", "--ed": "45ms" } as CSSProperties)
              : undefined
          }
        >
        <MobileLibraryControls
          searchDraft={searchDraft}
          onSearchChange={setSearchDraft}
          artistOptions={result.facets.artists}
          selectedArtists={filters.artists}
          onAddArtistChip={(artist) =>
            setFilters((prev) => ({
              ...prev,
              artists: prev.artists.includes(artist) ? prev.artists : [...prev.artists, artist],
            }))
          }
          onRemoveArtistChip={(artist) =>
            setFilters((prev) => ({
              ...prev,
              artists: prev.artists.filter((a) => a !== artist),
            }))
          }
          activeGroupCount={activeGroupCount}
          onOpenFilters={() => setPopoverOpen(true)}
          sortLabel={
            filters.sort === "recent"
              ? filters.order === "asc"
                ? "Mais antigas"
                : "Mais recentes"
              : filters.sort === "title"
                ? "A–Z"
                : filters.sort === "artist"
                  ? "Artista"
                  : "Duração"
          }
          onOpenSort={() => setSortSheetOpen(true)}
          viewMode={viewMode as MobileLibraryViewMode}
          onViewModeChange={(next) => {
            setControlsCollapsed(false);
            onViewModeChange?.(next);
          }}
          incompleteCount={incompleteCount}
          onClickIncompleteTags={() => {
            if (onNavigateOrganizeTags) {
              onNavigateOrganizeTags();
            } else {
              setFilters((prev) => ({
                ...prev,
                status: prev.status === "incomplete_tags" ? "all" : "incomplete_tags",
              }));
            }
          }}
          summaryText={`${anyFilterActive ? `${result.filtered_count} de ${result.total_count}` : result.filtered_count} ${(anyFilterActive ? result.total_count : result.filtered_count) === 1 ? "faixa" : "faixas"}`}
          loading={loading}
          canPlayFiltered={Boolean(onPlayTracks && canPlayFiltered)}
          onPlayAll={() => void handlePlayAllFiltered()}
          onShuffleAll={() => void handleShuffleAllFiltered()}
          collapsed={controlsCollapsed}
          selectionMode={mobileSelectionMode}
          onToggleSelectionMode={() => {
            setMobileSelectionMode((prev) => {
              if (prev) setSelectedIds([]);
              return !prev;
            });
          }}
          selectedCount={selectedIds.length}
          totalSelectableCount={result.filtered_count}
          onSelectAll={() => void toggleSelectAllFiltered()}
          onPlaySelected={
            onPlayTracks
              ? () => {
                  const ids = result.items
                    .filter((t) => selectedIdSet.has(t.id) && t.status !== "missing")
                    .map((t) => t.id);
                  if (ids.length > 0) onPlayTracks(ids, 0);
                  setSelectedIds([]);
                  setMobileSelectionMode(false);
                }
              : undefined
          }
          onEnqueueSelected={
            onEnqueueTracks
              ? () => {
                  const ids = result.items
                    .filter((t) => selectedIdSet.has(t.id) && t.status !== "missing")
                    .map((t) => t.id);
                  if (ids.length > 0) onEnqueueTracks(ids, "end");
                  setSelectedIds([]);
                  setMobileSelectionMode(false);
                }
              : undefined
          }
          onEditSelected={() => {
            const chosen = result.items.filter((t) => selectedIdSet.has(t.id));
            if (chosen.length > 0) setEditingTracks(chosen);
          }}
          onExportSelected={() => void handleExportSelected()}
          onOpenImportSelection={() => setImportSheetOpen(true)}
          onTrashSelected={
            onRequestTrashTracks
              ? () => {
                  const trashable = result.items.filter(
                    (t) => selectedIdSet.has(t.id) && t.status !== "missing",
                  );
                  if (trashable.length > 0) onRequestTrashTracks(trashable);
                }
              : undefined
          }
          onClearSelected={() => {
            setSelectedIds([]);
            setMobileSelectionMode(false);
          }}
        />
        </div>
      )}

      <div
        ref={scrollRegionRef}
        className="library-scroll-region"
        data-testid="library-scroll-region"
      >
        {errorMsg && (
          <div className="empty-panel" role="alert">
            <p>{errorMsg}</p>
            <button type="button" className="secondary-button" onClick={() => void reload()}>
              Tentar de novo
            </button>
          </div>
        )}

        {!errorMsg && displayedItems.length === 0 && !anyFilterActive && !loading && (
          <div className="empty-panel">
            <Library />
            <h2>Biblioteca vazia</h2>
            <p>{engineMode === "demo" ? "Dados de demonstração." : "Leitura local; nenhum arquivo foi alterado."}</p>
          </div>
        )}

        {!errorMsg && displayedItems.length === 0 && anyFilterActive && !loading && (
          <div
            className="empty-panel flex flex-col items-center text-center gap-3"
            data-testid="library-empty-filter-panel"
          >
            <Library />
            <h2>Nenhuma faixa com esses filtros.</h2>
            {activeChips.length > 0 && (
              <div
                className="flex flex-wrap items-center justify-center gap-2"
                aria-label="Filtros ativos sem resultados"
              >
                {activeChips.map((chip) => (
                  <button
                    key={chip.key}
                    type="button"
                    className="active-filter-chip min-h-[44px]"
                    aria-label={chip.ariaLabel}
                    onClick={chip.onRemove}
                  >
                    <span>{chip.label}</span>
                    <X size={14} aria-hidden="true" />
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className="secondary-button min-h-[44px]"
              onClick={clearAllFilters}
            >
              Limpar filtros
            </button>
          </div>
        )}

        {result.items.length > 0 && viewMode === "list" && isMobile && (
          <div
            data-testid="mobile-virtual-list"
            style={{
              height: rowVirtualizer.getTotalSize(),
              position: "relative",
              width: "100%",
            }}
          >
            {(() => {
              const virtualItems = rowVirtualizer.getVirtualItems();
              if (virtualItems.length === 0) {
                return result.items.slice(0, 15).map((track, idx) => (
                  <MobileTrackRow
                    key={track.id}
                    track={track}
                    offsetY={idx * 68}
                    isSelected={selectedIdSet.has(track.id)}
                    isCurrentTrack={Boolean(activeTrackId) && activeTrackId === track.id}
                    selectionMode={mobileSelectionMode || selectedIds.length > 0}
                    isScrolling={rowVirtualizer.isScrolling}
                    durationLabel={track.duration_sec > 0 ? formatTrackDuration(track.duration_sec) : "—"}
                    onPlay={handlePlaySingleTrack}
                    onToggleSelect={toggleSelectTrack}
                    onLongPressSelect={handleLongPressSelectTrack}
                    onOpenActions={handleOpenTrackActions}
                    onSwipeEnqueue={handleSwipeEnqueue}
                    entranceIndex={entranceActive && idx < 8 ? idx : undefined}
                  />
                ));
              }
              return virtualItems.map((vRow) => {
                const track = result.items[vRow.index];
                if (!track) return null;
                return (
                  <MobileTrackRow
                    key={track.id}
                    track={track}
                    offsetY={vRow.start}
                    isSelected={selectedIdSet.has(track.id)}
                    isCurrentTrack={Boolean(activeTrackId) && activeTrackId === track.id}
                    selectionMode={mobileSelectionMode || selectedIds.length > 0}
                    isScrolling={rowVirtualizer.isScrolling}
                    durationLabel={track.duration_sec > 0 ? formatTrackDuration(track.duration_sec) : "—"}
                    onPlay={handlePlaySingleTrack}
                    onToggleSelect={toggleSelectTrack}
                    onLongPressSelect={handleLongPressSelectTrack}
                    onOpenActions={handleOpenTrackActions}
                    onSwipeEnqueue={handleSwipeEnqueue}
                    entranceIndex={entranceActive && vRow.index < 8 ? vRow.index : undefined}
                  />
                );
              });
            })()}
          </div>
        )}

        {result.items.length > 0 && viewMode === "list" && !isMobile && (
          <div className="library-table-wrap">
            <div className="library-col-header">
              <label className="library-check-cell" title="Selecionar todas as filtradas">
                <input
                  type="checkbox"
                  aria-label="Selecionar todas as filtradas"
                  checked={allFilteredSelected}
                  onChange={toggleSelectAllFiltered}
                />
              </label>
              <span aria-hidden="true" />
              <span>Título</span>
              <span className="library-col-album">Álbum</span>
              <span className="library-col-year">Ano</span>
              <span className="library-col-duration text-right">Duração</span>
              <span className="library-col-tags text-right">Tags</span>
              <span aria-hidden="true" />
            </div>

            <div
              className="library-list"
              style={
                virtualListItems.length > 0
                  ? { position: "relative", height: rowVirtualizer.getTotalSize(), width: "100%" }
                  : { position: "relative", width: "100%" }
              }
            >
              {(() => {
                const renderDesktopRow = (track: Track, offsetY?: number, rowIndex?: number) => {
                  const isMissing = track.status === "missing";
                  const isSelected = selectedIdSet.has(track.id);
                  const isCurrentTrack = Boolean(activeTrackId) && activeTrackId === track.id;
                  const isIncomplete = !isMissing && !trackHasCompleteTags(track);
                  const missingFields = isIncomplete ? getMissingTagFields(track) : [];
                  const missingTooltip = formatMissingTagsTooltip(missingFields);
                  const fmt = (normalizeTrackFormat(track) ?? track.codec ?? "").toLowerCase();
                  const showFormatChip = !isMissing && !allSameFormat && Boolean(fmt) && fmt !== majorityFormat;
                  const hasRowEntrance = Boolean(
                    entranceActive && rowIndex !== undefined && rowIndex >= 0 && rowIndex < 8,
                  );
                  const entranceStyle = hasRowEntrance
                    ? ({ "--ex": "0px", "--ey": "12px", "--ed": `${90 + rowIndex! * 38}ms` } as CSSProperties)
                    : undefined;
                  const mobileMeta = [
                    track.artist || "Artista desconhecido",
                    track.album || "",
                    track.year ? String(track.year) : "",
                    track.duration_sec > 0 ? formatTrackDuration(track.duration_sec) : "",
                  ]
                    .filter(Boolean)
                    .join(" · ");

                  const article = (
                    <article
                      key={typeof offsetY === "number" ? undefined : track.id}
                      tabIndex={0}
                      className={`library-dense-row group ${isMissing ? "missing" : ""} ${isSelected ? "selected" : ""} ${isCurrentTrack ? "playing" : ""}${hasRowEntrance ? " enter-el" : ""}`}
                      style={entranceStyle}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" && !isMissing) {
                          e.preventDefault();
                          setEditingTracks([track]);
                        } else if (e.key === " ") {
                          e.preventDefault();
                          toggleSelectTrack(track.id);
                        }
                      }}
                    >
                      <label className="library-check-cell">
                        <input
                          type="checkbox"
                          aria-label={`Selecionar ${track.title}`}
                          checked={isSelected}
                          onChange={() => toggleSelectTrack(track.id)}
                        />
                      </label>

                      {!isMissing && onPlayTracks ? (
                        <button
                          type="button"
                          className="library-cover-40 library-cover-play-btn"
                          aria-label={`Tocar ${track.title}`}
                          title={`Tocar ${track.title}`}
                          onClick={() => onPlayTracks([track.id], 0)}
                        >
                          <DeferredCover
                            src={toCoverSizeUrl(track.coverRef, "thumb")}
                            alt=""
                            size={40}
                            isScrolling={rowVirtualizer.isScrolling}
                            className="h-full w-full rounded-[6px] border-0"
                            fallback={<Music2 size={16} className="text-text-muted" />}
                          />
                          <span className="library-cover-play-overlay" aria-hidden="true">
                            <Play size={14} fill="currentColor" />
                          </span>
                        </button>
                      ) : (
                        <div className="library-cover-40">
                          <DeferredCover
                            src={toCoverSizeUrl(track.coverRef, "thumb")}
                            alt=""
                            size={40}
                            isScrolling={rowVirtualizer.isScrolling}
                            className="h-full w-full rounded-[6px] border-0"
                            fallback={
                              isMissing ? (
                                <TriangleAlert size={16} className="text-warning" />
                              ) : (
                                <Music2 size={16} className="text-text-muted" />
                              )
                            }
                          />
                        </div>
                      )}

                      <div className="library-title-cell">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <strong
                            className={`library-track-title ${isCurrentTrack ? "text-accent" : ""}`}
                            title={track.title}
                          >
                            {track.title}
                          </strong>
                          {showFormatChip && <span className="format-tag">{fmt}</span>}
                        </div>
                        <span className="library-track-artist-desktop" title={track.artist || "Artista desconhecido"}>
                          {track.artist || "Artista desconhecido"}
                          {isCurrentTrack && <span className="text-accent font-medium"> · Tocando</span>}
                        </span>
                        <span className="library-track-meta-mobile">
                          {mobileMeta}
                          {isCurrentTrack && <span className="text-accent font-medium"> · Tocando</span>}
                        </span>
                        {isMissing && <span className="missing-label">Arquivo não encontrado</span>}
                      </div>

                      <span className="library-album-cell" title={track.album || undefined}>
                        {track.album || "—"}
                      </span>

                      <span className="library-year-cell">{track.year ?? "—"}</span>

                      <span className="library-duration-cell">
                        {track.duration_sec > 0 ? formatTrackDuration(track.duration_sec) : "—"}
                      </span>

                      <div className="library-tags-cell">
                        {!isMissing && isIncomplete && (
                          <div className="library-tags-pill-slot">
                            <button
                              type="button"
                              className="library-missing-pill"
                              title={missingTooltip || "Tags incompletas"}
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingTracks([track]);
                              }}
                            >
                              {missingFields.length || 1} faltando
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="library-actions-cell">
                        {isMissing ? (
                          <div className="missing-actions">
                            <button
                              type="button"
                              className="secondary-button min-h-[32px] px-2 text-[11px]"
                              onClick={() => onRedownloadMissing(track)}
                            >
                              Baixar de novo
                            </button>
                            <button
                              type="button"
                              className="secondary-button min-h-[32px] px-2 text-[11px]"
                              onClick={() => onRequestRemoveMissing(track)}
                            >
                              Remover do índice
                            </button>
                          </div>
                        ) : (
                          <>
                            {onPlayTracks && (
                              <button
                                type="button"
                                className={`library-play-icon-btn ${isCurrentTrack ? "playing" : ""}`}
                                aria-label="Tocar"
                                title="Tocar"
                                onClick={() => onPlayTracks([track.id], 0)}
                              >
                                <Play size={15} />
                              </button>
                            )}
                            {onEnqueueTracks && (
                              <button
                                type="button"
                                className="library-edit-icon-btn"
                                aria-label="Adicionar à fila"
                                title="Adicionar à fila"
                                onClick={() => onEnqueueTracks([track.id], "end")}
                              >
                                <ListPlus size={15} />
                              </button>
                            )}
                            <button
                              type="button"
                              className="library-edit-icon-btn"
                              aria-label="Editar"
                              title="Editar tags"
                              onClick={() => setEditingTracks([track])}
                            >
                              <Pencil size={15} />
                            </button>
                            <button
                              type="button"
                              className="library-edit-icon-btn"
                              aria-label="Alterar capa"
                              title="Alterar capa"
                              onClick={() => {
                                setSuggestedCover(null);
                                setCoverTrack(track);
                              }}
                            >
                              <ImageIcon size={15} />
                            </button>
                            <button
                              type="button"
                              className="library-edit-icon-btn"
                              aria-label="Mais ações"
                              title="Mais ações"
                              onClick={() => setActionTrack(track)}
                            >
                              <MoreVertical size={15} />
                            </button>
                            {onReplaceTrack && (
                              <button
                                type="button"
                                className="library-edit-icon-btn min-h-[44px] min-w-[44px]"
                                aria-label="Substituir"
                                title="Substituir faixa"
                                onClick={() => onReplaceTrack(track)}
                              >
                                <RefreshCw size={15} />
                              </button>
                            )}
                            {onRequestTrashTracks && (
                              <button
                                type="button"
                                className="library-edit-icon-btn"
                                aria-label="Apagar"
                                title="Mover para a lixeira"
                                onClick={() => onRequestTrashTracks([track])}
                              >
                                <Trash2 size={15} />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </article>
                  );

                  if (typeof offsetY === "number") {
                    return (
                      <div
                        key={track.id}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: "100%",
                          height: 56,
                          transform: `translateY(${offsetY}px)`,
                        }}
                      >
                        {article}
                      </div>
                    );
                  }
                  return article;
                };

                if (virtualListItems.length === 0) {
                  return result.items.slice(0, 15).map((track, idx) => renderDesktopRow(track, undefined, idx));
                }
                return virtualListItems.map((vRow) => {
                  const track = result.items[vRow.index];
                  return track ? renderDesktopRow(track, vRow.start, vRow.index) : null;
                });
              })()}
            </div>
          </div>
        )}

        {displayedItems.length > 0 && viewMode === "albums" && isMobile && (
          <MobileAlbumsView
            tracks={displayedItems}
            activeTrackId={activeTrackId}
            scrollElementRef={scrollRegionRef}
            selectionMode={mobileSelectionMode}
            selectedTrackIds={selectedIds}
            onSelectTrackIds={setSelectedIds}
            onPlayTracks={onPlayTracks}
            onEnqueueTracks={onEnqueueTracks}
            onOpenActions={handleOpenTrackActions}
            onEditTracks={(ts) => setEditingTracks(ts)}
            onTracksUpdated={onTracksLoaded}
            onRefreshLibrary={() => void reload()}
            onDownloadMissingTracks={onDownloadMissingTracks}
          />
        )}

        {displayedItems.length > 0 && viewMode === "albums" && !isMobile && (
          <LibraryAlbumsView
            tracks={displayedItems}
            selectedIds={selectedIds}
            activeTrackId={activeTrackId}
            scrollElementRef={scrollRegionRef}
            onNearEnd={loadMore}
            onToggleSelectTrack={toggleSelectTrack}
            onEditTracks={setEditingTracks}
            onRequestTrashTracks={onRequestTrashTracks}
            onReplaceTrack={onReplaceTrack}
            onPlayTracks={onPlayTracks}
            onEnqueueTracks={onEnqueueTracks}
          />
        )}

        {displayedItems.length > 0 && viewMode === "artists" && (
          <MobileArtistsView
            tracks={displayedItems}
            activeTrackId={activeTrackId}
            scrollElementRef={scrollRegionRef}
            onPlayTracks={onPlayTracks}
            onEnqueueTracks={onEnqueueTracks}
            onOpenActions={handleOpenTrackActions}
            onEditTracks={setEditingTracks}
            onRequestTrashTracks={onRequestTrashTracks}
          />
        )}

        {result.items.length > 0 && viewMode === "grid" && (
          <LibraryGridView
            tracks={result.items}
            totalCount={result.total_count}
            columns={gridColumns}
            selectedIds={selectedIds}
            activeTrackId={activeTrackId}
            scrollElementRef={scrollRegionRef}
            onNearEnd={loadMore}
            onToggleSelectTrack={toggleSelectTrack}
            onEditTracks={setEditingTracks}
            onPlayTracks={onPlayTracks}
            onNavigateNewDownload={onNavigateNewDownload}
          />
        )}

        {result.items.length > 0 && hasMore && (
          <div className="library-load-more">
            <button
              type="button"
              className="secondary-button"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              {loadingMore ? "Carregando..." : "Carregar mais"}
            </button>
          </div>
        )}
      </div>

      {editingTracks && editingTracks.length > 0 && (
        <TrackTagEditorDrawer
          tracks={editingTracks}
          section={isMobile && editingTracks.length === 1 ? "info" : "all"}
          suggestMetadata={suggestMetadata}
          suggestMusicBrainzMetadata={suggestMusicBrainzMetadata}
          onClose={() => setEditingTracks(null)}
          onSaveSingle={onSaveTrackTags}
          onUndoSingle={onUndoTrackTags}
          onOpenSuggestedCover={(url, label) => {
            const target = editingTracks[0];
            setEditingTracks(null);
            if (target) {
              setSuggestedCover({ url, label });
              setCoverTrack(target);
            }
          }}
          onRequestBulkConfirm={(plan, targetTracks) => {
            setEditingTracks(null);
            onRequestBulkEditPlan(plan, targetTracks);
          }}
        />
      )}

      {isMobile && (
        <>
          <MobileSheet
            open={popoverOpen}
            onClose={() => setPopoverOpen(false)}
            title="Filtros"
            subtitle="Refine as faixas exibidas na biblioteca"
          >
            {activeChips.length > 0 && (
              <div
                className="flex flex-wrap items-center gap-1.5 border-b border-border px-4 py-2.5"
                aria-label="Filtros ativos"
              >
                {activeChips.map((chip) => (
                  <button
                    key={chip.key}
                    type="button"
                    aria-label={chip.ariaLabel}
                    onClick={chip.onRemove}
                    className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-accent bg-surface-raised px-2.5 text-[11.5px] font-medium text-text"
                  >
                    <span>{chip.label}</span>
                    <X size={12} aria-hidden="true" />
                  </button>
                ))}
              </div>
            )}
            <div className="popover-body px-4 py-3">{filterSectionsContent}</div>
            <div className="sticky bottom-0 z-10 flex items-center justify-end gap-2 border-t border-border bg-surface px-4 py-3">
              <button
                type="button"
                className="secondary-button min-h-[44px] px-4"
                onClick={clearAllFilters}
                disabled={!anyFilterActive}
              >
                Limpar filtros
              </button>
              <button
                type="button"
                className="primary-button min-h-[44px] px-4"
                onClick={() => setPopoverOpen(false)}
              >
                Aplicar ({result.filtered_count})
              </button>
            </div>
          </MobileSheet>

          <MobileSheet
            open={sortSheetOpen}
            onClose={() => setSortSheetOpen(false)}
            title="Ordenar por"
          >
            <div className="flex flex-col divide-y divide-border px-2 pb-2">
              {SORT_OPTIONS.map((opt) => {
                const active = opt.sort === filters.sort && opt.order === filters.order;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    className={`flex min-h-[48px] w-full items-center justify-between px-3 text-left text-[14px] ${
                      active ? "font-semibold text-accent" : "text-text"
                    }`}
                    onClick={() => {
                      setFilters((prev) => ({ ...prev, sort: opt.sort, order: opt.order }));
                      setSortSheetOpen(false);
                    }}
                  >
                    <span>{opt.label}</span>
                    {active && <Check size={16} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          </MobileSheet>
        </>
      )}

      <TrackActionMenuSheet
        track={actionTrack}
        isFavorite={Boolean(actionTrack && isFavorite(actionTrack.id))}
        onClose={() => setActionTrack(null)}
        onEnqueueTracks={onEnqueueTracks}
        onToggleFavorite={toggleFavorite}
        onEditTags={(target) => setEditingTracks([target])}
        onEditClassification={(target) => setClassificationTrack(target)}
        onNormalize={(target) => setNormalizeTrack(target)}
        onChangeCover={(target) => {
          setSuggestedCover(null);
          setCoverTrack(target);
        }}
        onReplaceTrack={onReplaceTrack}
        onRequestRemoveMissing={onRequestRemoveMissing}
        onRequestTrashTracks={onRequestTrashTracks}
      />

      <TrackNormalizeSheet
        track={normalizeTrack}
        onClose={() => setNormalizeTrack(null)}
        onApply={async (trackId, patch) => {
          await onSaveTrackTags(trackId, patch);
        }}
      />

      <TrackClassificationSheet
        track={classificationTrack}
        existingGenres={(() => {
          const counts = new Map<string, { label: string; count: number }>();
          const bump = (raw: string | null | undefined, amount = 1) => {
            const clean = (raw ?? "").trim();
            if (!clean) return;
            const key = clean.toLowerCase();
            const cur = counts.get(key);
            if (cur) cur.count += amount;
            else counts.set(key, { label: clean, count: amount });
          };
          for (const opt of result.facets.genres ?? []) bump(opt.value, opt.count || 1);
          for (const item of result.items) bump(item.genre, 1);
          return Array.from(counts.values())
            .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "pt-BR"))
            .map((x) => x.label);
        })()}
        existingLabels={(() => {
          const counts = new Map<string, { label: string; count: number }>();
          const bump = (raw: string | null | undefined, amount = 1) => {
            const clean = (raw ?? "").trim();
            if (!clean) return;
            const key = clean.toLowerCase();
            const cur = counts.get(key);
            if (cur) cur.count += amount;
            else counts.set(key, { label: clean, count: amount });
          };
          for (const opt of result.facets.labels ?? []) bump(opt.value, opt.count || 1);
          for (const item of result.items) {
            for (const lbl of item.labels ?? []) bump(lbl, 1);
          }
          return Array.from(counts.values())
            .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "pt-BR"))
            .map((x) => x.label);
        })()}
        onClose={() => setClassificationTrack(null)}
        onSave={async (trackId, patch) => {
          await onSaveTrackTags(trackId, patch);
        }}
      />

      <TrackCoverSheet
        track={coverTrack}
        suggestedCoverUrl={suggestedCover?.url ?? null}
        suggestedCoverLabel={suggestedCover?.label ?? null}
        onClose={() => {
          setCoverTrack(null);
          setSuggestedCover(null);
        }}
      />

      <ImportSelectionSheet
        open={importSheetOpen}
        onClose={() => setImportSheetOpen(false)}
        existingTracks={result.items}
        onSearchTrack={onImportSearchTrack}
        onStartDownload={onImportStartDownload}
      />
    </div>
  );
}

export const LibraryView = memo(LibraryViewImpl);
