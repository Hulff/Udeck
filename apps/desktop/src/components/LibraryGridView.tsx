import { memo, useEffect, useMemo, type RefObject } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { trackHasCompleteTags, type Track } from "@udeck/contracts";
import { Music2, Plus } from "lucide-react";
import {
  formatMissingTagsTooltip,
  getGridFillerSpan,
  getMissingTagFields,
} from "../lib/libraryViews";
import { toCoverSizeUrl } from "../lib/media";
import { CoverImage } from "./CoverImage";

export interface LibraryGridViewProps {
  tracks: Track[];
  totalCount: number;
  columns: 5 | 4 | 3 | 2;
  visibleCount?: number;
  selectedIds: string[];
  activeTrackId: string | null;
  scrollElementRef?: RefObject<HTMLDivElement | null>;
  onNearEnd?: () => void;
  onToggleSelectTrack: (trackId: string) => void;
  onEditTracks: (tracks: Track[]) => void;
  onPlayTracks?: (trackIds: string[], startIndex?: number) => void;
  onNavigateNewDownload?: () => void;
}

export const LibraryGridView = memo(function LibraryGridView({
  tracks,
  totalCount,
  columns,
  visibleCount,
  selectedIds,
  activeTrackId,
  scrollElementRef,
  onNearEnd,
  onToggleSelectTrack,
  onEditTracks,
  onPlayTracks,
  onNavigateNewDownload,
}: LibraryGridViewProps) {
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const visibleTracks = useMemo(
    () => (typeof visibleCount === "number" ? tracks.slice(0, visibleCount) : tracks),
    [tracks, visibleCount],
  );
  const playableTrackIds = useMemo(
    () => tracks.filter((t) => t.status !== "missing").map((t) => t.id),
    [tracks],
  );
  const fillerSpan = getGridFillerSpan(visibleTracks.length, columns);
  const totalSlots = visibleTracks.length + (fillerSpan > 0 ? 1 : 0);
  const rowCount = Math.ceil(totalSlots / columns);

  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollElementRef?.current ?? null,
    estimateSize: () => 260,
    overscan: 3,
    initialRect: { width: 1000, height: 800 },
  });

  const virtualRows = rowVirtualizer.getVirtualItems();
  const lastVirtualRowIndex = virtualRows.length > 0 ? virtualRows[virtualRows.length - 1].index : -1;

  useEffect(() => {
    if (rowCount > 0 && lastVirtualRowIndex >= rowCount - 3) {
      onNearEnd?.();
    }
  }, [lastVirtualRowIndex, rowCount, onNearEnd]);

  const renderGridRow = (rowIndex: number, offsetY?: number) => {
    const startIdx = rowIndex * columns;
    const slice = visibleTracks.slice(startIdx, startIdx + columns);
    const hasFillerInRow = fillerSpan > 0 && rowIndex === rowCount - 1;

    return (
      <div
        key={`grid-row-${rowIndex}`}
        data-index={rowIndex}
        ref={typeof offsetY === "number" ? rowVirtualizer.measureElement : undefined}
        style={{
          display: "grid",
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gap: "16px",
          ...(typeof offsetY === "number"
            ? {
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                paddingBottom: "20px",
                transform: `translateY(${offsetY}px)`,
              }
            : { marginBottom: "20px" }),
        }}
      >
        {slice.map((track) => {
          const isMissing = track.status === "missing";
          const isSelected = selectedIdSet.has(track.id);
          const isCurrentTrack = Boolean(activeTrackId) && activeTrackId === track.id;
          const isIncomplete = !isMissing && !trackHasCompleteTags(track);
          const missingFields = isIncomplete ? getMissingTagFields(track) : [];
          const missingTooltip = formatMissingTagsTooltip(missingFields);
          const subtitle = [
            track.artist || "Artista desconhecido",
            track.album?.trim() || "",
          ]
            .filter(Boolean)
            .join(" · ");

          return (
            <article
              key={track.id}
              tabIndex={0}
              className={`library-grid-card ${isSelected ? "selected" : ""} ${isCurrentTrack ? "playing" : ""}`}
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
              <div className="library-grid-cover-wrap">
                <button
                  type="button"
                  className="library-grid-cover-inner library-grid-cover-play-btn"
                  aria-label={`Tocar ${track.title}`}
                  title={isMissing ? track.title : `Tocar ${track.title}`}
                  disabled={isMissing || !onPlayTracks}
                  onClick={() => {
                    if (isMissing || !onPlayTracks) return;
                    const idx = playableTrackIds.indexOf(track.id);
                    onPlayTracks(idx >= 0 ? playableTrackIds : [track.id], idx >= 0 ? idx : 0);
                  }}
                >
                  <CoverImage
                    src={toCoverSizeUrl(track.coverRef, "thumb")}
                    alt=""
                    className="h-full w-full object-cover"
                    fallback={<Music2 size={28} className="text-text-muted" aria-hidden="true" />}
                  />
                </button>

                <div className="library-grid-top-overlay">
                  <label className="library-grid-check-slot" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={`Selecionar ${track.title}`}
                      checked={isSelected}
                      onChange={() => onToggleSelectTrack(track.id)}
                    />
                  </label>
                  {isIncomplete && (
                    <button
                      type="button"
                      className="library-missing-pill pointer-events-auto"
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
              </div>

              <div className="min-w-0 grid gap-0.5 px-0.5">
                <strong
                  className={`truncate text-[13px] font-semibold ${isCurrentTrack ? "text-accent" : "text-text"}`}
                  title={track.title}
                >
                  {track.title}
                </strong>
                <span className="truncate text-[12px] text-text-muted" title={subtitle}>
                  {subtitle}
                  {isCurrentTrack && <span className="text-accent font-medium"> · Tocando</span>}
                </span>
              </div>
            </article>
          );
        })}

        {hasFillerInRow && (
          <button
            type="button"
            className="library-grid-filler-card"
            style={{ gridColumn: "span 1" }}
            onClick={() => onNavigateNewDownload?.()}
          >
            <Plus size={22} className="text-accent" aria-hidden="true" />
            <strong className="text-[14px] font-semibold text-text">Baixar música</strong>
            <span className="text-[12px] text-text-muted">Adicionar à biblioteca</span>
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="grid gap-3 pb-3">
      <div
        className={`library-grid ${selectedIds.length > 0 ? "library-grid-has-selection" : ""}`}
        style={
          virtualRows.length > 0
            ? { position: "relative", height: rowVirtualizer.getTotalSize(), width: "100%" }
            : { display: "block", width: "100%" }
        }
      >
        {virtualRows.length > 0
          ? virtualRows.map((vRow) => renderGridRow(vRow.index, vRow.start))
          : Array.from({ length: Math.min(rowCount, 6) }, (_, idx) => renderGridRow(idx))}
      </div>

      <div className="library-grid-footer py-2 text-center text-[12px] text-text-muted">
        {visibleTracks.length} de {totalCount} {totalCount === 1 ? "faixa" : "faixas"}
      </div>
    </div>
  );
});
