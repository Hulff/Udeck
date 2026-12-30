import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, MouseEvent, PointerEvent, WheelEvent } from "react";
import { Disc3, ListMusic, Trash2 } from "lucide-react";
import { cn } from "../../../lib/cn";
import { formatClock, toCoverSizeUrl } from "../../../lib/media";
import type { QueueItemInput } from "../../../lib/playbackClock";
import { DeferredCover } from "../../DeferredCover";
import { InfoTipButton } from "../ActionMenu";

const SLOT_W = 68;
const OVERSCAN_SLOTS = 5;
const FALLBACK_VIEWPORT_W = 390;
const REORDER_LONG_PRESS_MS = 250;
const SWIPE_DELETE_THRESHOLD_PX = -56;
const MOUSE_MOVE_SLOP_PX = 8;
const TOUCH_MOVE_SLOP_PX = 14;

const MAX_SHUFFLE_ANIMATED_COVERS = 6;

export interface VinylQueueShelfProps {
  queue: QueueItemInput[];
  curIdx: number;
  isPlaying: boolean;
  consume: boolean;
  canRestoreOrder?: boolean;
  shuffleSeq?: number;
  resolveCoverRef?: (item: QueueItemInput) => string | null;
  onTogglePlayPause: () => void;
  onPlayIndex: (index: number) => void;
  onToggleConsume: () => void;
  onRestoreOrder?: () => void;
  onClearQueue: () => void;
  onMoveQueueItem?: (fromPosition: number, toPosition: number) => void;
  onRemoveQueueItem?: (position: number) => void;
}

type ShuffleAnimPhase = "idle" | "gather" | "split" | "distribute" | "fade";

