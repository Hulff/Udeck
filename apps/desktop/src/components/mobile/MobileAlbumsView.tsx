import { memo, useMemo, useRef, useState } from "react";
import type { Track } from "@udeck/contracts";
import { Check, CheckSquare, Disc3, ListPlus, MoreVertical, Pencil, Play, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { groupTracksByAlbum, type AlbumGroup } from "../../lib/libraryViews";
import { formatClock } from "../../lib/media";
import { CoverImage } from "../CoverImage";
import { MobileSheet } from "./MobileSheet";

export interface MobileAlbumsViewProps {
  tracks: Track[];
  activeTrackId?: string | null;
  selectionMode?: boolean;
  selectedTrackIds?: string[];
  onSelectTrackIds?: (trackIds: string[]) => void;
  onPlayTracks?: (trackIds: string[], startIndex?: number) => void;
  onEnqueueTracks?: (trackIds: string[], mode: "end" | "next") => void;
  onOpenActions: (track: Track) => void;
  onEditTracks?: (tracks: Track[]) => void;
}

export const MobileAlbumsView = memo(function MobileAlbumsView({
  tracks,
  activeTrackId,
  selectionMode = false,
  selectedTrackIds = [],
  onSelectTrackIds,
  onPlayTracks,
  onEnqueueTracks,
  onOpenActions,
  onEditTracks,
}: MobileAlbumsViewProps) {
  const groups = useMemo(() => groupTracksByAlbum(tracks), [tracks]);
  const [openAlbumKey, setOpenAlbumKey] = useState<string | null>(null);
  const [sheetSelectionMode, setSheetSelectionMode] = useState(false);
  const [sheetSelectedIds, setSheetSelectedIds] = useState<string[]>([]);
  const longPressTimerRef = useRef<number | null>(null);
  const didLongPressRef = useRef(false);

  const selectedSet = useMemo(() => new Set(selectedTrackIds), [selectedTrackIds]);
  const sheetSelectedSet = useMemo(() => new Set(sheetSelectedIds), [sheetSelectedIds]);
  const isGridSelecting = selectionMode || selectedTrackIds.length > 0;

  const activeAlbum: AlbumGroup | null = useMemo(
    () => (openAlbumKey ? groups.find((g) => g.key === openAlbumKey) ?? null : null),
    [groups, openAlbumKey],
  );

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
    setOpenAlbumKey(null);
    setSheetSelectionMode(false);
    setSheetSelectedIds([]);
  };

  return (
    <>
      <div
        className="grid grid-cols-2 gap-3 px-4 pt-2 pb-6"
        data-testid="mobile-albums-grid"
      >
        {groups.map((group) => {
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
                if (isGridSelecting) {
                  toggleAlbumSelection(group);
                } else {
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
                  src={group.coverRef}
                  alt={group.title}
                  className="h-full w-full object-cover"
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
        })}
      </div>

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
        {activeAlbum && (
          <div className="flex flex-col gap-3 px-4 pt-3 pb-6">
            {sheetSelectionMode || sheetSelectedIds.length > 0 ? (
              <div
                className="flex items-center justify-between gap-1 rounded-[12px] border border-border bg-bg px-2.5 py-1"
                role="region"
                aria-label="Ações em lote do álbum"
              >
                <strong className="truncate text-[13px] font-semibold text-text tabular-nums">
                  {sheetSelectedIds.length} selecionadas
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
              <div className="flex flex-wrap items-center gap-2">
                {onPlayTracks && activeAlbum.playableTrackIds.length > 0 && (
                  <button
                    type="button"
                    className="primary-button inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 px-4 text-[13px]"
                    onClick={() => onPlayTracks(activeAlbum.playableTrackIds, 0)}
                  >
                    <Play size={16} aria-hidden="true" />
                    <span>Tocar álbum</span>
                  </button>
                )}
                {onEnqueueTracks && activeAlbum.playableTrackIds.length > 0 && (
                  <button
                    type="button"
                    className="secondary-button inline-flex min-h-[44px] items-center justify-center gap-1.5 px-3.5 text-[13px]"
                    onClick={() => onEnqueueTracks(activeAlbum.playableTrackIds, "end")}
                  >
                    <ListPlus size={16} aria-hidden="true" />
                    <span>Adicionar à fila</span>
                  </button>
                )}
                {onEditTracks && activeAlbum.tracks.length > 0 && (
                  <button
                    type="button"
                    className="secondary-button inline-flex min-h-[44px] items-center justify-center gap-1.5 px-3.5 text-[13px]"
                    onClick={() => {
                      const albumTracks = activeAlbum.tracks;
                      closeAlbumSheet();
                      onEditTracks(albumTracks);
                    }}
                  >
                    <Pencil size={15} aria-hidden="true" />
                    <span>Editar álbum</span>
                  </button>
                )}
                <button
                  type="button"
                  className="secondary-button inline-flex min-h-[44px] items-center justify-center gap-1.5 px-3 text-[13px]"
                  onClick={() => setSheetSelectionMode(true)}
                >
                  <CheckSquare size={15} aria-hidden="true" />
                  <span>Selecionar</span>
                </button>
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
