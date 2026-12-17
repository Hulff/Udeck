import { memo, useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import type { Track } from "@udeck/contracts";
import { Check, MoreVertical, Music2, TriangleAlert } from "lucide-react";
import { cn } from "../../lib/cn";
import { CoverImage } from "../CoverImage";

const LONG_PRESS_MS = 420;
const MOVE_CANCEL_PX = 10;

export interface MobileTrackRowProps {
  track: Track;
  offsetY: number;
  isSelected: boolean;
  isCurrentTrack: boolean;
  selectionMode: boolean;
  durationLabel: string;
  onPlay: (trackId: string) => void;
  onToggleSelect: (trackId: string) => void;
  onLongPressSelect: (trackId: string) => void;
  onOpenActions: (track: Track) => void;
}

export const MobileTrackRow = memo(function MobileTrackRow({
  track,
  offsetY,
  isSelected,
  isCurrentTrack,
  selectionMode,
  durationLabel,
  onPlay,
  onToggleSelect,
  onLongPressSelect,
  onOpenActions,
}: MobileTrackRowProps) {
  const timerRef = useRef<number | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const didLongPressRef = useRef(false);
  const isMissing = track.status === "missing";

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startPosRef.current = null;
  };

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handlePointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    didLongPressRef.current = false;
    if (selectionMode) return;
    startPosRef.current = { x: e.clientX, y: e.clientY };
    clearTimer();
    startPosRef.current = { x: e.clientX, y: e.clientY };
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      startPosRef.current = null;
      didLongPressRef.current = true;
      onLongPressSelect(track.id);
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (e: PointerEvent<HTMLElement>) => {
    const start = startPosRef.current;
    if (!start || timerRef.current === null) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > MOVE_CANCEL_PX) {
      clearTimer();
    }
  };

  const handleClick = () => {
    if (didLongPressRef.current) {
      didLongPressRef.current = false;
      return;
    }
    if (selectionMode) {
      onToggleSelect(track.id);
      return;
    }
    if (!isMissing) {
      onPlay(track.id);
    }
  };

  const handleActionsClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    clearTimer();
    onOpenActions(track);
  };

  return (
    <article
      data-testid="mobile-track-row"
      className={cn(
        "mobile-track-row flex items-center gap-3 border-b border-border px-3 text-text select-none",
        isMissing && "opacity-60",
        isSelected && "bg-surface-raised",
      )}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: 68,
        transform: `translateY(${offsetY}px)`,
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={clearTimer}
      onPointerCancel={clearTimer}
      onPointerLeave={clearTimer}
      onClick={handleClick}
    >
      <div className="relative grid h-[48px] w-[48px] shrink-0 place-items-center overflow-hidden rounded-[8px] border border-border bg-surface">
        <CoverImage
          src={track.coverRef}
          alt=""
          className="h-full w-full object-cover"
          fallback={
            isMissing ? (
              <TriangleAlert size={18} className="text-warning" aria-hidden="true" />
            ) : (
              <Music2 size={18} className="text-text-muted" aria-hidden="true" />
            )
          }
        />
        {isSelected && (
          <span
            aria-hidden="true"
            className="absolute inset-0 grid place-items-center bg-accent text-on-accent"
          >
            <Check size={18} />
          </span>
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
        <strong
          className={cn(
            "truncate text-[14px] font-medium leading-tight",
            isCurrentTrack ? "text-accent" : "text-text",
          )}
        >
          {track.title}
        </strong>
        <span className="truncate text-[12.5px] leading-tight text-text-muted">
          {isMissing ? "Arquivo não encontrado" : track.artist || "Artista desconhecido"}
        </span>
      </div>

      <span className="shrink-0 text-[12px] text-text-muted tabular-nums">{durationLabel}</span>

      <button
        type="button"
        className="inline-grid h-[48px] w-[48px] shrink-0 place-items-center rounded-[10px] text-text-muted hover:bg-surface hover:text-text"
        aria-label={`Ações para ${track.title}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={handleActionsClick}
      >
        <MoreVertical size={18} aria-hidden="true" />
      </button>
    </article>
  );
});