export const VinylQueueShelf = memo(function VinylQueueShelf({
  queue,
  curIdx,
  isPlaying,
  consume,
  canRestoreOrder = false,
  shuffleSeq = 0,
  resolveCoverRef,
  onTogglePlayPause,
  onPlayIndex,
  onToggleConsume,
  onRestoreOrder,
  onClearQueue,
  onMoveQueueItem,
  onRemoveQueueItem,
}: VinylQueueShelfProps) {
  const safeCurIdx = queue.length === 0 ? -1 : curIdx >= 0 && curIdx < queue.length ? curIdx : 0;
  const [focusedIdx, setFocusedIdx] = useState<number>(() => Math.max(0, safeCurIdx));
  const [isMouseDragging, setIsMouseDragging] = useState(false);
  const [reorderFromIdx, setReorderFromIdx] = useState<number | null>(null);
  const [reorderToIdx, setReorderToIdx] = useState<number | null>(null);
  const [reorderDeltaX, setReorderDeltaX] = useState(0);
  const [swipeDeleteIdx, setSwipeDeleteIdx] = useState<number | null>(null);
  const [swipeDeleteOffset, setSwipeDeleteOffset] = useState(0);
  const [isRailScrolling, setIsRailScrolling] = useState(false);
  const [consumeInfoOpen, setConsumeInfoOpen] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [shufflePhase, setShufflePhase] = useState<ShuffleAnimPhase>("idle");
  const shuffleTimersRef = useRef<number[]>([]);
  const [windowRange, setWindowRange] = useState<{ start: number; end: number }>(() => {
    const center = Math.max(0, safeCurIdx);
    const half = Math.ceil(FALLBACK_VIEWPORT_W / SLOT_W / 2) + OVERSCAN_SLOTS;
    return {
      start: Math.max(0, center - half),
      end: Math.min(Math.max(0, queue.length - 1), center + half),
    };
  });

  const railRef = useRef<HTMLDivElement | null>(null);
  const innerRailRef = useRef<HTMLDivElement | null>(null);
  const slotRefs = useRef<(HTMLDivElement | null)[]>([]);
  const vinylRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const rafRef = useRef<number | null>(null);
  const scrollIdleTimerRef = useRef<number | null>(null);
  const focusedIdxRef = useRef(focusedIdx);
  focusedIdxRef.current = focusedIdx;

  const dragStateRef = useRef<{
    active: boolean;
    startX: number;
    startScrollLeft: number;
    moved: boolean;
  }>({ active: false, startX: 0, startScrollLeft: 0, moved: false });

  const slotGestureRef = useRef<{
    active: boolean;
    idx: number;
    pointerId: number;
    pointerType: string;
    startX: number;
    startY: number;
    mode: "pending" | "reorder" | "swipe_up" | "cancelled";
    suppressClick: boolean;
    timer: number | null;
    slotCenters: number[];
  }>({
    active: false,
    idx: -1,
    pointerId: -1,
    pointerType: "mouse",
    startX: 0,
    startY: 0,
    mode: "pending",
    suppressClick: false,
    timer: null,
    slotCenters: [],
  });

  const clearSlotTimer = useCallback(() => {
    if (slotGestureRef.current.timer !== null) {
      window.clearTimeout(slotGestureRef.current.timer);
      slotGestureRef.current.timer = null;
    }
  }, []);

  const visibleIndices = useMemo(() => {
    if (queue.length === 0) return [];
    const set = new Set<number>();
    const lo = Math.max(0, Math.min(queue.length - 1, windowRange.start));
    const hi = Math.max(lo, Math.min(queue.length - 1, windowRange.end));
    for (let i = lo; i <= hi; i += 1) {
      set.add(i);
    }
    for (const pinned of [safeCurIdx, focusedIdx, reorderFromIdx, swipeDeleteIdx]) {
      if (pinned !== null && pinned >= 0 && pinned < queue.length) {
        set.add(pinned);
      }
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [queue.length, windowRange.start, windowRange.end, safeCurIdx, focusedIdx, reorderFromIdx, swipeDeleteIdx]);

  const visibleIndicesRef = useRef<number[]>([]);
  visibleIndicesRef.current = visibleIndices;

  const updateWindowFromRail = useCallback(() => {
    const rail = railRef.current;
    if (queue.length === 0) {
      setWindowRange({ start: 0, end: 0 });
      return;
    }
    const viewportW = rail && rail.clientWidth > 0 ? rail.clientWidth : FALLBACK_VIEWPORT_W;
    const scrollLeft = rail ? rail.scrollLeft : Math.max(0, focusedIdxRef.current * SLOT_W);
    const centerIdx = scrollLeft / SLOT_W;
    const half = Math.ceil(viewportW / SLOT_W / 2) + OVERSCAN_SLOTS;
    const start = Math.max(0, Math.floor(centerIdx) - half);
    const end = Math.min(queue.length - 1, Math.ceil(centerIdx) + half);
    setWindowRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, [queue.length]);

  const apply3DTransforms = useCallback(() => {
    const rail = railRef.current;
    if (!rail) return;
    if (slotGestureRef.current.mode === "reorder" || slotGestureRef.current.mode === "swipe_up") {
      return;
    }
    let bestIdx = focusedIdxRef.current;
    let bestDist = Infinity;

    for (const i of visibleIndicesRef.current) {
      const slot = slotRefs.current[i];
      if (!slot) continue;
      // .vq-rail uses padding-inline: calc(50% - SLOT_W / 2), so scrollLeft === i * SLOT_W centers slot i.
      const d = (i * SLOT_W - rail.scrollLeft) / SLOT_W;
      const absD = Math.abs(d);

      if (absD < bestDist) {
        bestDist = absD;
        bestIdx = i;
      }

      const isCentered = absD < 0.48;
      const isPlayingItem = i === safeCurIdx;
      const isPlayed = safeCurIdx >= 0 && i < safeCurIdx;

      let rotateY = 0;
      let scale = 1.15;
      let translateY = -14;
      let translateX = 0;
      let zIndex = 20;
      let opacity = 1;

      if (!isCentered) {
        rotateY = Math.max(-14, Math.min(14, -d * 7));
        scale = Math.max(0.76, 0.94 - absD * 0.12);
        translateY = 0;
        translateX = -Math.sign(d) * Math.min(10, absD * 4);
        zIndex = Math.max(1, 18 - Math.round(absD * 3));
        opacity = Math.max(0.42, 1 - absD * 0.18);
        if (isPlayed) {
          opacity *= 0.78;
        }
      }

      slot.style.transform = `translate3d(${translateX.toFixed(1)}px, ${translateY}px, 0) scale(${scale.toFixed(3)}) rotateY(${rotateY.toFixed(1)}deg)`;
      slot.style.zIndex = String(zIndex);
      slot.style.opacity = opacity.toFixed(2);

      const vinyl = vinylRefs.current[i];
      if (vinyl) {
        const vinylY = isCentered ? (isPlayingItem ? -25 : -22) : isPlayingItem ? -16 : 0;
        vinyl.style.transform = `translate3d(0, ${vinylY}px, 0)`;
      }
    }

    if (rail.clientWidth > 0 && queue.length > 0 && bestIdx !== focusedIdxRef.current) {
      focusedIdxRef.current = bestIdx;
      setFocusedIdx(bestIdx);
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        navigator.vibrate(4);
      }
    }
  }, [queue.length, safeCurIdx]);

  const scheduleTransformUpdate = useCallback(() => {
    updateWindowFromRail();
    setIsRailScrolling(true);
    if (scrollIdleTimerRef.current !== null) {
      window.clearTimeout(scrollIdleTimerRef.current);
    }
    scrollIdleTimerRef.current = window.setTimeout(() => {
      scrollIdleTimerRef.current = null;
      setIsRailScrolling(false);
    }, 120);
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      apply3DTransforms();
    });
  }, [apply3DTransforms, updateWindowFromRail]);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const onTouchMove = (e: TouchEvent) => {
      const mode = slotGestureRef.current.mode;
      if (mode === "reorder" || mode === "swipe_up") {
        e.preventDefault();
      }
    };
    rail.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => rail.removeEventListener("touchmove", onTouchMove);
  }, [queue.length]);

  useEffect(() => {
    if (!shuffleSeq || shuffleSeq <= 0 || queue.length <= 1) {
      return;
    }
    for (const t of shuffleTimersRef.current) {
      window.clearTimeout(t);
    }
    shuffleTimersRef.current = [];

    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reducedMotion) {
      setShufflePhase("fade");
      const tEnd = window.setTimeout(() => {
        setShufflePhase("idle");
      }, 200);
      shuffleTimersRef.current = [tEnd];
      return () => {
        window.clearTimeout(tEnd);
      };
    }

    setShufflePhase("gather");
    const tSplit = window.setTimeout(() => setShufflePhase("split"), 150);
    const tDist = window.setTimeout(() => setShufflePhase("distribute"), 400);
    const tIdle = window.setTimeout(() => setShufflePhase("idle"), 600);
    shuffleTimersRef.current = [tSplit, tDist, tIdle];

    return () => {
      window.clearTimeout(tSplit);
      window.clearTimeout(tDist);
      window.clearTimeout(tIdle);
    };
  }, [shuffleSeq, queue.length]);

  useEffect(() => {
    return () => {
      clearSlotTimer();
      for (const t of shuffleTimersRef.current) {
        window.clearTimeout(t);
      }
      if (scrollIdleTimerRef.current !== null) {
        window.clearTimeout(scrollIdleTimerRef.current);
      }
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, [clearSlotTimer]);

  const scrollToIndex = useCallback((idx: number, smooth = true) => {
    const rail = railRef.current;
    if (idx >= 0 && idx < queue.length) {
      focusedIdxRef.current = idx;
      setFocusedIdx(idx);
    }
    if (!rail || idx < 0) return;
    const targetLeft = idx * SLOT_W;
    rail.scrollTo({
      left: Math.max(0, targetLeft),
      behavior: smooth ? "smooth" : "auto",
    });
    updateWindowFromRail();
  }, [queue.length, updateWindowFromRail]);

  // Clamp focusedIdx when queue shrinks
  useEffect(() => {
    if (queue.length === 0) {
      setFocusedIdx(0);
      return;
    }
    setFocusedIdx((prev) => Math.min(prev, queue.length - 1));
  }, [queue.length]);

  // Center on current playing track when track changes
  useEffect(() => {
    if (safeCurIdx < 0) return;
    setFocusedIdx(safeCurIdx);
    focusedIdxRef.current = safeCurIdx;
    const id = window.requestAnimationFrame(() => {
      scrollToIndex(safeCurIdx, true);
      apply3DTransforms();
    });
    return () => window.cancelAnimationFrame(id);
  }, [safeCurIdx, scrollToIndex, apply3DTransforms]);

  useEffect(() => {
    if (reorderFromIdx === null && swipeDeleteIdx === null) {
      apply3DTransforms();
    }
  }, [queue, reorderFromIdx, swipeDeleteIdx, apply3DTransforms]);

  const resolveDropIndexFromClientX = (clientX: number, fallbackIdx: number): number => {
    const centers = slotGestureRef.current.slotCenters;
    if (centers.length === queue.length && queue.length > 0) {
      let bestIdx = fallbackIdx;
      let bestDist = Infinity;
      for (let i = 0; i < centers.length; i += 1) {
        const dist = Math.abs(clientX - centers[i]);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      return bestIdx;
    }
    const dx = clientX - slotGestureRef.current.startX;
    const stepDelta = Math.round(dx / SLOT_W);
    return Math.max(0, Math.min(queue.length - 1, fallbackIdx + stepDelta));
  };

  const handleSlotPointerDown = (idx: number, e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    clearSlotTimer();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    slotGestureRef.current = {
      active: true,
      idx,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      startX: e.clientX,
      startY: e.clientY,
      mode: "pending",
      suppressClick: false,
      slotCenters: [],
      timer: onMoveQueueItem
        ? window.setTimeout(() => {
            slotGestureRef.current.timer = null;
            if (!slotGestureRef.current.active || slotGestureRef.current.mode !== "pending") return;
            dragStateRef.current.active = false;
            setIsMouseDragging(false);

            const innerRect = innerRailRef.current?.getBoundingClientRect() ?? null;
            const centers: number[] = [];
            let hasLayout = true;
            if (innerRect && innerRect.width > 0) {
              // innerRailRef sits inside .vq-rail's padding-inline and scrolls with rail.scrollLeft,
              // so innerRect.left + i * SLOT_W + SLOT_W / 2 is the exact un-transformed center of slot i.
              for (let i = 0; i < queue.length; i += 1) {
                centers.push(innerRect.left + i * SLOT_W + SLOT_W / 2);
              }
            } else {
              for (let i = 0; i < queue.length; i += 1) {
                const el = slotRefs.current[i];
                if (!el) {
                  hasLayout = false;
                  break;
                }
                const rect = el.getBoundingClientRect();
                if (rect.width <= 0) {
                  hasLayout = false;
                  break;
                }
                centers.push(rect.left + rect.width / 2);
              }
            }
            slotGestureRef.current.slotCenters = hasLayout ? centers : [];
            slotGestureRef.current.mode = "reorder";
            slotGestureRef.current.suppressClick = true;
            setReorderDeltaX(0);
            setReorderFromIdx(idx);
            setReorderToIdx(idx);
            if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
              navigator.vibrate(10);
            }
          }, REORDER_LONG_PRESS_MS)
        : null,
    };
  };

  const handleSlotPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const g = slotGestureRef.current;
    if (!g.active) return;
    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;

    if (g.mode === "reorder") {
      e.preventDefault();
      e.stopPropagation();
      setReorderDeltaX(dx);
      const target = resolveDropIndexFromClientX(e.clientX, g.idx);
      setReorderToIdx(target);
      return;
    }

    if (g.mode === "pending") {
      if (dy < -12 && Math.abs(dy) > Math.abs(dx) * 1.25 && onRemoveQueueItem) {
        clearSlotTimer();
        g.mode = "swipe_up";
        g.suppressClick = true;
        setSwipeDeleteIdx(g.idx);
        setSwipeDeleteOffset(Math.max(-110, dy));
        return;
      }
      const slop = g.pointerType === "touch" ? TOUCH_MOVE_SLOP_PX : MOUSE_MOVE_SLOP_PX;
      if (Math.hypot(dx, dy) > slop) {
        clearSlotTimer();
        g.mode = "cancelled";
      }
    } else if (g.mode === "swipe_up") {
      e.preventDefault();
      e.stopPropagation();
      setSwipeDeleteOffset(Math.min(0, Math.max(-110, dy)));
    }
  };

  const finishSlotGesture = (e: PointerEvent<HTMLDivElement>) => {
    const g = slotGestureRef.current;
    if (!g.active) return;
    g.active = false;
    clearSlotTimer();
    e.currentTarget.releasePointerCapture?.(e.pointerId);

    if (g.mode === "reorder") {
      const from = reorderFromIdx ?? g.idx;
      const to = resolveDropIndexFromClientX(e.clientX, reorderToIdx ?? from);
      g.mode = "pending";
      g.slotCenters = [];
      setReorderFromIdx(null);
      setReorderToIdx(null);
      setReorderDeltaX(0);
      if (to !== from) {
        onMoveQueueItem?.(from, to);
      }
      return;
    }

    if (g.mode === "swipe_up") {
      const dy = e.clientY - g.startY;
      const shouldDelete = dy <= SWIPE_DELETE_THRESHOLD_PX || swipeDeleteOffset <= SWIPE_DELETE_THRESHOLD_PX;
      g.mode = "pending";
      setSwipeDeleteIdx(null);
      setSwipeDeleteOffset(0);
      if (shouldDelete) {
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          navigator.vibrate(10);
        }
        onRemoveQueueItem?.(g.idx);
      }
      return;
    }

    g.mode = "pending";
  };

  const cancelSlotGesture = (e: PointerEvent<HTMLDivElement>) => {
    const g = slotGestureRef.current;
    if (!g.active) return;
    g.active = false;
    g.mode = "pending";
    g.slotCenters = [];
    clearSlotTimer();
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    setReorderFromIdx(null);
    setReorderToIdx(null);
    setReorderDeltaX(0);
    setSwipeDeleteIdx(null);
    setSwipeDeleteOffset(0);
  };

  const handleMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !railRef.current || reorderFromIdx !== null) return;
    dragStateRef.current = {
      active: true,
      startX: e.clientX,
      startScrollLeft: railRef.current.scrollLeft,
      moved: false,
    };
    setIsMouseDragging(true);
  };

  useEffect(() => {
    if (!isMouseDragging) return;
    const onMove = (e: globalThis.MouseEvent) => {
      const rail = railRef.current;
      if (!rail || !dragStateRef.current.active) return;
      const dx = e.clientX - dragStateRef.current.startX;
      if (Math.abs(dx) > 4) {
        dragStateRef.current.moved = true;
      }
      rail.scrollLeft = dragStateRef.current.startScrollLeft - dx;
      scheduleTransformUpdate();
    };
    const onUp = () => {
      dragStateRef.current.active = false;
      setIsMouseDragging(false);
      scrollToIndex(focusedIdxRef.current, true);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [isMouseDragging, scheduleTransformUpdate, scrollToIndex]);

  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    const rail = railRef.current;
    if (!rail) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      rail.scrollLeft += e.deltaY;
      scheduleTransformUpdate();
    }
  };

  return (
    <section
      className="mp-queue-shelf flex w-full shrink-0 flex-col gap-1"
      aria-label="Fila de reprodução"
      data-shuffle-phase={shufflePhase}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-text">
          <ListMusic size={15} className="shrink-0 text-text-muted" aria-hidden="true" />
          <span className="truncate tabular-nums">
            {queue.length > 0 ? `Fila · ${safeCurIdx + 1}/${queue.length}` : "Fila · 0/0"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {queue.length > 0 && focusedIdx !== safeCurIdx && (
            <button
              type="button"
              onClick={() => scrollToIndex(safeCurIdx, true)}
              className="inline-flex h-[25px] items-center rounded-full border border-border-strong bg-surface-raised px-2.5 text-[10.5px] font-medium text-text"
            >
              Atual
            </button>
          )}
          <div className="inline-flex items-center">
            <button
              type="button"
              aria-pressed={consume}
              onClick={onToggleConsume}
              className={cn(
                "inline-flex h-[25px] items-center rounded-l-full border px-2.5 text-[10.5px] font-medium",
                consume
                  ? "border-accent bg-surface-raised text-text"
                  : "border-border bg-surface text-text-muted",
              )}
            >
              Consumir
            </button>
            <InfoTipButton
              label="Sobre Consumir"
              expanded={consumeInfoOpen}
              onToggle={() => setConsumeInfoOpen((prev) => !prev)}
              testId="vq-consume-info"
              className="h-[25px] w-[24px] rounded-l-none rounded-r-full border border-l-0 border-border bg-surface"
            />
          </div>
          {canRestoreOrder && onRestoreOrder && (
            <button
              type="button"
              data-testid="vq-restore-order-btn"
              onClick={onRestoreOrder}
              className="inline-flex h-[25px] items-center rounded-full border border-border bg-surface px-2.5 text-[10.5px] font-medium text-text hover:border-accent"
            >
              Restaurar ordem
            </button>
          )}
          {queue.length > 1 && (
            <button
              type="button"
              data-testid="vq-clear-btn"
              onClick={() => setConfirmClearOpen(true)}
              className="inline-flex h-[25px] items-center rounded-full border border-border bg-surface px-2.5 text-[10.5px] font-medium text-text-muted hover:text-text"
            >
              Limpar
            </button>
          )}
        </div>
      </div>

      {consumeInfoOpen && (
        <div
          role="note"
          data-testid="vq-consume-note"
          className="rounded-[8px] border border-border bg-surface px-2.5 py-1.5 text-[11px] text-text-muted"
        >
          Remove cada música da fila automaticamente depois que ela termina de tocar.
        </div>
      )}

      {confirmClearOpen && (
        <div
          role="alertdialog"
          aria-label="Confirmar limpeza da fila"
          data-testid="vq-clear-confirm"
          className="flex items-center justify-between gap-2 rounded-[10px] border border-danger/40 bg-surface px-2.5 py-1.5 text-[11.5px]"
        >
          <span className="font-medium text-text">Limpar a fila?</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setConfirmClearOpen(false)}
              className="rounded-[7px] border border-border bg-bg px-2 py-1 text-[11px] text-text-muted"
            >
              Cancelar
            </button>
            <button
              type="button"
              data-testid="vq-clear-confirm-btn"
              onClick={() => {
                setConfirmClearOpen(false);
                onClearQueue();
              }}
              className="rounded-[7px] border border-danger/40 bg-danger/10 px-2 py-1 text-[11px] font-semibold text-danger"
            >
              Confirmar
            </button>
          </div>
        </div>
      )}

      {/* 3D Vinyl Shelf */}
      {queue.length === 0 ? (
        <div className="grid h-[86px] place-items-center rounded-[12px] border border-border bg-surface text-[12px] text-text-muted">
          Fila vazia
        </div>
      ) : (
        <div className="vq-shelf relative pb-1">
          <div
            ref={railRef}
            onScroll={scheduleTransformUpdate}
            onMouseDown={handleMouseDown}
            onWheel={handleWheel}
            className={cn(
              "vq-rail no-scrollbar flex items-end select-none",
              reorderFromIdx !== null ? "overflow-x-hidden" : "overflow-x-auto",
              (isMouseDragging || reorderFromIdx !== null) && "no-snap cursor-grabbing",
            )}
          >
            <div
              ref={innerRailRef}
              className="relative h-[68px] shrink-0"
              style={{ width: queue.length * SLOT_W }}
            >
              {(() => {
                const animatedSet = new Set<number>();
                if (shufflePhase !== "idle") {
                  const sortedByFocus = [...visibleIndices].sort(
                    (a, b) => Math.abs(a - focusedIdx) - Math.abs(b - focusedIdx),
                  );
                  for (const idx of sortedByFocus.slice(0, MAX_SHUFFLE_ANIMATED_COVERS)) {
                    animatedSet.add(idx);
                  }
                }
                return visibleIndices.map((idx) => {
                const item = queue[idx];
                if (!item) return null;
                const isCurrent = idx === safeCurIdx;
                const isFocused = idx === focusedIdx;
                const isReorderingThis = reorderFromIdx === idx;
                const isDropTarget = reorderFromIdx !== null && reorderToIdx === idx && reorderToIdx !== reorderFromIdx;
                const isSwipingThis = swipeDeleteIdx === idx;
                const isShuffleAnimated = animatedSet.has(idx);
                const rawCoverSrc = resolveCoverRef ? resolveCoverRef(item) : null;
                const coverSrc = toCoverSizeUrl(rawCoverSrc, "thumb");
                let siblingShiftX = 0;
                if (reorderFromIdx !== null && reorderToIdx !== null && !isReorderingThis) {
                  if (reorderFromIdx < reorderToIdx && idx > reorderFromIdx && idx <= reorderToIdx) {
                    siblingShiftX = -SLOT_W;
                  } else if (reorderFromIdx > reorderToIdx && idx >= reorderToIdx && idx < reorderFromIdx) {
                    siblingShiftX = SLOT_W;
                  }
                }
                const slotStyle: CSSProperties = isSwipingThis
                  ? {
                      position: "absolute",
                      bottom: 0,
                      left: idx * SLOT_W,
                      transform: `translate3d(0, ${swipeDeleteOffset}px, 0) scale(1.06)`,
                      opacity: Math.max(0.25, 1 + swipeDeleteOffset / 110),
                      transition: "none",
                    }
                  : isReorderingThis
                    ? {
                        position: "absolute",
                        bottom: 0,
                        left: idx * SLOT_W,
                        transform: `translate3d(${reorderDeltaX}px, -18px, 0) scale(1.12)`,
                        zIndex: 35,
                        transition: "none",
                      }
                    : reorderFromIdx !== null
                      ? {
                          position: "absolute",
                          bottom: 0,
                          left: idx * SLOT_W,
                          transform: `translate3d(${siblingShiftX}px, 0, 0) scale(0.92)`,
                          opacity: 0.82,
                        }
                      : {
                          position: "absolute",
                          bottom: 0,
                          left: idx * SLOT_W,
                        };

                return (
                  <div
                    key={`${item.trackId ?? item.title}-${idx}`}
                    ref={(el) => {
                      slotRefs.current[idx] = el;
                    }}
                    role="button"
                    tabIndex={0}
                    draggable={false}
                    aria-label={`${idx + 1}. ${item.title} — ${item.artist}`}
                    data-shuffle-animated={isShuffleAnimated ? "true" : undefined}
                    style={slotStyle}
                    onContextMenu={(e) => e.preventDefault()}
                    onPointerDown={(e) => handleSlotPointerDown(idx, e)}
                    onPointerMove={handleSlotPointerMove}
                    onPointerUp={finishSlotGesture}
                    onPointerCancel={cancelSlotGesture}
                    onClick={() => {
                      if (slotGestureRef.current.suppressClick) {
                        slotGestureRef.current.suppressClick = false;
                        return;
                      }
                      if (dragStateRef.current.moved) {
                        dragStateRef.current.moved = false;
                        return;
                      }
                      if (idx !== focusedIdx) {
                        scrollToIndex(idx, true);
                      } else if (isCurrent) {
                        onTogglePlayPause();
                      } else {
                        onPlayIndex(idx);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        if (isCurrent) onTogglePlayPause();
                        else onPlayIndex(idx);
                      }
                    }}
                    className={cn(
                      "vq-slot relative flex h-[68px] w-[68px] aspect-square shrink-0 cursor-pointer items-center justify-center",
                      reorderFromIdx !== null ? "touch-none" : "touch-pan-x",
                      isDropTarget && "ring-2 ring-accent rounded-[10px]",
                      isShuffleAnimated && `vq-slot-shuffle-${shufflePhase}`,
                    )}
                  >
                    {/* Peeking inner vinyl disc: render cover only when peeking */}
                    <span
                      ref={(el) => {
                        vinylRefs.current[idx] = el;
                      }}
                      aria-hidden="true"
                      className="vq-vinyl pointer-events-none absolute top-1 left-1/2 -ml-[26px] h-[52px] w-[52px] aspect-square shrink-0 overflow-hidden rounded-full border border-border-strong bg-surface"
                      style={{ clipPath: "circle(50% at 50% 50%)" }}
                    >
                      {(isCurrent || isFocused || isReorderingThis) && (
                        <span
                          className={cn(
                            "relative block h-full w-full rounded-full",
                            isCurrent && isPlaying && "mp-disc-spin",
                          )}
                        >
                          <DeferredCover
                            src={coverSrc}
                            alt=""
                            size={52}
                            isScrolling={isRailScrolling}
                            dwellMs={120}
                            className="h-full w-full aspect-square shrink-0 border-0"
                            fallback={null}
                          />
                        </span>
                      )}
                    </span>

                    {/* Album sleeve */}
                    <div
                      className={cn(
                        "relative z-10 h-[58px] w-[58px] aspect-square shrink-0 overflow-hidden rounded-[8px] border bg-surface",
                        isCurrent ? "border-accent" : "border-border-strong",
                      )}
                    >
                      <DeferredCover
                        src={coverSrc}
                        alt=""
                        size={58}
                        isScrolling={isRailScrolling}
                        dwellMs={120}
                        className="h-full w-full aspect-square shrink-0 border-0"
                        fallback={
                          <div className="grid h-full w-full place-items-center text-text-muted">
                            <Disc3 size={22} aria-hidden="true" />
                          </div>
                        }
                      />
                      {isCurrent && (
                        <span
                          aria-hidden="true"
                          className="absolute top-1 right-1 h-2 w-2 rounded-full bg-accent"
                        />
                      )}
                      {isSwipingThis && (
                        <span
                          data-testid="vq-swipe-trash-indicator"
                          data-ready={swipeDeleteOffset <= SWIPE_DELETE_THRESHOLD_PX ? "true" : "false"}
                          aria-label={
                            swipeDeleteOffset <= SWIPE_DELETE_THRESHOLD_PX
                              ? "Solte para remover da fila"
                              : "Arraste para cima para remover"
                          }
                          className={cn(
                            "pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[8px] transition-colors",
                            swipeDeleteOffset <= SWIPE_DELETE_THRESHOLD_PX
                              ? "bg-red-600/90 text-white"
                              : "bg-black/65 text-white/90",
                          )}
                        >
                          <Trash2 size={22} aria-hidden="true" />
                        </span>
                      )}
                    </div>
                  </div>
                );
              });
              })()}
            </div>
          </div>

          <div className="shelf-ledge" aria-hidden="true" />
          <div className="shelf-center-tick" aria-hidden="true" />
        </div>
      )}

      {queue.length > 0 && queue[focusedIdx] && (() => {
        const selectedItem = queue[focusedIdx];
        const metaLine = [
          selectedItem.artist || "Artista desconhecido",
          selectedItem.durationSec ? formatClock(selectedItem.durationSec) : null,
        ]
          .filter(Boolean)
          .join(" · ");

        return (
          <div
            data-testid="selected-disc-action-bar"
            className="flex items-center justify-between gap-2 rounded-[10px] border border-border bg-surface px-2.5 py-1"
          >
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12px] font-semibold leading-tight text-text">
                {selectedItem.title}
              </div>
              <div className="truncate text-[11px] leading-tight text-text-muted tabular-nums">
                {metaLine}
              </div>
            </div>
          </div>
        );
      })()}
    </section>
  );
});
