import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_LIBRARY_FILTERS,
  countActiveLibraryFilterGroups,
  getMissingTagFields,
  hasActiveLibraryFilters,
  normalizeLibraryText,
  type BulkEditPlan,
  type LibraryAddedPreset,
  type LibraryFacets,
  type LibraryFilters,
  type LibraryFormat,
  type LibraryQueryResult,
  type LibrarySortKey,
  type LibrarySortOrder,
  type LibraryStatusFilter,
  type MetadataSuggestField,
  type Track,
  type TrackTagsPatch,
} from "@udeck/contracts";
import {
  ArrowUpDown,
  Library,
  Music2,
  Pencil,
  SlidersHorizontal,
  TriangleAlert,
  X,
} from "lucide-react";
import { TrackTagEditorDrawer } from "./TrackTagEditorDrawer";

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

export interface LibraryViewProps {
  engineMode: "demo" | "local";
  refreshSignal: number;
  queryLibrary: (
    filters?: Partial<LibraryFilters>,
    options?: { cursor?: string | null; limit?: number; signal?: AbortSignal }
  ) => Promise<LibraryQueryResult>;
  suggestMetadata: (field: MetadataSuggestField, query: string) => Promise<string[]>;
  onSaveTrackTags: (trackId: string, patch: TrackTagsPatch) => Promise<void>;
  onRequestBulkEditPlan: (plan: BulkEditPlan, tracks: Track[]) => void;
  onRedownloadMissing: (track: Track) => void;
  onRequestRemoveMissing: (track: Track) => void;
  onTracksLoaded?: (tracks: Track[]) => void;
}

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
  statuses: STATUS_OPTIONS.map((o) => ({ value: o.value, count: 0 })),
};

