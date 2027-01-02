import { memo, useEffect, useRef, useState, type PointerEvent } from "react";
import { ChevronDown, Disc3, ListMusic, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { cn } from "../../lib/cn";
import { resolveEffectiveDuration, usePlaybackClock } from "../../lib/playbackClock";
import { useHasMobileToast, useHasOpenOverlay } from "../../lib/overlayState";
import { useDiscCoverTransform } from "../../hooks/useDiscCoverTransform";
import { CoverImage } from "../CoverImage";

const BUBBLE_SIZE = 52;
const EDGE_MARGIN = 12;
const LONG_PRESS_MS = 450;
const DRAG_THRESHOLD_PX = 8;
const DEFAULT_BOTTOM_CLEARANCE = 116;
const POD_POS_STORAGE_KEY = "udeck.mobile.playerPodPos.v1";

interface SavedPodPref {
  side: "left" | "right";
  yRatio: number;
}

function loadSavedPodPref(): SavedPodPref | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(POD_POS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedPodPref>;
    if ((parsed.side === "left" || parsed.side === "right") && typeof parsed.yRatio === "number" && Number.isFinite(parsed.yRatio)) {
      return {
        side: parsed.side,
        yRatio: Math.max(0, Math.min(1, parsed.yRatio)),
      };
    }
  } catch {
    // Ignore storage read/parse errors.
  }
  return null;
}

function savePodPref(pref: SavedPodPref): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(POD_POS_STORAGE_KEY, JSON.stringify(pref));
  } catch {
    // Ignore storage quota/access errors.
  }
}

function getBottomClearance(h: number): number {
  if (typeof document === "undefined") return DEFAULT_BOTTOM_CLEARANCE;
  const nav = document.querySelector(".mobile-bottom-nav") as HTMLElement | null;
  const navHeight = nav?.getBoundingClientRect().height ?? 0;
  let clearance = Math.max(DEFAULT_BOTTOM_CLEARANCE, Math.round(navHeight) + 24);
  const composer = document.querySelector(".composer-wrap") as HTMLElement | null;
  if (composer) {
    const rect = composer.getBoundingClientRect();
    if (rect.height > 0 && rect.top > 0 && rect.top < h) {
      clearance = Math.max(clearance, Math.round(h - rect.top) + 12);
    }
  }
  if (document.documentElement.classList.contains("has-mobile-toast")) {
    const toastRegion = document.querySelector(".toast-region.is-mobile") as HTMLElement | null;
    const toastRect = toastRegion?.getBoundingClientRect();
    if (toastRect && toastRect.height > 0 && toastRect.top > 0 && toastRect.top < h) {
      clearance = Math.max(clearance, Math.round(h - toastRect.top) + 12);
    } else {
      clearance += 56;
    }
  }
  return clearance;
}

function getSafeBounds() {
  const w = typeof window !== "undefined" ? window.innerWidth : 390;
  const h = typeof window !== "undefined" ? (window.visualViewport?.height ?? window.innerHeight) : 844;
  const minY = 72;
  const maxY = Math.max(minY, h - getBottomClearance(h) - BUBBLE_SIZE);
  return { w, h, minY, maxY };
}

function resolvePosFromPref(pref: SavedPodPref): { x: number; y: number } {
  const { w, minY, maxY } = getSafeBounds();
  const x = pref.side === "right" ? Math.max(EDGE_MARGIN, w - BUBBLE_SIZE - EDGE_MARGIN) : EDGE_MARGIN;
  const y = Math.round(minY + pref.yRatio * (maxY - minY));
  return { x, y };
}

const PodProgressRing = memo(function PodProgressRing({
  fallbackDurationSec,
}: {
  fallbackDurationSec?: number | null;
}) {
  const clock = usePlaybackClock(fallbackDurationSec);
  const duration = resolveEffectiveDuration(clock.durationSec, fallbackDurationSec) ?? 0;
  const ratio = duration > 0 ? Math.min(1, Math.max(0, clock.displayedElapsed / duration)) : 0;
  const radius = 23.5;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 52 52"
      className="pointer-events-none absolute inset-0 h-full w-full -rotate-90"
    >
      <circle
        cx="26"
        cy="26"
        r={radius}
        fill="none"
        stroke="var(--color-border-strong)"
        strokeWidth="2.5"
      />
      <circle
        cx="26"
        cy="26"
        r={radius}
        fill="none"
        stroke="var(--color-accent)"
        strokeWidth="2.5"
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
        strokeLinecap="round"
      />
    </svg>
  );
});

const PodCardProgressBar = memo(function PodCardProgressBar({
  fallbackDurationSec,
}: {
  fallbackDurationSec?: number | null;
}) {
  const clock = usePlaybackClock(fallbackDurationSec);
  const duration = resolveEffectiveDuration(clock.durationSec, fallbackDurationSec) ?? 0;
  const ratio = duration > 0 ? Math.min(1, Math.max(0, clock.displayedElapsed / duration)) : 0;

  return (
    <div aria-hidden="true" className="h-[2.5px] w-full overflow-hidden rounded-full bg-border">
      <div
        className="h-full w-full origin-left bg-accent"
        style={{ transform: `scaleX(${ratio})` }}
      />
    </div>
  );
});

