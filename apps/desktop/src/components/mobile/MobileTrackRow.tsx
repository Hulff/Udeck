import { memo, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import type { Track } from "@udeck/contracts";
import { Check, Disc3, ListPlus, MoreVertical, TriangleAlert } from "lucide-react";
import { cn } from "../../lib/cn";
import { CoverImage } from "../CoverImage";

const LONG_PRESS_MS = 420;
const MOVE_CANCEL_PX = 10;
const SWIPE_THRESHOLD_PX = 84;
const SWIPE_MAX_PX = 112;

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
  onSwipeEnqueue?: (track: Track) => void;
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
  onSwipeEnqueue,
}: MobileTrackRowProps) {
  const timerRef = useRef<number | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const didLongPressRef = useRef(false);
  const swipingRef = useRef(false);
  const swipeOffsetRef = useRef(0);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const isMissing = track.status === "missing";

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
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
    swipingRef.current = false;
    swipeOffsetRef.current = 0;
    startPosRef.current = { x: e.clientX, y: e.clientY };

    if (!selectionMode) {
      clearTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        startPosRef.current = null;
        didLongPressRef.current = true;
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          navigator.vibrate(12);
        }
        onLongPressSelect(track.id);
      }, LONG_PRESS_MS);
    }
  };

  const handlePointerMove = (e: PointerEvent<HTMLElement>) => {
    const start = startPosRef.current;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.hypot(dx, dy) > MOVE_CANCEL_PX) {
      clearTimer();
    }
    if (!selectionMode && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.25) {
      swipingRef.current = true;
      const clamped = Math.max(-SWIPE_MAX_PX, Math.min(SWIPE_MAX_PX, dx));
      swipeOffsetRef.current = clamped;
      setSwipeOffset(clamped);
    }
  };

  const finishPointer = () => {
    clearTimer();
    startPosRef.current = null;
    if (swipingRef.current) {
      const offset = swipeOffsetRef.current;
      swipingRef.current = false;
      swipeOffsetRef.current = 0;
      setSwipeOffset(0);
      if (offset >= SWIPE_THRESHOLD_PX && !isMissing && onSwipeEnqueue) {
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          navigator.vibrate(12);
        }
        onSwipeEnqueue(track);
      } else if (offset <= -SWIPE_THRESHOLD_PX) {
        onOpenActions(track);
      }
      didLongPressRef.current = true;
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
    <div
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: 68,
        transform: `translateY(${offsetY}px)`,
      }}
      className="overflow-hidden border-b border-border"
    >
      {swipeOffset !== 0 && (
        <div
          aria-hidden="true"
          className={cn(
            "absolute inset-0 flex items-center px-5",
            swipeOffset > 0 ? "justify-start bg-accent/15 text-accent" : "justify-end bg-surface-raised text-text",
          )}
        >
          {swipeOffset > 0 ? <ListPlus size={18} /> : <MoreVertical size={18} />}
        </div>
      )}

      <article
        data-testid="mobile-track-row"
        className={cn(
          "mobile-track-row relative flex h-full w-full items-center gap-3 bg-bg pl-4 pr-2 text-text select-none",
          isMissing && "opacity-60",
          isSelected && "bg-surface-raised",
        )}
        style={{
          transform: swipeOffset !== 0 ? `translateX(${swipeOffset}px)` : undefined,
          transition: swipingRef.current ? "none" : "transform 160ms ease-out",
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        onClick={handleClick}
      >
        <div className="relative grid h-[48px] w-[48px] shrink-0 place-items-center overflow-hidden rounded-[8px] border border-border bg-surface">
          <CoverImage
            src={track.coverRef}
            alt=""
            className="h-full w-full object-cover"
            fallback={
              isMissing ? (
                <TriangleAlert size={18} className="text-text-muted" aria-hidden="true" />
              ) : (
                <Disc3 size={18} className="text-text-muted" aria-hidden="true" />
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
    </div>
  );
});