export function LibraryView({
  engineMode,
  refreshSignal,
  queryLibrary,
  suggestMetadata,
  onSaveTrackTags,
  onRequestBulkEditPlan,
  onRedownloadMissing,
  onRequestRemoveMissing,
  onTracksLoaded,
}: LibraryViewProps) {
  const [filters, setFilters] = useState<LibraryFilters>(() => loadPersistedLibraryFilters());
  const [searchDraft, setSearchDraft] = useState<string>(() => loadPersistedLibraryFilters().q);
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
  const [popoverOpen, setPopoverOpen] = useState<boolean>(false);
  const [artistQuery, setArtistQuery] = useState<string>("");
  const [albumQuery, setAlbumQuery] = useState<string>("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingTracks, setEditingTracks] = useState<Track[] | null>(null);

  const filterButtonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const requestIdRef = useRef<number>(0);
  const abortRef = useRef<AbortController | null>(null);
  const queryLibraryRef = useRef(queryLibrary);
  const onTracksLoadedRef = useRef(onTracksLoaded);
  queryLibraryRef.current = queryLibrary;
  onTracksLoadedRef.current = onTracksLoaded;

  // Persist filters on every change.
  useEffect(() => {
    savePersistedLibraryFilters(filters);
  }, [filters]);

  // Debounce text search ~200ms into filters.q.
  useEffect(() => {
    if (searchDraft === filters.q) return;
    const timer = window.setTimeout(() => {
      setFilters((prev) => (prev.q === searchDraft ? prev : { ...prev, q: searchDraft }));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [searchDraft, filters.q]);

  const fetchLibrary = useCallback(
    async (activeFilters: LibraryFilters, cursor: string | null = null, append = false) => {
      if (!append) {
        abortRef.current?.abort();
      }
      const controller = new AbortController();
      if (!append) {
        abortRef.current = controller;
      }
      const reqId = ++requestIdRef.current;
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setErrorMsg(null);
      try {
        const res = await queryLibraryRef.current(activeFilters, {
          cursor,
          limit: 100,
          signal: controller.signal,
        });
        if (controller.signal.aborted || reqId !== requestIdRef.current) return;
        setResult((prev) => {
          const items = append ? [...prev.items, ...res.items] : res.items;
          onTracksLoadedRef.current?.(items);
          return { ...res, items };
        });
      } catch (err) {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
          return;
        }
        if (reqId !== requestIdRef.current) return;
        setErrorMsg(err instanceof Error ? err.message : "Não foi possível carregar a biblioteca.");
      } finally {
        if (reqId === requestIdRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    void fetchLibrary(filters, null, false);
    return () => {
      abortRef.current?.abort();
    };
  }, [filters, refreshSignal, fetchLibrary]);

  // Close popover on Escape (returning focus to Filtros button) or outside click.
  useEffect(() => {
    if (!popoverOpen) return;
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
  }, [popoverOpen]);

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

  const toggleSelectTrack = (trackId: string) => {
    setSelectedIds((prev) =>
      prev.includes(trackId) ? prev.filter((id) => id !== trackId) : [...prev, trackId]
    );
  };

  const allFilteredSelected =
    result.items.length > 0 && result.items.every((t) => selectedIds.includes(t.id));

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      const visibleSet = new Set(result.items.map((t) => t.id));
      setSelectedIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      const merged = new Set([...selectedIds, ...result.items.map((t) => t.id)]);
      setSelectedIds([...merged]);
    }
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

  return (
    <div className="library-view">
      <div className="library-toolbar-wrap">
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

            <div className="popover-body">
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
                        className={`filter-chip ${selected ? "selected" : ""}`}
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
                        className={`filter-chip ${selected ? "selected" : ""}`}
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
                    <input
                      type="number"
                      min={0}
                      placeholder="0"
                      value={filters.durationMin ?? ""}
                      onChange={(e) => {
                        const val = e.target.value.trim();
                        setFilters((prev) => ({
                          ...prev,
                          durationMin: val === "" ? null : Math.max(0, Number.parseInt(val, 10) || 0),
                        }));
                      }}
                    />
                  </label>
                  <label>
                    <span>Máximo (s)</span>
                    <input
                      type="number"
                      min={0}
                      placeholder="Sem limite"
                      value={filters.durationMax ?? ""}
                      onChange={(e) => {
                        const val = e.target.value.trim();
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
                <input
                  type="search"
                  className="facet-search-input"
                  value={artistQuery}
                  onChange={(e) => setArtistQuery(e.target.value)}
                  placeholder="Filtrar artistas..."
                  aria-label="Filtrar artistas"
                />
                <div className="facet-checkbox-list">
                  {filteredArtistOptions.length === 0 ? (
                    <span className="facet-empty">Nenhum artista disponível</span>
                  ) : (
                    filteredArtistOptions.map((opt) => (
                      <label key={opt.value} className="facet-checkbox-row">
                        <input
                          type="checkbox"
                          checked={filters.artists.includes(opt.value)}
                          onChange={() => toggleArtist(opt.value)}
                        />
                        <span className="facet-label">{opt.value}</span>
                        <span className="facet-count">{opt.count}</span>
                      </label>
                    ))
                  )}
                </div>
              </section>

              <section className="filter-section">
                <span className="filter-section-title">Álbum</span>
                <input
                  type="search"
                  className="facet-search-input"
                  value={albumQuery}
                  onChange={(e) => setAlbumQuery(e.target.value)}
                  placeholder="Filtrar álbuns..."
                  aria-label="Filtrar álbuns"
                />
                <div className="facet-checkbox-list">
                  {filteredAlbumOptions.length === 0 ? (
                    <span className="facet-empty">Nenhum álbum disponível</span>
                  ) : (
                    filteredAlbumOptions.map((opt) => (
                      <label key={opt.value} className="facet-checkbox-row">
                        <input
                          type="checkbox"
                          checked={filters.albums.includes(opt.value)}
                          onChange={() => toggleAlbum(opt.value)}
                        />
                        <span className="facet-label">{opt.value}</span>
                        <span className="facet-count">{opt.count}</span>
                      </label>
                    ))
                  )}
                </div>
              </section>

              <section className="filter-section">
                <span className="filter-section-title">Gênero</span>
                <div className="facet-checkbox-list">
                  {(result.facets.genres ?? []).length === 0 ? (
                    <span className="facet-empty">Nenhum gênero disponível</span>
                  ) : (
                    (result.facets.genres ?? []).map((opt) => (
                      <label key={opt.value} className="facet-checkbox-row">
                        <input
                          type="checkbox"
                          checked={filters.genres.includes(opt.value)}
                          onChange={() => toggleGenre(opt.value)}
                        />
                        <span className="facet-label">{opt.value}</span>
                        <span className="facet-count">{opt.count}</span>
                      </label>
                    ))
                  )}
                </div>
              </section>

              <section className="filter-section">
                <span className="filter-section-title">Ano</span>
                <div className="filter-range-row">
                  <label>
                    <span>Mínimo</span>
                    <input
                      type="number"
                      min={1900}
                      placeholder="1900"
                      aria-label="Ano mínimo"
                      value={filters.yearMin ?? ""}
                      onChange={(e) => {
                        const val = e.target.value.trim();
                        setFilters((prev) => ({
                          ...prev,
                          yearMin: val === "" ? null : Number.parseInt(val, 10) || null,
                        }));
                      }}
                    />
                  </label>
                  <label>
                    <span>Máximo</span>
                    <input
                      type="number"
                      min={1900}
                      placeholder="Atual"
                      aria-label="Ano máximo"
                      value={filters.yearMax ?? ""}
                      onChange={(e) => {
                        const val = e.target.value.trim();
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
                <span className="filter-section-title">Etiquetas</span>
                <div className="facet-checkbox-list">
                  {(result.facets.labels ?? []).length === 0 ? (
                    <span className="facet-empty">Nenhuma etiqueta disponível</span>
                  ) : (
                    (result.facets.labels ?? []).map((opt) => (
                      <label key={opt.value} className="facet-checkbox-row">
                        <input
                          type="checkbox"
                          checked={filters.labels.includes(opt.value)}
                          onChange={() => toggleLabel(opt.value)}
                        />
                        <span className="facet-label">{opt.value}</span>
                        <span className="facet-count">{opt.count}</span>
                      </label>
                    ))
                  )}
                </div>
              </section>
            </div>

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

      <div className="library-counter-row" aria-live="polite" aria-busy={loading}>
        <div className="flex flex-wrap items-center gap-3">
          <strong>
            {totalLabel}
            {durationLabel ? ` · ${durationLabel}` : ""}
          </strong>
          {result.items.length > 0 && (
            <label className="inline-flex items-center gap-2 text-[12px] text-text-muted cursor-pointer min-h-[44px]">
              <input
                type="checkbox"
                checked={allFilteredSelected}
                onChange={toggleSelectAllFiltered}
              />
              <span>Selecionar todas as filtradas</span>
            </label>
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
        <span>
          {engineMode === "demo" ? "Dados de demonstração." : "Leitura local; nenhum arquivo foi alterado."}
        </span>
      </div>

      {selectedIds.length > 0 && (
        <div className="library-bulk-bar" role="region" aria-label="Ações em lote">
          <strong className="text-[13px] text-text">{selectedIds.length} selecionadas</strong>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="primary-button min-h-[44px] px-4 text-[13px]"
              onClick={() => {
                const chosen = result.items.filter((t) => selectedIds.includes(t.id));
                if (chosen.length > 0) setEditingTracks(chosen);
              }}
            >
              Editar selecionadas
            </button>
            <button
              type="button"
              className="secondary-button min-h-[44px] px-3 text-[13px]"
              onClick={() => setSelectedIds([])}
            >
              Limpar seleção
            </button>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="empty-panel" role="alert">
          <p>{errorMsg}</p>
          <button type="button" className="secondary-button" onClick={() => void fetchLibrary(filters, null, false)}>
            Tentar de novo
          </button>
        </div>
      )}

      {!errorMsg && result.items.length === 0 && !anyFilterActive && !loading && (
        <div className="empty-panel">
          <Library />
          <h2>Biblioteca vazia</h2>
          <p>{engineMode === "demo" ? "Dados de demonstração." : "Leitura local; nenhum arquivo foi alterado."}</p>
        </div>
      )}

      {!errorMsg && result.items.length === 0 && anyFilterActive && !loading && (
        <div className="empty-panel">
          <Library />
          <h2>Nenhuma faixa com esses filtros.</h2>
          <button type="button" className="secondary-button" onClick={clearAllFilters}>
            Limpar filtros
          </button>
        </div>
      )}

      {result.items.length > 0 && (
        <div className="library-list">
          {result.items.map((track) => {
            const isMissing = track.status === "missing";
            const isSelected = selectedIds.includes(track.id);
            const missingFields = filters.status === "incomplete_tags" ? getMissingTagFields(track) : [];
            return (
              <article className={`library-row ${isMissing ? "missing" : ""}`} key={track.id}>
                <label className="inline-grid place-items-center min-w-[44px] min-h-[44px] cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    aria-label={`Selecionar ${track.title}`}
                    checked={isSelected}
                    onChange={() => toggleSelectTrack(track.id)}
                  />
                </label>
                <div className="cover small">
                  {isMissing ? <TriangleAlert size={16} className="missing-icon" /> : <Music2 />}
                </div>
                <div className="library-row-copy">
                  <strong>{track.title}</strong>
                  <span>
                    {track.artist || "Artista desconhecido"}
                    {track.album ? ` · ${track.album}` : ""}
                    {track.genre ? ` · ${track.genre}` : ""}
                    {track.year ? ` · ${track.year}` : ""}
                    {track.duration_sec > 0 ? ` · ${formatTrackDuration(track.duration_sec)}` : ""}
                  </span>
                  {(track.labels?.length ?? 0) > 0 && (
                    <div className="flex flex-wrap gap-1 mt-0.5">
                      {(track.labels ?? []).map((lbl) => (
                        <span key={lbl} className="text-[11px] px-2 py-0.5 rounded-full border border-border bg-bg text-text-muted">
                          {lbl}
                        </span>
                      ))}
                    </div>
                  )}
                  {missingFields.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-0.5" aria-label={`Campos ausentes em ${track.title}`}>
                      {missingFields.map((field) => (
                        <span key={field} className="text-[11px] px-2 py-0.5 rounded-full border border-warning text-warning">
                          Falta: {field}
                        </span>
                      ))}
                    </div>
                  )}
                  {isMissing && <span className="missing-label">Arquivo não encontrado</span>}
                </div>
                {isMissing ? (
                  <div className="missing-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => onRedownloadMissing(track)}
                    >
                      Baixar de novo
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => onRequestRemoveMissing(track)}
                    >
                      Remover do índice
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="format-tag">{track.codec}</span>
                    <button
                      type="button"
                      className="secondary-button min-h-[44px] px-3 inline-flex items-center gap-1.5 text-[12px]"
                      aria-label={`Editar ${track.title}`}
                      onClick={() => setEditingTracks([track])}
                    >
                      <Pencil size={14} />
                      <span>Editar</span>
                    </button>
                  </div>
                )}
              </article>
            );
          })}
          {result.next_cursor && (
            <div className="library-load-more">
              <button
                type="button"
                className="secondary-button"
                disabled={loadingMore}
                onClick={() => void fetchLibrary(filters, result.next_cursor, true)}
              >
                {loadingMore ? "Carregando..." : "Carregar mais"}
              </button>
            </div>
          )}
        </div>
      )}

      {editingTracks && editingTracks.length > 0 && (
        <TrackTagEditorDrawer
          tracks={editingTracks}
          suggestMetadata={suggestMetadata}
          onClose={() => setEditingTracks(null)}
          onSaveSingle={onSaveTrackTags}
          onRequestBulkConfirm={(plan, targetTracks) => {
            setEditingTracks(null);
            onRequestBulkEditPlan(plan, targetTracks);
          }}
        />
      )}
    </div>
  );
}
