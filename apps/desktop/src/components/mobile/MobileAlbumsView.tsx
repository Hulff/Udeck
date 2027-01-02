import { memo, useMemo, useRef, useState, type RefObject } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { AlbumCandidate, Track } from "@udeck/contracts";
import { ArrowLeft, Check, CheckSquare, Disc3, ImageIcon, ListPlus, Loader2, MoreVertical, Pencil, Play, Search, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { formatScorePercent } from "../../lib/score";
import { groupTracksByAlbum, type AlbumGroup } from "../../lib/libraryViews";
import { bumpCoverVersion, formatClock, toCoverSizeUrl } from "../../lib/media";
import { notify } from "../../lib/notify";
import { isTauriRuntime, tauriInvoke } from "../../lib/tauriBridge";
import { CoverImage } from "../CoverImage";
import { ClearableInput } from "../ui/ClearableInput";
import { CoverSearchPanel } from "./CoverSearchPanel";
import { MobileSheet } from "./MobileSheet";

interface AlbumAnalysisTrackResult {
  position: number;
  title: string;
  artist: string;
  duration_sec?: number | null;
  recording_id?: string | null;
  status: "in_library" | "possible_duplicate" | "missing";
  matched_track_id?: string | null;
  matched_title?: string | null;
  reason?: string | null;
}

interface AlbumAnalysisResultState {
  release_group_id: string;
  release_id: string;
  title: string;
  artist: string;
  have_count: number;
  total_count: number;
  missing_count: number;
  possible_duplicate_count: number;
  editions: Array<{ release_id: string; title: string; date?: string; country?: string; track_count?: number }>;
  tracks: AlbumAnalysisTrackResult[];
}

type MbAlbumCandidate = AlbumCandidate & { release_group_id?: string; id?: string };

function getCandidateReleaseGroupId(cand: MbAlbumCandidate): string {
  return (cand.release_group_id || cand.id || "").trim();
}

export interface MobileAlbumsViewProps {
  tracks: Track[];
  activeTrackId?: string | null;
  scrollElementRef?: RefObject<HTMLDivElement | null>;
  selectionMode?: boolean;
  selectedTrackIds?: string[];
  onSelectTrackIds?: (trackIds: string[]) => void;
  onPlayTracks?: (trackIds: string[], startIndex?: number) => void;
  onEnqueueTracks?: (trackIds: string[], mode: "end" | "next") => void;
  onOpenActions: (track: Track) => void;
  onEditTracks?: (tracks: Track[]) => void;
  onTracksUpdated?: (tracks: Track[]) => void;
  onRefreshLibrary?: () => void;
  onDownloadMissingTracks?: (candidate: AlbumCandidate, releaseId: string | null, missingPositions: number[]) => void;
}

export const MobileAlbumsView = memo(function MobileAlbumsView({
  tracks,
  activeTrackId,
  scrollElementRef,
  selectionMode = false,
  selectedTrackIds = [],
  onSelectTrackIds,
  onPlayTracks,
  onEnqueueTracks,
  onOpenActions,
  onEditTracks,
  onTracksUpdated,
  onRefreshLibrary,
  onDownloadMissingTracks,
}: MobileAlbumsViewProps) {
  const groups = useMemo(() => groupTracksByAlbum(tracks), [tracks]);
  const [openAlbumKey, setOpenAlbumKey] = useState<string | null>(null);
  const [sheetView, setSheetView] = useState<"main" | "edit" | "musicbrainz" | "analyze" | "cover-search">("main");
  const [sheetSelectionMode, setSheetSelectionMode] = useState(false);
  const [sheetSelectedIds, setSheetSelectedIds] = useState<string[]>([]);
  const [editAlbumTitle, setEditAlbumTitle] = useState("");
  const [editAlbumArtist, setEditAlbumArtist] = useState("");
  const [editAlbumYear, setEditAlbumYear] = useState("");
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [mbBusy, setMbBusy] = useState(false);
  const [mbError, setMbError] = useState<string | null>(null);
  const [analysisResult, setAnalysisResult] = useState<AlbumAnalysisResultState | null>(null);
  const [mbCandidates, setMbCandidates] = useState<MbAlbumCandidate[]>([]);
  const [mbSelectedCand, setMbSelectedCand] = useState<MbAlbumCandidate | null>(null);
  const [mbQueryAlbum, setMbQueryAlbum] = useState("");
  const [mbQueryArtist, setMbQueryArtist] = useState("");
  const longPressTimerRef = useRef<number | null>(null);
  const didLongPressRef = useRef(false);
  const closedAtRef = useRef(0);

  const selectedSet = useMemo(() => new Set(selectedTrackIds), [selectedTrackIds]);
  const sheetSelectedSet = useMemo(() => new Set(sheetSelectedIds), [sheetSelectedIds]);
  const isGridSelecting = selectionMode || selectedTrackIds.length > 0;

  const activeAlbum: AlbumGroup | null = useMemo(
    () => (openAlbumKey ? groups.find((g) => g.key === openAlbumKey) ?? null : null),
    [groups, openAlbumKey],
  );

  const albumRowCount = Math.ceil(groups.length / 2);
  const albumGridVirtualizer = useVirtualizer({
    count: albumRowCount,
    getScrollElement: () => scrollElementRef?.current ?? null,
    estimateSize: () => 260,
    overscan: 4,
    initialRect: { width: 390, height: 800 },
    observeElementRect: (instance, cb) => {
      const el = instance.scrollElement;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      cb({
        width: rect.width > 0 ? rect.width : 390,
        height: rect.height > 0 ? rect.height : 800,
      });
      if (typeof ResizeObserver === "undefined") return;
      const ro = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          cb({ width, height });
        }
      });
      ro.observe(el);
      return () => ro.disconnect();
    },
  });

  if (groups.length === 0) return null;

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const toggleAlbumSelection = (group: AlbumGroup) => {
    if (!onSelectTrackIds) return;
    const groupIds = group.tracks.map((t) => t.id);
    const allSelected = groupIds.every((id) => selectedSet.has(id));
    if (allSelected) {
      const groupSet = new Set(groupIds);
      onSelectTrackIds(selectedTrackIds.filter((id) => !groupSet.has(id)));
    } else {
      const merged = new Set([...selectedTrackIds, ...groupIds]);
      onSelectTrackIds(Array.from(merged));
    }
  };

  const toggleSheetTrack = (trackId: string) => {
    setSheetSelectedIds((prev) =>
      prev.includes(trackId) ? prev.filter((id) => id !== trackId) : [...prev, trackId],
    );
  };

  const closeAlbumSheet = () => {
    closedAtRef.current = Date.now();
    setOpenAlbumKey(null);
    setSheetView("main");
    setSheetSelectionMode(false);
    setSheetSelectedIds([]);
    setEditError(null);
    setEditSaving(false);
    setMbError(null);
    setMbCandidates([]);
    setMbSelectedCand(null);
    setAnalysisResult(null);
    setMbQueryAlbum("");
    setMbQueryArtist("");
  };

  const openEditSubView = (album: AlbumGroup) => {
    setEditAlbumTitle(album.isNoAlbum ? "" : album.title);
    setEditAlbumArtist(
      album.artist && album.artist !== "Vários artistas" && album.artist !== "Artista desconhecido"
        ? album.artist
        : "",
    );
    setEditAlbumYear(album.year ? String(album.year) : "");
    setEditError(null);
    setSheetView("edit");
  };

  const saveAlbumEdit = async (album: AlbumGroup) => {
    if (!isTauriRuntime()) {
      setEditError("Edição de tags disponível apenas no app.");
      return;
    }
    const cleanAlbum = editAlbumTitle.trim();
    const cleanArtist = editAlbumArtist.trim();
    const parsedYear = editAlbumYear.trim() ? Number.parseInt(editAlbumYear.trim(), 10) : null;
    if (parsedYear !== null && (!Number.isInteger(parsedYear) || parsedYear < 1900 || parsedYear > 2100)) {
      setEditError("Ano inválido (use 1900–2100).");
      return;
    }
    setEditSaving(true);
    setEditError(null);
    try {
      const updatedTracks: Track[] = [];
      for (const tr of album.tracks) {
        const patch: Record<string, unknown> = {};
        if (cleanAlbum) patch.album = cleanAlbum;
        if (cleanArtist) patch.albumArtist = cleanArtist;
        if (parsedYear !== null) patch.year = parsedYear;
        const updated = await tauriInvoke<Track | null>("track_update_tags", { trackId: tr.id, patch });
        if (updated && typeof updated === "object" && "id" in updated) {
          updatedTracks.push(updated);
        } else {
          updatedTracks.push({
            ...tr,
            ...(cleanAlbum ? { album: cleanAlbum } : {}),
            ...(cleanArtist ? { album_artist: cleanArtist } : {}),
            ...(parsedYear !== null ? { year: parsedYear } : {}),
          });
        }
      }
      bumpCoverVersion(album.tracks.map((t) => t.id));
      onTracksUpdated?.(updatedTracks);
      notify.success({
        title: "Álbum atualizado",
        description: `${album.tracks.length} faixa(s) atualizada(s).`,
      });
      setSheetView("main");
      onRefreshLibrary?.();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Erro ao salvar alterações do álbum.");
    } finally {
      setEditSaving(false);
    }
  };

  const executeAlbumSearch = async (albumTerm: string, artistTerm: string) => {
    setSheetView("musicbrainz");
    if (!isTauriRuntime()) {
      setMbError("Busca do MusicBrainz disponível apenas no app.");
      return;
    }
    const cleanAlbum = albumTerm.trim();
    if (!cleanAlbum) {
      setMbError("Informe o nome do álbum para buscar.");
      return;
    }
    setMbBusy(true);
    setMbError(null);
    setMbCandidates([]);
    setMbSelectedCand(null);
    setAnalysisResult(null);
    try {
      const cleanArtist = artistTerm.trim();
      const results = await tauriInvoke<MbAlbumCandidate[]>("albums_search", {
        album: cleanAlbum,
        artist: cleanArtist || null,
        limit: 12,
      });
      setMbCandidates(Array.isArray(results) ? results : []);
      if (!results || results.length === 0) {
        setMbError("Nenhum álbum correspondente encontrado no MusicBrainz.");
      }
    } catch (err) {
      setMbError(err instanceof Error ? err.message : "Erro ao buscar álbum no MusicBrainz.");
    } finally {
      setMbBusy(false);
    }
  };

  const runAlbumSearch = async (album: AlbumGroup) => {
    const initialArtist =
      album.artist && album.artist !== "Vários artistas" && album.artist !== "Artista desconhecido"
        ? album.artist
        : "";
    setMbQueryAlbum(album.title);
    setMbQueryArtist(initialArtist);
    await executeAlbumSearch(album.title, initialArtist);
  };

  const loadCandidateTracks = async (cand: MbAlbumCandidate, releaseId?: string | null) => {
    const rgId = getCandidateReleaseGroupId(cand);
    if (!rgId) {
      setMbError("Álbum sem releaseGroupId válido.");
      return;
    }
    setMbBusy(true);
    setMbError(null);
    setMbSelectedCand(cand);
    setAnalysisResult(null);
    setSheetView("analyze");
    try {
      const result = await tauriInvoke<AlbumAnalysisResultState>("analyze_library_album", {
        releaseGroupId: rgId,
        releaseId: releaseId ?? null,
      });
      setAnalysisResult(result ?? null);
    } catch (err) {
      setMbError(err instanceof Error ? err.message : "Erro ao analisar álbum no MusicBrainz.");
    } finally {
      setMbBusy(false);
    }
  };

  const renderAlbumCard = (group: AlbumGroup) => {
    const countLabel = `${group.tracks.length} ${group.tracks.length === 1 ? "faixa" : "faixas"}`;
    const isPlayingAlbum = Boolean(
      activeTrackId && group.tracks.some((t) => t.id === activeTrackId),
    );
    const allSelected =
      group.tracks.length > 0 && group.tracks.every((t) => selectedSet.has(t.id));
    return (
      <button
        key={group.key}
        type="button"
        onPointerDown={() => {
          didLongPressRef.current = false;
          if (!onSelectTrackIds || isGridSelecting) return;
          clearLongPress();
          longPressTimerRef.current = window.setTimeout(() => {
            longPressTimerRef.current = null;
            didLongPressRef.current = true;
            if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
              navigator.vibrate(12);
            }
            toggleAlbumSelection(group);
          }, 420);
        }}
        onPointerMove={clearLongPress}
        onPointerUp={clearLongPress}
        onPointerCancel={clearLongPress}
        onClick={() => {
          if (didLongPressRef.current) {
            didLongPressRef.current = false;
            return;
          }
          if (Date.now() - closedAtRef.current < 350) {
            return;
          }
          if (isGridSelecting) {
            toggleAlbumSelection(group);
          } else {
            setSheetView("main");
            setSheetSelectionMode(false);
            setSheetSelectedIds([]);
            setOpenAlbumKey(group.key);
          }
        }}
        data-testid="mobile-album-card"
        className={cn(
          "flex flex-col overflow-hidden rounded-[12px] border bg-surface text-left transition-colors active:bg-surface-raised",
          allSelected
            ? "border-accent ring-1 ring-accent"
            : isPlayingAlbum
              ? "border-accent"
              : "border-border",
        )}
      >
        <div className="relative aspect-square w-full overflow-hidden bg-bg">
          <CoverImage
            src={toCoverSizeUrl(group.coverRef, "thumb")}
            alt={group.title}
            className="absolute inset-0 h-full w-full object-cover"
            fallback={
              <div className="grid h-full w-full place-items-center text-text-muted">
                <Disc3 size={28} aria-hidden="true" />
              </div>
            }
          />
          {isGridSelecting && (
            <span
              aria-hidden="true"
              className={cn(
                "absolute top-2 left-2 grid h-6 w-6 place-items-center rounded-full border shadow-sm",
                allSelected
                  ? "border-accent bg-accent text-on-accent"
                  : "border-white/70 bg-black/50 text-white",
              )}
            >
              {allSelected && <Check size={14} />}
            </span>
          )}
          {!group.isNoAlbum && group.year && (
            <span className="absolute right-1.5 bottom-1.5 rounded-[6px] bg-black/70 px-1.5 py-0.5 text-[10.5px] font-medium text-white tabular-nums">
              {group.year}
            </span>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-0.5 p-2.5">
          <strong
            className={cn(
              "truncate text-[13.5px] font-semibold leading-tight",
              isPlayingAlbum ? "text-accent" : "text-text",
            )}
          >
            {group.title}
          </strong>
          <span className="truncate text-[12px] text-text-muted">
            {group.isNoAlbum ? "Completar metadados" : group.artist}
          </span>
          <span className="text-[11px] text-text-muted tabular-nums">{countLabel}</span>
        </div>
      </button>
    );
  };

  const virtualAlbumRows = scrollElementRef?.current
    ? albumGridVirtualizer.getVirtualItems()
    : [];
  const shouldVirtualizeAlbums = Boolean(scrollElementRef?.current && virtualAlbumRows.length > 0);

  return (
    <>
      {shouldVirtualizeAlbums ? (
        <div
          className="relative w-full px-4 pt-2 pb-6"
          data-testid="mobile-albums-grid"
          style={{ height: albumGridVirtualizer.getTotalSize() }}
        >
          {virtualAlbumRows.map((vRow) => {
            const first = groups[vRow.index * 2];
            const second = groups[vRow.index * 2 + 1];
            return (
              <div
                key={`album-row-${vRow.index}`}
                data-index={vRow.index}
                ref={albumGridVirtualizer.measureElement}
                className="grid grid-cols-2 gap-3 pb-3"
                style={{
                  position: "absolute",
                  top: 0,
                  left: 16,
                  right: 16,
                  transform: `translateY(${vRow.start}px)`,
                }}
              >
                {first && renderAlbumCard(first)}
                {second && renderAlbumCard(second)}
              </div>
            );
          })}
        </div>
      ) : (
        <div
          className="grid grid-cols-2 gap-3 px-4 pt-2 pb-6"
          data-testid="mobile-albums-grid"
        >
          {groups.map(renderAlbumCard)}
        </div>
      )}

      <MobileSheet
        open={Boolean(activeAlbum)}
        onClose={closeAlbumSheet}
        title={activeAlbum?.title ?? ""}
        subtitle={
          activeAlbum
            ? activeAlbum.isNoAlbum
              ? `${activeAlbum.tracks.length} faixas sem álbum`
              : [activeAlbum.artist, activeAlbum.year ? String(activeAlbum.year) : null]
                  .filter(Boolean)
                  .join(" · ")
            : undefined
        }
        maxHeight="82dvh"
        testId="mobile-album-sheet"
      >
        {activeAlbum && sheetView === "cover-search" && (
          <CoverSearchPanel
            album={activeAlbum.title}
            artist={activeAlbum.artist}
            trackIds={activeAlbum.tracks.map((t) => t.id)}
            onBack={() => setSheetView("main")}
            onApplied={() => {
              bumpCoverVersion(activeAlbum.tracks.map((t) => t.id));
              setSheetView("main");
              onRefreshLibrary?.();
            }}
          />
        )}

        {activeAlbum && sheetView === "edit" && (
          <div className="flex flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <button
                type="button"
                onClick={() => setSheetView("main")}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[8px] px-2 text-[13px] font-medium text-text hover:bg-surface-raised"
              >
                <ArrowLeft size={16} aria-hidden="true" />
                <span>Voltar</span>
              </button>
              <span className="text-[13px] font-semibold text-text">Editar álbum</span>
              <span className="w-[60px]" aria-hidden="true" />
            </div>

            <div className="flex flex-col gap-3 px-4 py-4">
              <label className="flex flex-col gap-1">
                <span className="text-[12px] font-medium text-text-muted">Álbum</span>
                <ClearableInput
                  value={editAlbumTitle}
                  onChange={setEditAlbumTitle}
                  placeholder="Nome do álbum"
                  ariaLabel="Álbum"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[12px] font-medium text-text-muted">Artista do álbum</span>
                <ClearableInput
                  value={editAlbumArtist}
                  onChange={setEditAlbumArtist}
                  placeholder="Artista"
                  ariaLabel="Artista do álbum"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[12px] font-medium text-text-muted">Ano</span>
                <ClearableInput
                  type="number"
                  min={1900}
                  max={2100}
                  value={editAlbumYear}
                  onChange={setEditAlbumYear}
                  placeholder="Ex: 2024"
                  ariaLabel="Ano do álbum"
                />
              </label>

              {onEditTracks && activeAlbum.tracks.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const albumTracks = activeAlbum.tracks;
                    closeAlbumSheet();
                    onEditTracks(albumTracks);
                  }}
                  className="secondary-button inline-flex min-h-[40px] items-center justify-center gap-1.5 text-[12.5px]"
                >
                  <Pencil size={14} aria-hidden="true" />
                  <span>Editar faixas individualmente</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setSheetView("cover-search")}
                className="secondary-button inline-flex min-h-[40px] items-center justify-center gap-1.5 text-[12.5px]"
              >
                <ImageIcon size={14} aria-hidden="true" />
                <span>Buscar capa</span>
              </button>

              {editError && <p className="m-0 text-[12px] text-red-400">{editError}</p>}
            </div>

            <div className="sticky bottom-0 z-10 flex items-center gap-2 border-t border-border bg-surface px-4 py-3">
              <button
                type="button"
                disabled={editSaving}
                onClick={() => setSheetView("main")}
                className="secondary-button min-h-[44px] flex-1 text-[13px]"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={editSaving}
                onClick={() => void saveAlbumEdit(activeAlbum)}
                className="primary-button min-h-[44px] flex-1 text-[13px] disabled:opacity-45"
              >
                {editSaving ? "Salvando…" : "Salvar"}
              </button>
            </div>
          </div>
        )}

        {activeAlbum && sheetView === "musicbrainz" && (
          <div className="flex flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <button
                type="button"
                onClick={() => setSheetView("main")}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[8px] px-2 text-[13px] font-medium text-text hover:bg-surface-raised"
              >
                <ArrowLeft size={16} aria-hidden="true" />
                <span>Voltar</span>
              </button>
              <span className="text-[13px] font-semibold text-text">MusicBrainz</span>
              <span className="w-[60px]" aria-hidden="true" />
            </div>

            <div className="flex flex-col gap-3 px-4 py-3">
              <form
                className="flex flex-col gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void executeAlbumSearch(mbQueryAlbum, mbQueryArtist);
                }}
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <ClearableInput
                    value={mbQueryAlbum}
                    onChange={setMbQueryAlbum}
                    placeholder="Nome do álbum"
                    ariaLabel="Nome do álbum no MusicBrainz"
                  />
                  <ClearableInput
                    value={mbQueryArtist}
                    onChange={setMbQueryArtist}
                    placeholder="Artista (opcional)"
                    ariaLabel="Artista no MusicBrainz"
                  />
                </div>
                <button
                  type="submit"
                  disabled={mbBusy}
                  className="inline-flex h-[40px] items-center justify-center gap-1.5 rounded-[10px] border border-border-strong bg-surface-raised px-3 text-[12.5px] font-medium text-text disabled:opacity-45"
                >
                  <Search size={14} aria-hidden="true" />
                  <span>Buscar opções</span>
                </button>
              </form>

              {mbBusy && (
                <div className="flex items-center gap-2 py-2 text-[12px] text-text-muted">
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  <span>Consultando MusicBrainz…</span>
                </div>
              )}

              {mbError && <p className="m-0 text-[12px] text-red-400">{mbError}</p>}

              {!mbBusy && mbCandidates.length > 0 && (
                <div className="flex flex-col gap-1.5 pb-4">
                  <span className="text-[11px] text-text-muted">
                    Escolha o álbum desejado ({mbCandidates.length}):
                  </span>
                  {mbCandidates.map((cand, idx) => (
                    <button
                      key={getCandidateReleaseGroupId(cand) || `mb-cand-${idx}`}
                      type="button"
                      onClick={() => void loadCandidateTracks(cand)}
                      className="flex items-center justify-between gap-2 rounded-[10px] border border-border bg-bg px-3 py-2.5 text-left hover:bg-surface-raised"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium text-text">{cand.title}</div>
                        <div className="truncate text-[11.5px] text-text-muted">
                          {[
                            cand.artist,
                            cand.first_release_date?.slice(0, 4),
                            cand.primary_type,
                            formatScorePercent(cand.score),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {activeAlbum && sheetView === "analyze" && mbSelectedCand && (() => {
          const missingPositions = (analysisResult?.tracks ?? [])
            .filter((t) => t.status === "missing")
            .map((t) => t.position);
          return (
            <div className="flex flex-col">
              <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setMbSelectedCand(null);
                    setAnalysisResult(null);
                    setSheetView("musicbrainz");
                  }}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[8px] px-2 text-[13px] font-medium text-text hover:bg-surface-raised"
                >
                  <ArrowLeft size={16} aria-hidden="true" />
                  <span>Voltar</span>
                </button>
                <span className="truncate text-[13px] font-semibold text-text">Analisar álbum</span>
                <span className="w-[60px]" aria-hidden="true" />
              </div>

              <div className="flex flex-col gap-3 px-4 py-3">
                {mbBusy && (
                  <div className="flex items-center gap-2 text-[12px] text-text-muted">
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                    <span>Comparando edição com a biblioteca…</span>
                  </div>
                )}

                {mbError && <p className="m-0 text-[12px] text-red-400">{mbError}</p>}

                {analysisResult && (
                  <>
                    <div className="rounded-[12px] border border-border bg-bg p-3">
                      <div className="text-[13px] font-semibold text-text">
                        {analysisResult.title || mbSelectedCand.title}
                      </div>
                      <div className="text-[12px] text-text-muted">
                        {analysisResult.artist || mbSelectedCand.artist}
                      </div>
                      <div
                        data-testid="album-analyze-summary"
                        className="mt-2 flex flex-wrap items-center gap-2 text-[13px] font-semibold text-accent"
                      >
                        <span>
                          Você tem {analysisResult.have_count} de {analysisResult.total_count}
                        </span>
                        {analysisResult.possible_duplicate_count > 0 && (
                          <span className="rounded-full border border-warning/50 bg-warning/10 px-2 py-0.5 text-[11px] font-medium text-warning">
                            {analysisResult.possible_duplicate_count} possível duplicata
                          </span>
                        )}
                      </div>
                    </div>

                    {(analysisResult.editions?.length ?? 0) > 1 && (
                      <div className="flex flex-col gap-1">
                        <label htmlFor="analyze-edition-select" className="text-[11px] text-text-muted">
                          Edição (MusicBrainz)
                        </label>
                        <select
                          id="analyze-edition-select"
                          value={analysisResult.release_id}
                          onChange={(e) => void loadCandidateTracks(mbSelectedCand, e.target.value)}
                          className="min-h-[40px] w-full rounded-[10px] border border-border bg-bg px-2.5 text-[12.5px] text-text"
                        >
                          {analysisResult.editions.map((ed) => (
                            <option key={ed.release_id} value={ed.release_id}>
                              {ed.title}
                              {ed.date ? ` (${ed.date})` : ""}
                              {ed.country ? ` · ${ed.country}` : ""}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div className="rounded-[12px] border border-border bg-bg divide-y divide-border/50">
                      {(analysisResult.tracks ?? []).map((tr) => (
                        <div key={`${tr.position}-${tr.title}`} className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]">
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium text-text">
                              {tr.position}. {tr.title}
                            </div>
                            {tr.status === "possible_duplicate" && tr.matched_title && (
                              <div className="truncate text-[11px] text-warning">
                                Parecida com: {tr.matched_title}
                              </div>
                            )}
                          </div>
                          {tr.status === "in_library" ? (
                            <span className="shrink-0 rounded-full bg-accent/15 px-2 py-0.5 text-[10.5px] font-semibold text-accent">
                              Na biblioteca
                            </span>
                          ) : tr.status === "possible_duplicate" ? (
                            <span className="shrink-0 rounded-full border border-warning/50 bg-warning/10 px-2 py-0.5 text-[10.5px] font-semibold text-warning">
                              Possível duplicata
                            </span>
                          ) : (
                            <span className="shrink-0 rounded-full border border-border-strong bg-surface-raised px-2 py-0.5 text-[10.5px] font-medium text-text-muted">
                              Faltante
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>

              <div className="sticky bottom-0 z-10 flex gap-2 border-t border-border bg-surface px-4 py-3">
                <button
                  type="button"
                  onClick={() => {
                    setMbSelectedCand(null);
                    setAnalysisResult(null);
                    setSheetView("musicbrainz");
                  }}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-border bg-surface px-3 text-[12.5px] text-text"
                >
                  Trocar álbum
                </button>
                <button
                  type="button"
                  disabled={!analysisResult || missingPositions.length === 0 || !onDownloadMissingTracks}
                  onClick={() => {
                    if (!analysisResult || !onDownloadMissingTracks) return;
                    const rgId =
                      analysisResult.release_group_id ||
                      mbSelectedCand?.release_group_id ||
                      mbSelectedCand?.id ||
                      "";
                    const enrichedCand: AlbumCandidate = {
                      ...mbSelectedCand,
                      id: rgId,
                      title: analysisResult.title || mbSelectedCand?.title || activeAlbum.title,
                      artist: analysisResult.artist || mbSelectedCand?.artist || activeAlbum.artist,
                      year: mbSelectedCand?.year ?? null,
                      score: mbSelectedCand?.score ?? 100,
                      primary_type: mbSelectedCand?.primary_type || "Album",
                      secondary_types: mbSelectedCand?.secondary_types ?? [],
                    };
                    const relId = analysisResult.release_id || null;
                    closeAlbumSheet();
                    onDownloadMissingTracks(enrichedCand, relId, missingPositions);
                  }}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-[10px] bg-accent px-3 text-[12.5px] font-semibold text-on-accent disabled:opacity-45"
                >
                  {missingPositions.length > 0
                    ? `Baixar faltantes (${missingPositions.length})`
                    : "Álbum completo"}
                </button>
              </div>
            </div>
          );
        })()}

        {activeAlbum && sheetView === "main" && (
          <div className="flex flex-col gap-3 px-4 pt-3 pb-6">
            {sheetSelectionMode || sheetSelectedIds.length > 0 ? (
              <div
                className="flex items-center justify-between gap-1 rounded-[12px] border border-border bg-bg px-2.5 py-1"
                role="region"
                aria-label="Ações em lote do álbum"
              >
                <strong className="truncate text-[13px] font-semibold text-text tabular-nums">
                  {activeAlbum.tracks.filter((t) => sheetSelectedSet.has(t.id)).length} de {activeAlbum.tracks.length} selecionadas
                </strong>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface-raised"
                    aria-label="Selecionar tudo"
                    title="Selecionar tudo"
                    onClick={() => {
                      const allIds = activeAlbum.tracks.map((t) => t.id);
                      setSheetSelectedIds(
                        sheetSelectedIds.length === allIds.length ? [] : allIds,
                      );
                    }}
                  >
                    <CheckSquare size={18} aria-hidden="true" />
                  </button>
                  {onEnqueueTracks && (
                    <button
                      type="button"
                      disabled={sheetSelectedIds.length === 0}
                      className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface-raised disabled:opacity-40"
                      aria-label="Adicionar selecionadas à fila"
                      title="Adicionar à fila"
                      onClick={() => {
                        const playable = activeAlbum.tracks
                          .filter((t) => sheetSelectedSet.has(t.id) && t.status !== "missing")
                          .map((t) => t.id);
                        if (playable.length > 0) onEnqueueTracks(playable, "end");
                        setSheetSelectionMode(false);
                        setSheetSelectedIds([]);
                      }}
                    >
                      <ListPlus size={18} aria-hidden="true" />
                    </button>
                  )}
                  {onEditTracks && (
                    <button
                      type="button"
                      disabled={sheetSelectedIds.length === 0}
                      className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface-raised disabled:opacity-40"
                      aria-label="Editar tags das selecionadas"
                      title="Editar tags"
                      onClick={() => {
                        const chosen = activeAlbum.tracks.filter((t) => sheetSelectedSet.has(t.id));
                        if (chosen.length > 0) {
                          closeAlbumSheet();
                          onEditTracks(chosen);
                        }
                      }}
                    >
                      <Pencil size={18} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text-muted hover:bg-surface-raised hover:text-text"
                    aria-label="Cancelar seleção"
                    title="Cancelar"
                    onClick={() => {
                      setSheetSelectionMode(false);
                      setSheetSelectedIds([]);
                    }}
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  {onPlayTracks && activeAlbum.playableTrackIds.length > 0 && (
                    <button
                      type="button"
                      className="primary-button inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 px-4 text-[13px]"
                      onClick={() => {
                        onPlayTracks(activeAlbum.playableTrackIds, 0);
                        closeAlbumSheet();
                      }}
                    >
                      <Play size={16} aria-hidden="true" />
                      <span>Tocar álbum</span>
                    </button>
                  )}
                  {onEnqueueTracks && activeAlbum.playableTrackIds.length > 0 && (
                    <button
                      type="button"
                      className="secondary-button inline-flex min-h-[44px] items-center justify-center gap-1.5 px-3.5 text-[13px]"
                      onClick={() => {
                        onEnqueueTracks(activeAlbum.playableTrackIds, "end");
                        closeAlbumSheet();
                      }}
                    >
                      <ListPlus size={16} aria-hidden="true" />
                      <span>Fila</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={activeAlbum.tracks.length === 0}
                    className="secondary-button inline-flex min-h-[40px] items-center justify-center gap-1.5 px-2 text-[12px] disabled:opacity-45"
                    onClick={() => openEditSubView(activeAlbum)}
                  >
                    <Pencil size={14} aria-hidden="true" />
                    <span>Editar</span>
                  </button>
                  <button
                    type="button"
                    disabled={activeAlbum.isNoAlbum || mbBusy}
                    className="secondary-button inline-flex min-h-[40px] items-center justify-center gap-1.5 px-2 text-[12px] disabled:opacity-45"
                    onClick={() => void runAlbumSearch(activeAlbum)}
                  >
                    <Search size={14} aria-hidden="true" />
                    <span>Analisar álbum</span>
                  </button>
                  <button
                    type="button"
                    className="secondary-button inline-flex min-h-[40px] items-center justify-center gap-1.5 px-2 text-[12px]"
                    onClick={() => setSheetSelectionMode(true)}
                  >
                    <CheckSquare size={14} aria-hidden="true" />
                    <span>Selecionar</span>
                  </button>
                </div>
              </div>
            )}

            <ul className="flex flex-col divide-y divide-border">
              {activeAlbum.tracks.map((track, idx) => {
                const isMissing = track.status === "missing";
                const isCurrent = Boolean(activeTrackId) && track.id === activeTrackId;
                const isSheetSelected = sheetSelectedSet.has(track.id);
                const trackNum = track.track_number ?? idx + 1;
                return (
                  <li key={track.id} className="flex min-h-[54px] items-center gap-2 py-1.5">
                    <button
                      type="button"
                      disabled={isMissing && !sheetSelectionMode}
                      onClick={() => {
                        if (sheetSelectionMode || sheetSelectedIds.length > 0) {
                          toggleSheetTrack(track.id);
                          return;
                        }
                        if (!onPlayTracks || isMissing) return;
                        const playIdx = activeAlbum.playableTrackIds.indexOf(track.id);
                        if (playIdx >= 0) {
                          onPlayTracks(activeAlbum.playableTrackIds, playIdx);
                        } else {
                          onPlayTracks([track.id], 0);
                        }
                        closeAlbumSheet();
                      }}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:opacity-50"
                    >
                      {sheetSelectionMode || sheetSelectedIds.length > 0 ? (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "grid h-5 w-5 shrink-0 place-items-center rounded-full border",
                            isSheetSelected
                              ? "border-accent bg-accent text-on-accent"
                              : "border-border-strong bg-bg",
                          )}
                        >
                          {isSheetSelected && <Check size={13} />}
                        </span>
                      ) : (
                        <span className="w-6 shrink-0 text-center text-[12px] text-text-muted tabular-nums">
                          {trackNum}
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <p
                          className={cn(
                            "truncate text-[14px] font-medium",
                            isCurrent ? "text-accent" : "text-text",
                          )}
                        >
                          {track.title}
                        </p>
                        <p className="truncate text-[12px] text-text-muted">
                          {isMissing ? "Arquivo não encontrado" : track.artist || "Artista desconhecido"}
                        </p>
                      </div>
                      <span className="shrink-0 text-[12px] text-text-muted tabular-nums">
                        {formatClock(track.duration_sec)}
                      </span>
                    </button>
                    {!(sheetSelectionMode || sheetSelectedIds.length > 0) && (
                      <button
                        type="button"
                        className="inline-grid h-[44px] w-[44px] shrink-0 place-items-center rounded-[10px] text-text-muted hover:bg-bg hover:text-text"
                        aria-label={`Ações para ${track.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenActions(track);
                        }}
                      >
                        <MoreVertical size={17} aria-hidden="true" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </MobileSheet>
    </>
  );
});
