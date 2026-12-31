import { memo, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from "react";
import type { Track } from "@udeck/contracts";
import { Check, Disc3, ListPlus, MoreVertical, TriangleAlert } from "lucide-react";
import { cn } from "../../lib/cn";
import { toCoverSizeUrl } from "../../lib/media";
import { DeferredCover } from "../DeferredCover";

const LONG_PRESS_MS = 420;
const MOVE_CANCEL_PX = 10;
const SWIPE_THRESHOLD_RATIO = 0.35;
const MIN_SWIPE_THRESHOLD_PX = 72;
const FALLBACK_SWIPE_THRESHOLD_PX = 84;

export interface MobileTrackRowProps {
  track: Track;
  offsetY: number;
  isSelected: boolean;
  isCurrentTrack: boolean;
  selectionMode: boolean;
  isScrolling?: boolean;
  durationLabel: string;
  onPlay: (trackId: string) => void;
  onToggleSelect: (trackId: string) => void;
  onLongPressSelect: (trackId: string) => void;
  onOpenActions: (track: Track) => void;
  onSwipeEnqueue?: (track: Track) => void;
  entranceIndex?: number;
}

export const MobileTrackRow = memo(function MobileTrackRow({
  track,
  offsetY,
  isSelected,
  isCurrentTrack,
  selectionMode,
  isScrolling = false,
  durationLabel,
  onPlay,
  onToggleSelect,
  onLongPressSelect,
  onOpenActions,
  onSwipeEnqueue,
  entranceIndex,
}: MobileTrackRowProps) {
  const timerRef = useRef<number | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const didLongPressRef = useRef(false);
  const swipingRef = useRef(false);
  const swipeOffsetRef = useRef(0);
  const rowWidthRef = useRef(0);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const isMissing = track.status === "missing";
  const swipeThreshold =
    rowWidthRef.current > 0
      ? Math.max(MIN_SWIPE_THRESHOLD_PX, Math.round(rowWidthRef.current * SWIPE_THRESHOLD_RATIO))
      : FALLBACK_SWIPE_THRESHOLD_PX;

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    const el = articleRef.current;
    if (!el) return;

    const onTouchStart = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      touchStartRef.current = { x: t.clientX, y: t.clientY };
    };
    const onTouchMove = (e: TouchEvent) => {
      const start = touchStartRef.current;
      const t = e.touches[0];
      if (!start || !t || selectionMode) return;
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        e.preventDefault();
      }
    };
    const onTouchEnd = () => {
      touchStartRef.current = null;
    };

    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });

    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, [selectionMode]);

  const handlePointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    didLongPressRef.current = false;
    swipingRef.current = false;
    swipeOffsetRef.current = 0;
    rowWidthRef.current = e.currentTarget.clientWidth;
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
    if (!selectionMode && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.15) {
      if (!swipingRef.current) {
        swipingRef.current = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
      const maxSwipe =
        rowWidthRef.current > 0
          ? Math.max(140, Math.round(rowWidthRef.current * 0.5))
          : 140;
      const clamped = Math.max(-maxSwipe, Math.min(maxSwipe, dx));
      swipeOffsetRef.current = clamped;
      setSwipeOffset(clamped);
    }
  };

  const finishPointer = (e: PointerEvent<HTMLElement>) => {
    clearTimer();
    startPosRef.current = null;
    if (swipingRef.current) {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
      const offset = swipeOffsetRef.current;
      const threshold =
        rowWidthRef.current > 0
          ? Math.max(MIN_SWIPE_THRESHOLD_PX, Math.round(rowWidthRef.current * SWIPE_THRESHOLD_RATIO))
          : FALLBACK_SWIPE_THRESHOLD_PX;
      swipingRef.current = false;
      swipeOffsetRef.current = 0;
      setSwipeOffset(0);
      if (offset >= threshold && !isMissing && onSwipeEnqueue) {
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          navigator.vibrate(12);
        }
        onSwipeEnqueue(track);
      } else if (offset <= -threshold) {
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

  const hasEntrance = entranceIndex !== undefined && entranceIndex >= 0 && entranceIndex < 8;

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
      <div
        className={cn("relative h-full w-full", hasEntrance && "enter-el")}
        style={
          hasEntrance
            ? ({ "--ex": "0px", "--ey": "12px", "--ed": `${90 + entranceIndex * 38}ms` } as CSSProperties)
            : undefined
        }
      >
      {swipeOffset !== 0 && (
        <div
          aria-hidden="true"
          className={cn(
            "absolute inset-0 flex items-center gap-2 px-5 text-[12.5px] font-semibold transition-colors",
            swipeOffset > 0
              ? swipeOffset >= swipeThreshold
                ? "justify-start bg-accent/25 text-accent"
                : "justify-start bg-accent/12 text-accent/80"
              : "justify-end bg-surface-raised text-text",
          )}
        >
          {swipeOffset > 0 ? (
            <>
              <ListPlus size={18} />
              <span>Adicionar à fila</span>
            </>
          ) : (
            <MoreVertical size={18} />
          )}
        </div>
      )}

      <article
        ref={articleRef}
        data-testid="mobile-track-row"
        className={cn(
          "mobile-track-row relative flex h-full w-full items-center gap-3 bg-bg pl-4 pr-2 text-text select-none touch-pan-y",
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
        {selectionMode && (
          <span
            aria-hidden="true"
            className={cn(
              "grid h-5 w-5 shrink-0 place-items-center rounded-full border transition-colors",
              isSelected
                ? "border-accent bg-accent text-on-accent"
                : "border-border-strong bg-surface",
            )}
          >
            {isSelected && <Check size={13} />}
          </span>
        )}
        <div className="relative grid h-[48px] w-[48px] shrink-0 place-items-center overflow-hidden rounded-[8px] border border-border bg-surface">
          <DeferredCover
            src={toCoverSizeUrl(track.coverRef, "thumb")}
            alt=""
            size={48}
            isScrolling={isScrolling}
            className="rounded-[8px] border-0"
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
    </div>
  );
});
