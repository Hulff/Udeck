import { useMemo } from "react";
import { trackHasCompleteTags, type Track } from "@udeck/contracts";
import { Music2, Play, Plus } from "lucide-react";
import {
  formatMissingTagsTooltip,
  getGridFillerSpan,
  getMissingTagFields,
} from "../lib/libraryViews";
import { resolveSafeCoverUrl } from "../lib/media";

export interface LibraryGridViewProps {
  tracks: Track[];
  totalCount: number;
  columns: 5 | 4 | 3 | 2;
  visibleCount: number;
  selectedIds: string[];
  activeTrackId: string | null;
  onToggleSelectTrack: (trackId: string) => void;
  onEditTracks: (tracks: Track[]) => void;
  onPlayTracks?: (trackIds: string[], startIndex?: number) => void;
  onNavigateNewDownload?: () => void;
}

export function LibraryGridView({
  tracks,
  totalCount,
  columns,
  visibleCount,
  selectedIds,
  activeTrackId,
  onToggleSelectTrack,
  onEditTracks,
  onPlayTracks,
  onNavigateNewDownload,
}: LibraryGridViewProps) {
  const visibleTracks = useMemo(() => tracks.slice(0, visibleCount), [tracks, visibleCount]);
  const playableTrackIds = useMemo(
    () => tracks.filter((t) => t.status !== "missing").map((t) => t.id),
    [tracks]
  );
  const fillerSpan = getGridFillerSpan(visibleTracks.length, columns);

  return (
    <div className="grid gap-3 pb-3">
      <div
        className={`library-grid ${selectedIds.length > 0 ? "library-grid-has-selection" : ""}`}
        style={{
          display: "grid",
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gap: "20px 16px",
        }}
      >
        {visibleTracks.map((track) => {
          const isMissing = track.status === "missing";
          const isSelected = selectedIds.includes(track.id);
          const isCurrentTrack = Boolean(activeTrackId) && activeTrackId === track.id;
          const isIncomplete = !isMissing && !trackHasCompleteTags(track);
          const missingFields = isIncomplete ? getMissingTagFields(track) : [];
          const missingTooltip = formatMissingTagsTooltip(missingFields);
          const coverImageSrc = resolveSafeCoverUrl(track.coverRef);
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
                <div className="library-grid-cover-inner">
                  {coverImageSrc ? (
                    <img src={coverImageSrc} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <Music2 size={28} className="text-text-muted" aria-hidden="true" />
                  )}
                </div>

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

                {!isMissing && onPlayTracks && (
                  <button
                    type="button"
                    className="library-grid-play-btn"
                    aria-label={`Tocar ${track.title}`}
                    title={`Tocar ${track.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      const idx = playableTrackIds.indexOf(track.id);
                      onPlayTracks(idx >= 0 ? playableTrackIds : [track.id], idx >= 0 ? idx : 0);
                    }}
                  >
                    <Play size={16} fill="currentColor" aria-hidden="true" />
                  </button>
                )}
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

        {fillerSpan > 0 && (
          <button
            type="button"
            className="library-grid-filler-card"
            style={{ gridColumn: `span ${fillerSpan}` }}
            onClick={() => onNavigateNewDownload?.()}
          >
            <Plus size={22} className="text-accent" aria-hidden="true" />
            <strong className="text-[14px] font-semibold text-text">Baixar música</strong>
            <span className="text-[12px] text-text-muted">Adicionar à biblioteca</span>
          </button>
        )}
      </div>

      <div className="library-grid-footer py-2 text-center text-[12px] text-text-muted">
        {visibleTracks.length} de {totalCount} {totalCount === 1 ? "faixa" : "faixas"}
      </div>
    </div>
  );
}
