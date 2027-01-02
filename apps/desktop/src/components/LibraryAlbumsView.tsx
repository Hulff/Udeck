import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { trackHasCompleteTags, type Track } from "@udeck/contracts";
import { ListPlus, Music2, Pencil, Play, RefreshCw, Trash2 } from "lucide-react";
import { CoverImage } from "./CoverImage";
import { toCoverSizeUrl } from "../lib/media";
import {
  formatMissingTagsTooltip,
  getMissingTagFields,
  groupTracksByAlbum,
} from "../lib/libraryViews";

export const ALBUM_TRACKS_VIRTUALIZE_THRESHOLD = 24;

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

export interface LibraryAlbumsViewProps {
  tracks: Track[];
  selectedIds: string[];
  activeTrackId: string | null;
  scrollElementRef?: RefObject<HTMLDivElement | null>;
  onNearEnd?: () => void;
  onToggleSelectTrack: (trackId: string) => void;
  onEditTracks: (tracks: Track[]) => void;
  onRequestTrashTracks?: (tracks: Track[]) => void;
  onReplaceTrack?: (track: Track) => void;
  onPlayTracks?: (trackIds: string[], startIndex?: number) => void;
  onEnqueueTracks?: (trackIds: string[], mode: "end" | "next") => void;
}

interface AlbumTrackRowProps {
  track: Track;
  isSelected: boolean;
  isCurrentTrack: boolean;
  canPlay: boolean;
  onPlayTrack: (trackId: string) => void;
  onToggleSelectTrack: (trackId: string) => void;
  onEditTracks: (tracks: Track[]) => void;
  onReplaceTrack?: (track: Track) => void;
  onRequestTrashTracks?: (tracks: Track[]) => void;
}

const AlbumTrackRow = memo(function AlbumTrackRow({
  track,
  isSelected,
  isCurrentTrack,
  canPlay,
  onPlayTrack,
  onToggleSelectTrack,
  onEditTracks,
  onReplaceTrack,
  onRequestTrashTracks,
}: AlbumTrackRowProps) {
  const isMissing = track.status === "missing";
  const isIncomplete = !isMissing && !trackHasCompleteTags(track);
  const missingFields = isIncomplete ? getMissingTagFields(track) : [];
  const missingTooltip = formatMissingTagsTooltip(missingFields);
  const trackNum = track.trackNumber ?? track.track_number ?? null;

  return (
    <article
      tabIndex={0}
      className={`library-album-track-row ${!isMissing && canPlay ? "cursor-pointer" : ""} ${isSelected ? "selected" : ""} ${isCurrentTrack ? "playing" : ""}`}
      onClick={(e) => {
        if (isMissing) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest("label, input, button, .library-album-row-actions")) return;
        onPlayTrack(track.id);
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" && !isMissing) {
          e.preventDefault();
          onEditTracks([track]);
        } else if (e.key === " ") {
          e.preventDefault();
          onToggleSelectTrack(track.id);
        }
      }}
    >
      <label className="library-check-cell">
        <input
          type="checkbox"
          aria-label={`Selecionar ${track.title}`}
          checked={isSelected}
          onChange={() => onToggleSelectTrack(track.id)}
        />
      </label>

      <span className="text-[12px] text-text-muted text-center tabular-nums">
        {trackNum ?? "—"}
      </span>

      <div className="min-w-0 flex items-center gap-2">
        <span
          className={`truncate text-[13px] font-medium ${isCurrentTrack ? "text-accent" : "text-text"}`}
          title={track.title}
        >
          {track.title}
        </span>
        {isCurrentTrack && (
          <span className="text-[11px] font-medium text-accent shrink-0">· Tocando</span>
        )}
      </div>

      <div className="flex items-center justify-end">
        {isIncomplete && (
          <button
            type="button"
            className="library-missing-pill"
            title={missingTooltip || "Tags incompletas"}
            onClick={(e) => {
              e.stopPropagation();
              onEditTracks([track]);
            }}
          >
            {missingFields.length || 1} faltando
          </button>
        )}
      </div>

      <span className="text-[12px] text-text-muted text-right tabular-nums">
        {track.duration_sec > 0 ? formatTrackDuration(track.duration_sec) : "—"}
      </span>

      <div className="library-album-row-actions">
        {!isMissing && canPlay && (
          <button
            type="button"
            className={`library-play-icon-btn ${isCurrentTrack ? "playing" : ""}`}
            aria-label={`Tocar ${track.title}`}
            title="Tocar álbum a partir desta faixa"
            onClick={() => onPlayTrack(track.id)}
          >
            <Play size={14} />
          </button>
        )}
        {!isMissing && (
          <button
            type="button"
            className="library-edit-icon-btn"
            aria-label={`Editar ${track.title}`}
            title="Editar tags"
            onClick={() => onEditTracks([track])}
          >
            <Pencil size={14} />
          </button>
        )}
        {!isMissing && onReplaceTrack && (
          <button
            type="button"
            className="library-edit-icon-btn min-h-[44px] min-w-[44px]"
            aria-label="Substituir"
            title={`Substituir ${track.title}`}
            onClick={() => onReplaceTrack(track)}
          >
            <RefreshCw size={14} />
          </button>
        )}
        {!isMissing && onRequestTrashTracks && (
          <button
            type="button"
            className="library-edit-icon-btn"
            aria-label={`Apagar ${track.title}`}
            title="Mover para a lixeira"
            onClick={() => onRequestTrashTracks([track])}
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>
    </article>
  );
});

