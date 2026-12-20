import { memo, useMemo, useRef, useState } from "react";
import type { Track } from "@udeck/contracts";
import { ListPlus, MoreVertical, Play, Users } from "lucide-react";
import { cn } from "../../lib/cn";
import { groupTracksByArtist, type ArtistGroup } from "../../lib/libraryViews";
import { formatClock } from "../../lib/media";
import { CoverImage } from "../CoverImage";
import { MobileSheet } from "./MobileSheet";

export interface MobileArtistsViewProps {
  tracks: Track[];
  activeTrackId?: string | null;
  onPlayTracks?: (trackIds: string[], startIndex: number) => void;
  onEnqueueTracks?: (trackIds: string[], mode: "next" | "end") => void;
  onOpenActions: (track: Track) => void;
}

export const MobileArtistsView = memo(function MobileArtistsView({
  tracks,
  activeTrackId,
  onPlayTracks,
  onEnqueueTracks,
  onOpenActions,
}: MobileArtistsViewProps) {
  const groups = useMemo(() => groupTracksByArtist(tracks), [tracks]);
  const [openArtistKey, setOpenArtistKey] = useState<string | null>(null);
  const closedAtRef = useRef(0);

  const activeArtist: ArtistGroup | null = useMemo(
    () => (openArtistKey ? groups.find((g) => g.key === openArtistKey) ?? null : null),
    [groups, openArtistKey],
  );

  if (groups.length === 0) return null;

  const closeArtistSheet = () => {
    closedAtRef.current = Date.now();
    setOpenArtistKey(null);
  };

  return (
    <>
      <div
        className="grid grid-cols-2 gap-3 px-4 pt-2 pb-6 sm:grid-cols-3 lg:grid-cols-4"
        data-testid="mobile-artists-grid"
      >
        {groups.map((group) => {
          const isPlayingArtist = Boolean(
            activeTrackId && group.tracks.some((t) => t.id === activeTrackId),
          );
          const countLabel = `${group.tracks.length} ${group.tracks.length === 1 ? "faixa" : "faixas"}`;
          const albumLabel =
            group.albumCount > 0
              ? `${group.albumCount} ${group.albumCount === 1 ? "álbum" : "álbuns"}`
              : null;

          return (
            <button
              key={group.key}
              type="button"
              data-testid="mobile-artist-card"
              onClick={() => {
                if (Date.now() - closedAtRef.current < 350) return;
                setOpenArtistKey(group.key);
              }}
              className={cn(
                "flex flex-col items-center gap-2 rounded-[12px] border bg-surface p-3 text-center transition-colors active:bg-surface-raised",
                isPlayingArtist ? "border-accent" : "border-border",
              )}
            >
              <div className="relative aspect-square w-24 overflow-hidden rounded-full border border-border-strong bg-bg">
                <CoverImage
                  src={group.coverRef}
                  alt={group.name}
                  className="absolute inset-0 h-full w-full object-cover"
                  fallback={
                    <div className="grid h-full w-full place-items-center text-text-muted">
                      <Users size={28} aria-hidden="true" />
                    </div>
                  }
                />
              </div>
              <div className="flex w-full min-w-0 flex-col gap-0.5">
                <strong
                  className={cn(
                    "truncate text-[13.5px] font-semibold leading-tight",
                    isPlayingArtist ? "text-accent" : "text-text",
                  )}
                >
                  {group.name}
                </strong>
                <span className="truncate text-[11.5px] text-text-muted tabular-nums">
                  {[countLabel, albumLabel].filter(Boolean).join(" · ")}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      <MobileSheet
        open={Boolean(activeArtist)}
        onClose={closeArtistSheet}
        title={activeArtist?.name ?? ""}
        subtitle={
          activeArtist
            ? [
                `${activeArtist.tracks.length} ${activeArtist.tracks.length === 1 ? "faixa" : "faixas"}`,
                activeArtist.albumCount > 0
                  ? `${activeArtist.albumCount} ${activeArtist.albumCount === 1 ? "álbum" : "álbuns"}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")
            : undefined
        }
        maxHeight="82dvh"
        testId="mobile-artist-sheet"
      >
        {activeArtist && (
          <div className="flex flex-col gap-3 px-4 pt-3 pb-6">
            <div className="flex flex-wrap gap-2">
              {onPlayTracks && activeArtist.playableTrackIds.length > 0 && (
                <button
                  type="button"
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-[10px] bg-accent px-4 text-[13px] font-semibold text-on-accent"
                  onClick={() => {
                    onPlayTracks(activeArtist.playableTrackIds, 0);
                    closeArtistSheet();
                  }}
                >
                  <Play size={16} aria-hidden="true" />
                  <span>Tocar tudo</span>
                </button>
              )}
              {onEnqueueTracks && activeArtist.playableTrackIds.length > 0 && (
                <button
                  type="button"
                  className="secondary-button inline-flex min-h-[44px] items-center justify-center gap-1.5 px-3.5 text-[13px]"
                  onClick={() => {
                    onEnqueueTracks(activeArtist.playableTrackIds, "end");
                    closeArtistSheet();
                  }}
                >
                  <ListPlus size={16} aria-hidden="true" />
                  <span>Adicionar à fila</span>
                </button>
              )}
            </div>

            <ul className="flex flex-col divide-y divide-border">
              {activeArtist.tracks.map((track) => {
                const isMissing = track.status === "missing";
                const isCurrent = Boolean(activeTrackId) && track.id === activeTrackId;
                return (
                  <li key={track.id} className="flex min-h-[54px] items-center gap-2 py-1.5">
                    <button
                      type="button"
                      disabled={isMissing}
                      onClick={() => {
                        if (!onPlayTracks || isMissing) return;
                        const playIdx = activeArtist.playableTrackIds.indexOf(track.id);
                        if (playIdx >= 0) {
                          onPlayTracks(activeArtist.playableTrackIds, playIdx);
                        } else {
                          onPlayTracks([track.id], 0);
                        }
                        closeArtistSheet();
                      }}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:opacity-50"
                    >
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
                          {isMissing
                            ? "Arquivo não encontrado"
                            : track.album?.trim() || "Sem álbum"}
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