export interface PlayerPodProps {
  trackId?: string | null;
  title: string;
  artist: string;
  coverRef?: string | null;
  durationSec?: number | null;
  isPlaying: boolean;
  disabled?: boolean;
  queueCount: number;
  isScrolling?: boolean;
  layoutKey?: string;
  onTogglePlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onExpand: () => void;
  onOpenQueue: () => void;
}

export const PlayerPod = memo(function PlayerPod({
  trackId,
  title,
  artist,
  coverRef,
  durationSec,
  isPlaying,
  disabled = false,
  queueCount,
  isScrolling = false,
  layoutKey,
  onTogglePlayPause,
  onPrev,
  onNext,
  onExpand,
  onOpenQueue,
}: PlayerPodProps) {
  const hasOpenOverlay = useHasOpenOverlay();
  const hasMobileToast = useHasMobileToast();
  const discCoverTransform = useDiscCoverTransform(trackId);
  const [expanded, setExpanded] = useState(false);
  const initialPrefRef = useRef<SavedPodPref>(loadSavedPodPref() ?? { side: "right", yRatio: 1 });
  const prefRef = useRef<SavedPodPref>(initialPrefRef.current);
  const [side, setSide] = useState<"left" | "right">(initialPrefRef.current.side);
  const [pos, setPos] = useState<{ x: number; y: number }>(() => resolvePosFromPref(initialPrefRef.current));
  const posRef = useRef(pos);
  posRef.current = pos;

  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
    longPressed: boolean;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
    moved: false,
    longPressed: false,
  });
  const timerRef = useRef<number | null>(null);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const clampPos = (x: number, y: number) => {
    const { w, minY, maxY } = getSafeBounds();
    const maxX = Math.max(EDGE_MARGIN, w - BUBBLE_SIZE - EDGE_MARGIN);
    return {
      x: Math.max(EDGE_MARGIN, Math.min(maxX, x)),
      y: Math.max(minY, Math.min(maxY, y)),
    };
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => {
      const next = resolvePosFromPref(prefRef.current);
      posRef.current = next;
      setPos(next);
    };
    window.addEventListener("resize", onResize);
    window.visualViewport?.addEventListener("resize", onResize);
    return () => {
      clearTimer();
      window.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("resize", onResize);
    };
  }, []);

  useEffect(() => {
    const next = resolvePosFromPref(prefRef.current);
    posRef.current = next;
    setPos(next);
  }, [layoutKey, hasMobileToast]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    if (hasOpenOverlay) {
      root.classList.remove("has-floating-player");
      return;
    }
    root.classList.add("has-floating-player");
    return () => {
      root.classList.remove("has-floating-player");
    };
  }, [hasOpenOverlay]);

  const handlePointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      originX: pos.x,
      originY: pos.y,
      moved: false,
      longPressed: false,
    };
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      if (!dragRef.current.moved) {
        dragRef.current.longPressed = true;
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          navigator.vibrate(12);
        }
        setExpanded(true);
      }
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d.active) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) {
      d.moved = true;
      clearTimer();
    }
    if (d.moved) {
      const nextPos = clampPos(d.originX + dx, d.originY + dy);
      posRef.current = nextPos;
      setPos(nextPos);
    }
  };

  const pendingTapExpandRef = useRef(false);

  const handlePointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d.active) return;
    d.active = false;
    clearTimer();
    e.currentTarget.releasePointerCapture?.(e.pointerId);

    if (d.moved) {
      pendingTapExpandRef.current = false;
      const { w, minY, maxY } = getSafeBounds();
      const currentPos = posRef.current;
      const snapRight = currentPos.x + BUBBLE_SIZE / 2 >= w / 2;
      const nextSide: "left" | "right" = snapRight ? "right" : "left";
      const snappedX = snapRight ? Math.max(EDGE_MARGIN, w - BUBBLE_SIZE - EDGE_MARGIN) : EDGE_MARGIN;
      const clampedY = Math.max(minY, Math.min(maxY, currentPos.y));
      const yRatio = maxY > minY ? Math.max(0, Math.min(1, (clampedY - minY) / (maxY - minY))) : 1;
      const nextPref: SavedPodPref = { side: nextSide, yRatio };
      prefRef.current = nextPref;
      savePodPref(nextPref);
      setSide(nextSide);
      const finalPos = { x: snappedX, y: clampedY };
      posRef.current = finalPos;
      setPos(finalPos);
      return;
    }

    pendingTapExpandRef.current = !d.longPressed;
  };

  const handlePointerCancel = (e: PointerEvent<HTMLButtonElement>) => {
    dragRef.current.active = false;
    dragRef.current.moved = false;
    dragRef.current.longPressed = false;
    pendingTapExpandRef.current = false;
    clearTimer();
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };

  if (hasOpenOverlay) {
    return null;
  }

  return (
    <>
      {expanded && (
        <div
          className="fixed inset-0 z-[34] bg-transparent"
          role="presentation"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setExpanded(false);
          }}
        />
      )}

      {expanded ? (
        <section
          aria-label="Controles rápidos do player"
          data-testid="pod-card"
          onClick={(e) => e.stopPropagation()}
          className="mobile-pod-card fixed inset-x-3 z-[35] flex flex-col gap-2.5 rounded-[16px] border border-border-strong bg-surface p-3 text-text"
          style={{
            bottom: "calc(var(--mobile-nav-h) + env(safe-area-inset-bottom) + 10px)",
            transformOrigin: side === "right" ? "bottom right" : "bottom left",
          }}
        >
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setExpanded(false);
                onExpand();
              }}
              className="flex min-w-0 flex-1 items-center gap-3 text-left"
              aria-label="Expandir player"
            >
              <span className="relative grid h-[44px] w-[44px] shrink-0 place-items-center overflow-hidden rounded-[10px] border border-border bg-bg">
                <CoverImage
                  src={coverRef}
                  alt=""
                  className="absolute inset-0 h-full w-full object-cover"
                  fallback={<Disc3 size={18} className="text-text-muted" aria-hidden="true" />}
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-semibold text-text">{title}</span>
                <span className="block truncate text-[12px] text-text-muted">{artist}</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => setExpanded(false)}
              aria-label="Recolher controles"
              className="inline-grid h-[40px] w-[40px] shrink-0 place-items-center rounded-[10px] text-text-muted hover:bg-surface-raised hover:text-text"
            >
              <ChevronDown size={18} aria-hidden="true" />
            </button>
          </div>

          <PodCardProgressBar fallbackDurationSec={durationSec} />

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                className="inline-grid h-[44px] w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface-raised disabled:opacity-45"
                aria-label="Anterior"
                disabled={disabled}
                onClick={onPrev}
              >
                <SkipBack size={18} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="inline-grid h-[44px] w-[44px] place-items-center rounded-full bg-accent text-on-accent disabled:opacity-45"
                aria-label={isPlaying ? "Pausar" : "Tocar"}
                disabled={disabled}
                onClick={onTogglePlayPause}
              >
                {isPlaying ? <Pause size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
              </button>
              <button
                type="button"
                className="inline-grid h-[44px] w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface-raised disabled:opacity-45"
                aria-label="Próxima"
                disabled={disabled}
                onClick={onNext}
              >
                <SkipForward size={18} aria-hidden="true" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setExpanded(false);
                onOpenQueue();
              }}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[10px] border border-border bg-bg px-3 text-[12px] font-medium text-text hover:bg-surface-raised"
              aria-label={`Abrir fila (${queueCount})`}
            >
              <ListMusic size={16} aria-hidden="true" />
              <span className="tabular-nums">Fila ({queueCount})</span>
            </button>
          </div>
        </section>
      ) : (
        <button
          type="button"
          data-testid="pod-bubble"
          aria-label={`Player: ${title}. Toque para abrir, segure para controles ou arraste para mover`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (pendingTapExpandRef.current) {
              pendingTapExpandRef.current = false;
              onExpand();
            }
          }}
          style={{
            width: BUBBLE_SIZE,
            height: BUBBLE_SIZE,
            transform: `translate3d(${pos.x}px, ${pos.y}px, 0) scale(${isScrolling ? 0.92 : 1})`,
            opacity: isScrolling ? 0.35 : 1,
          }}
          className={cn(
            "mobile-pod-bubble fixed left-0 top-0 z-[35] grid place-items-center rounded-full bg-surface p-1 touch-none select-none",
            !dragRef.current.active && "transition-[transform,opacity] duration-200",
          )}
        >
          <PodProgressRing fallbackDurationSec={durationSec} />
          <span
            className="relative h-[42px] w-[42px] overflow-hidden rounded-full bg-surface-raised"
            style={{ clipPath: "circle(50% at 50% 50%)" }}
          >
            <span
              className="mobile-vinyl-spin relative grid h-full w-full place-items-center"
              style={{ animationPlayState: isPlaying ? "running" : "paused" }}
            >
              <span
                data-testid="pod-disc-cover-transform"
                className="absolute inset-0 h-full w-full"
                style={
                  discCoverTransform
                    ? { transform: discCoverTransform, transformOrigin: "center center" }
                    : undefined
                }
              >
                <CoverImage
                  src={coverRef}
                  alt=""
                  className="absolute inset-0 h-full w-full object-cover"
                  fallback={<Disc3 size={20} className="text-text-muted" aria-hidden="true" />}
                />
              </span>
            </span>
          </span>
        </button>
      )}
    </>
  );
});