/** Virtualized scrollable track container for large expanded albums (> ALBUM_TRACKS_VIRTUALIZE_THRESHOLD tracks). */
function VirtualizedAlbumTrackList({
  tracks,
  selectedIdSet,
  activeTrackId,
  canPlay,
  onPlayTrack,
  onToggleSelectTrack,
  onEditTracks,
  onReplaceTrack,
  onRequestTrashTracks,
}: {
  tracks: Track[];
  selectedIdSet: Set<string>;
  activeTrackId: string | null;
  canPlay: boolean;
  onPlayTrack: (trackId: string) => void;
  onToggleSelectTrack: (trackId: string) => void;
  onEditTracks: (tracks: Track[]) => void;
  onReplaceTrack?: (track: Track) => void;
  onRequestTrashTracks?: (tracks: Track[]) => void;
}) {
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const trackVirtualizer = useVirtualizer({
    count: tracks.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: () => 48,
    overscan: 6,
    initialRect: { width: 800, height: 440 },
  });

  const virtualTracks = trackVirtualizer.getVirtualItems();

  return (
    <div
      ref={listScrollRef}
      data-testid="album-tracks-virtual-list"
      className="max-h-[440px] overflow-y-auto overscroll-contain pr-1"
    >
      <div
        style={
          virtualTracks.length > 0
            ? { position: "relative", height: trackVirtualizer.getTotalSize(), width: "100%" }
            : { display: "grid", width: "100%" }
        }
      >
        {virtualTracks.length > 0
          ? virtualTracks.map((vRow) => {
              const track = tracks[vRow.index];
              if (!track) return null;
              return (
                <div
                  key={track.id}
                  data-index={vRow.index}
                  ref={trackVirtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vRow.start}px)`,
                  }}
                >
                  <AlbumTrackRow
                    track={track}
                    isSelected={selectedIdSet.has(track.id)}
                    isCurrentTrack={Boolean(activeTrackId) && activeTrackId === track.id}
                    canPlay={canPlay}
                    onPlayTrack={onPlayTrack}
                    onToggleSelectTrack={onToggleSelectTrack}
                    onEditTracks={onEditTracks}
                    onReplaceTrack={onReplaceTrack}
                    onRequestTrashTracks={onRequestTrashTracks}
                  />
                </div>
              );
            })
          : tracks.slice(0, 14).map((track) => (
              <AlbumTrackRow
                key={track.id}
                track={track}
                isSelected={selectedIdSet.has(track.id)}
                isCurrentTrack={Boolean(activeTrackId) && activeTrackId === track.id}
                canPlay={canPlay}
                onPlayTrack={onPlayTrack}
                onToggleSelectTrack={onToggleSelectTrack}
                onEditTracks={onEditTracks}
                onReplaceTrack={onReplaceTrack}
                onRequestTrashTracks={onRequestTrashTracks}
              />
            ))}
      </div>
    </div>
  );
}

export const LibraryAlbumsView = memo(function LibraryAlbumsView({
  tracks,
  selectedIds,
  activeTrackId,
  scrollElementRef,
  onNearEnd,
  onToggleSelectTrack,
  onEditTracks,
  onRequestTrashTracks,
  onReplaceTrack,
  onPlayTracks,
  onEnqueueTracks,
}: LibraryAlbumsViewProps) {
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const groups = useMemo(() => groupTracksByAlbum(tracks), [tracks]);
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const albumVirtualizer = useVirtualizer({
    count: groups.length,
    getScrollElement: () => scrollElementRef?.current ?? null,
    estimateSize: (i) => {
      const grp = groups[i];
      if (!grp) return 220;
      const expanded = Boolean(expandedGroups[grp.key]);
      if (!expanded) return 170 + Math.min(grp.tracks.length, 4) * 52;
      if (grp.tracks.length > ALBUM_TRACKS_VIRTUALIZE_THRESHOLD) return 170 + 440;
      return 170 + grp.tracks.length * 52;
    },
    overscan: 3,
    initialRect: { width: 1000, height: 800 },
  });

  useEffect(() => {
    albumVirtualizer.measure();
  }, [expandedGroups, albumVirtualizer]);

  const virtualAlbums = albumVirtualizer.getVirtualItems();
  const lastVirtualAlbumIndex = virtualAlbums.length > 0 ? virtualAlbums[virtualAlbums.length - 1].index : -1;

  useEffect(() => {
    if (groups.length > 0 && lastVirtualAlbumIndex >= groups.length - 3) {
      onNearEnd?.();
    }
  }, [lastVirtualAlbumIndex, groups.length, onNearEnd]);

  const toggleGroupExpanded = useCallback((key: string) => {
    setExpandedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const renderAlbumCard = (group: (typeof groups)[number], index: number, offsetY?: number) => {
    const isExpanded = Boolean(expandedGroups[group.key]);
    const hasMore = group.tracks.length > 4;
    const visibleTracks = hasMore && !isExpanded ? group.tracks.slice(0, 4) : group.tracks;
    const hiddenCount = group.tracks.length - 4;
    const durationLabel = formatTotalDuration(group.totalDurationSec);
    const countLabel = `${group.tracks.length} ${group.tracks.length === 1 ? "faixa" : "faixas"}`;
    const playAlbumFromTrack = (trackId: string) => {
      if (!onPlayTracks) return;
      const idx = group.playableTrackIds.indexOf(trackId);
      if (idx >= 0) {
        onPlayTracks(group.playableTrackIds, idx);
      } else {
        onPlayTracks([trackId], 0);
      }
    };
    const metaText = group.isNoAlbum
      ? `${countLabel} com título bruto`
      : [
          group.artist,
          group.year ? String(group.year) : "ano ausente",
          countLabel,
          durationLabel,
        ]
          .filter(Boolean)
          .join(" · ");

    return (
      <div
        key={group.key}
        data-index={index}
        ref={typeof offsetY === "number" ? albumVirtualizer.measureElement : undefined}
        style={
          typeof offsetY === "number"
            ? {
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                paddingBottom: "16px",
                transform: `translateY(${offsetY}px)`,
              }
            : undefined
        }
      >
        <section
          className="library-album-card glass-card rounded-[20px] p-5 grid gap-3"
          aria-label={group.title}
        >
            <div className="flex flex-wrap items-start gap-4">
              <div className="w-[88px] h-[88px] rounded-[8px] bg-surface-raised shrink-0 overflow-hidden grid place-items-center">
                <CoverImage
                  src={toCoverSizeUrl(group.coverRef, "thumb")}
                  alt=""
                  className="h-full w-full object-cover"
                  fallback={<Music2 size={28} className="text-text-muted" aria-hidden="true" />}
                />
              </div>

              <div className="min-w-0 flex-1 grid gap-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="m-0 text-[20px] font-semibold text-text leading-tight">{group.title}</h3>
                  {group.missingYear && <span className="library-missing-pill">ano ausente</span>}
                </div>

                <p className="m-0 text-[13px] text-text-muted">{metaText}</p>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {group.isNoAlbum ? (
                    <button
                      type="button"
                      className="library-amber-outline-btn"
                      onClick={() => onEditTracks(group.tracks)}
                    >
                      Corrigir tags das {group.tracks.length}
                    </button>
                  ) : (
                    <>
                      {onPlayTracks && (
                        <button
                          type="button"
                          className="primary-button min-h-[44px] inline-flex items-center gap-1.5 px-3.5 text-[12px]"
                          disabled={group.playableTrackIds.length === 0}
                          onClick={() => onPlayTracks(group.playableTrackIds, 0)}
                        >
                          <Play size={14} aria-hidden="true" />
                          <span>Tocar álbum</span>
                        </button>
                      )}
                      {onEnqueueTracks && (
                        <button
                          type="button"
                          className="secondary-button min-h-[44px] inline-flex items-center gap-1.5 px-3 text-[12px]"
                          disabled={group.playableTrackIds.length === 0}
                          onClick={() => onEnqueueTracks(group.playableTrackIds, "end")}
                        >
                          <ListPlus size={14} aria-hidden="true" />
                          <span>Adicionar à fila</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="secondary-button min-h-[44px] inline-flex items-center gap-1.5 px-3 text-[12px]"
                        onClick={() => onEditTracks(group.tracks)}
                      >
                        <Pencil size={14} aria-hidden="true" />
                        <span>Editar álbum</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>

            {isExpanded && group.tracks.length > ALBUM_TRACKS_VIRTUALIZE_THRESHOLD ? (
              <VirtualizedAlbumTrackList
                tracks={group.tracks}
                selectedIdSet={selectedIdSet}
                activeTrackId={activeTrackId}
                canPlay={Boolean(onPlayTracks)}
                onPlayTrack={playAlbumFromTrack}
                onToggleSelectTrack={onToggleSelectTrack}
                onEditTracks={onEditTracks}
                onReplaceTrack={onReplaceTrack}
                onRequestTrashTracks={onRequestTrashTracks}
              />
            ) : (
              <div className="grid">
                {visibleTracks.map((track) => (
                  <AlbumTrackRow
                    key={track.id}
                    track={track}
                    isSelected={selectedIdSet.has(track.id)}
                    isCurrentTrack={Boolean(activeTrackId) && activeTrackId === track.id}
                    canPlay={Boolean(onPlayTracks)}
                    onPlayTrack={playAlbumFromTrack}
                    onToggleSelectTrack={onToggleSelectTrack}
                    onEditTracks={onEditTracks}
                    onReplaceTrack={onReplaceTrack}
                    onRequestTrashTracks={onRequestTrashTracks}
                  />
                ))}
              </div>
            )}

            {hasMore && (
              <button
                type="button"
                className="secondary-button min-h-[44px] w-full text-[12px]"
                aria-expanded={isExpanded}
                onClick={() => toggleGroupExpanded(group.key)}
              >
                {isExpanded
                  ? "Mostrar menos"
                  : `Mostrar mais ${hiddenCount} ${hiddenCount === 1 ? "faixa" : "faixas"}`}
              </button>
            )}
        </section>
      </div>
    );
  };

  return (
    <div
      className="library-albums-list"
      style={
        virtualAlbums.length > 0
          ? { position: "relative", height: albumVirtualizer.getTotalSize(), width: "100%" }
          : undefined
      }
    >
      {virtualAlbums.length > 0
        ? virtualAlbums.map((vRow) => {
            const group = groups[vRow.index];
            return group ? renderAlbumCard(group, vRow.index, vRow.start) : null;
          })
        : groups.slice(0, 5).map((group, idx) => renderAlbumCard(group, idx))}
    </div>
  );
});
