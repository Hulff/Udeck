import { memo, useMemo, useState } from "react";
import type { Track } from "@udeck/contracts";
import { Disc3, ListPlus, MoreVertical, Pencil, Play } from "lucide-react";
import { cn } from "../../lib/cn";
import { groupTracksByAlbum, type AlbumGroup } from "../../lib/libraryViews";
import { formatClock } from "../../lib/media";
import { CoverImage } from "../CoverImage";
import { MobileSheet } from "./MobileSheet";

export interface MobileAlbumsViewProps {
  tracks: Track[];
  activeTrackId?: string | null;
  onPlayTracks?: (trackIds: string[], startIndex?: number) => void;
  onEnqueueTracks?: (trackIds: string[], mode: "end" | "next") => void;
  onOpenActions: (track: Track) => void;
  onEditTracks?: (tracks: Track[]) => void;
}

export const MobileAlbumsView = memo(function MobileAlbumsView({
  tracks,
  activeTrackId,
  onPlayTracks,
  onEnqueueTracks,
  onOpenActions,
  onEditTracks,
}: MobileAlbumsViewProps) {
  const groups = useMemo(() => groupTracksByAlbum(tracks), [tracks]);
  const [openAlbumKey, setOpenAlbumKey] = useState<string | null>(null);

  const activeAlbum: AlbumGroup | null = useMemo(
    () => (openAlbumKey ? groups.find((g) => g.key === openAlbumKey) ?? null : null),
    [groups, openAlbumKey],
  );

  if (groups.length === 0) return null;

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
          return (
            <button
              key={group.key}
              type="button"
              onClick={() => setOpenAlbumKey(group.key)}
              data-testid="mobile-album-card"
              className={cn(
                "flex flex-col overflow-hidden rounded-[12px] border bg-surface text-left transition-colors active:bg-surface-raised",
                isPlayingAlbum ? "border-accent" : "border-border",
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
                {group.year && (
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
        onClose={() => setOpenAlbumKey(null)}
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
              {activeAlbum.isNoAlbum && onEditTracks && activeAlbum.tracks.length > 0 && (
                <button
                  type="button"
                  className="secondary-button inline-flex min-h-[44px] items-center justify-center gap-1.5 px-3.5 text-[13px]"
                  onClick={() => {
                    setOpenAlbumKey(null);
                    onEditTracks(activeAlbum.tracks);
                  }}
                >
                  <Pencil size={15} aria-hidden="true" />
                  <span>Editar tags</span>
                </button>
              )}
            </div>

            <ul className="flex flex-col divide-y divide-border">
              {activeAlbum.tracks.map((track, idx) => {
                const isMissing = track.status === "missing";
                const isCurrent = Boolean(activeTrackId) && track.id === activeTrackId;
                const trackNum = track.track_number ?? idx + 1;
                return (
                  <li key={track.id} className="flex min-h-[54px] items-center gap-2 py-1.5">
                    <button
                      type="button"
                      disabled={isMissing}
                      onClick={() => {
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
                      <span className="w-6 shrink-0 text-center text-[12px] text-text-muted tabular-nums">
                        {trackNum}
                      </span>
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
