import {
  memo,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type WheelEvent,
} from "react";
import type { Track } from "@udeck/contracts";
import { Disc3, Heart, ListPlus, MoreVertical, Pause, Play } from "lucide-react";
import { cn } from "../../lib/cn";
import { formatClock } from "../../lib/media";
import { CoverImage } from "../CoverImage";

const BACK_STACK_COUNT = 4;
const STRIP_HEIGHT_PX = 22;

export interface MobileCrateViewProps {
  tracks: Track[];
  activeTrackId?: string | null;
  isPlaying: boolean;
  isFavorite: (trackId: string) => boolean;
  onToggleFavorite: (trackId: string) => void;
  onPlayTrack: (trackId: string) => void;
  onTogglePlayPause?: () => void;
  onEnqueueTrack: (track: Track) => void;
  onOpenActions: (track: Track) => void;
  onOpenFullPlayer?: () => void;
  onNearEnd?: () => void;
}

export const MobileCrateView = memo(function MobileCrateView({
  tracks,
  activeTrackId,
  isPlaying,
  isFavorite,
  onToggleFavorite,
  onPlayTrack,
  onTogglePlayPause,
  onEnqueueTrack,
  onOpenActions,
  onOpenFullPlayer,
  onNearEnd,
}: MobileCrateViewProps) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [scrubIndex, setScrubIndex] = useState<number | null>(null);
  const [dragY, setDragY] = useState(0);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 340,
    height: 440,
  });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    active: boolean;
    startY: number;
    lastY: number;
    lastTime: number;
    velocity: number;
    moved: boolean;
  }>({
    active: false,
    startY: 0,
    lastY: 0,
    lastTime: 0,
    velocity: 0,
    moved: false,
  });
  const scrubRef = useRef(false);

  useEffect(() => {
    if (tracks.length === 0) {
      setCurrentIndex(0);
      return;
    }
    setCurrentIndex((prev) => Math.min(prev, tracks.length - 1));
  }, [tracks.length]);

  useEffect(() => {
    if (tracks.length > 0 && currentIndex >= tracks.length - 6) {
      onNearEnd?.();
    }
  }, [currentIndex, tracks.length, onNearEnd]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setStageSize({ width: rect.width, height: rect.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (tracks.length === 0) return null;

  const displayIndex = scrubIndex ?? currentIndex;
  const frontTrack = tracks[displayIndex] ?? tracks[0];
  const cardSide = Math.min(
    306,
    Math.max(220, Math.min(stageSize.width - 32, stageSize.height - BACK_STACK_COUNT * STRIP_HEIGHT_PX - 16)),
  );
  const backCount = Math.min(BACK_STACK_COUNT, Math.max(0, tracks.length - 1 - displayIndex));
  const backIndices: number[] = [];
  for (let offset = backCount; offset >= 1; offset--) {
    const idx = displayIndex + offset;
    if (idx < tracks.length) backIndices.push(idx);
  }

  const commitDelta = (delta: number) => {
    setCurrentIndex((prev) => Math.max(0, Math.min(tracks.length - 1, prev + delta)));
  };

  const handleFrontPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragStateRef.current = {
      active: true,
      startY: e.clientY,
      lastY: e.clientY,
      lastTime: performance.now(),
      velocity: 0,
      moved: false,
    };
  };

  const handleFrontPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st.active) return;
    const now = performance.now();
    const dt = Math.max(1, now - st.lastTime);
    st.velocity = (e.clientY - st.lastY) / dt;
    st.lastY = e.clientY;
    st.lastTime = now;
    const deltaY = e.clientY - st.startY;
    if (Math.abs(deltaY) > 8) {
      st.moved = true;
    }
    setDragY(Math.max(-140, Math.min(140, deltaY)));
  };

  const handleFrontPointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st.active) return;
    st.active = false;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    const deltaY = e.clientY - st.startY;
    const v = st.velocity;
    setDragY(0);

    if (!st.moved) {
      onOpenFullPlayer?.();
      return;
    }

    const absV = Math.abs(v);
    const step = absV > 1.3 ? 3 : absV > 0.75 ? 2 : 1;
    if (deltaY < -36 || v < -0.45) {
      commitDelta(step);
    } else if (deltaY > 36 || v > 0.45) {
      commitDelta(-step);
    }
  };

  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaY) < 12) return;
    commitDelta(e.deltaY > 0 ? 1 : -1);
  };

  const handleScrubPointer = (idx: number, commit: boolean) => {
    setScrubIndex(idx);
    if (commit) {
      setCurrentIndex(idx);
      setScrubIndex(null);
      scrubRef.current = false;
    }
  };

  const isCurrentPlaying = Boolean(activeTrackId) && activeTrackId === frontTrack.id && isPlaying;
  const fav = isFavorite(frontTrack.id);

  return (
    <section
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden px-4 pb-2"
      data-testid="mobile-crate-view"
      onWheel={handleWheel}
    >
      <div className="flex shrink-0 items-center justify-between py-2 text-[12px] text-text-muted">
        <span>Arraste a capa ou toque nas bordas</span>
        <span className="font-medium text-text tabular-nums">
          {displayIndex + 1} / {tracks.length}
        </span>
      </div>

      <div
        ref={stageRef}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden"
      >
        <div
          className="relative"
          style={{
            width: cardSide,
            height: cardSide + backIndices.length * STRIP_HEIGHT_PX,
          }}
        >
          {backIndices.map((idx, stackIdx) => {
            const track = tracks[idx];
            const depthFromFront = backIndices.length - stackIdx;
            const topOffset = stackIdx * STRIP_HEIGHT_PX;
            const scale = 1 - depthFromFront * 0.035;
            const highlighted = scrubIndex === idx;
            return (
              <div
                key={track.id}
                role="button"
                tabIndex={0}
                aria-label={`Ir para ${track.title}`}
                className={cn(
                  "absolute left-0 right-0 overflow-hidden rounded-[14px] border bg-surface transition-transform duration-150",
                  highlighted ? "border-text" : "border-border",
                )}
                style={{
                  top: topOffset,
                  height: cardSide,
                  transform: `scale(${scale})`,
                  transformOrigin: "top center",
                  zIndex: stackIdx + 1,
                }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  scrubRef.current = true;
                  handleScrubPointer(idx, false);
                }}
                onPointerEnter={() => {
                  if (scrubRef.current) {
                    handleScrubPointer(idx, false);
                  }
                }}
                onPointerUp={(e) => {
                  e.stopPropagation();
                  handleScrubPointer(idx, true);
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  handleScrubPointer(idx, true);
                }}
              >
                <div className="flex h-[22px] items-center justify-between gap-2 bg-surface-raised px-3 text-[11px] text-text-muted">
                  <span className="truncate">{track.album || track.title}</span>
                  <span className="shrink-0 tabular-nums">{String(idx + 1).padStart(2, "0")}</span>
                </div>
              </div>
            );
          })}

          <div
            data-testid="crate-front-card"
            className="absolute left-0 right-0 overflow-hidden rounded-[16px] border border-border-strong bg-surface select-none touch-none"
            style={{
              top: backIndices.length * STRIP_HEIGHT_PX,
              height: cardSide,
              zIndex: backIndices.length + 2,
              transform: `translateY(${dragY}px) scale(${1 - Math.min(0.04, Math.abs(dragY) / 3000)})`,
              transition: dragStateRef.current.active
                ? "none"
                : "transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)",
            }}
            onPointerDown={handleFrontPointerDown}
            onPointerMove={handleFrontPointerMove}
            onPointerUp={handleFrontPointerEnd}
            onPointerCancel={handleFrontPointerEnd}
          >
            <CoverImage
              src={frontTrack.coverRef}
              alt={frontTrack.title}
              className="h-full w-full object-cover"
              fallback={
                <div className="grid h-full w-full place-items-center bg-surface-raised">
                  <Disc3 size={64} className="text-text-muted" aria-hidden="true" />
                </div>
              }
            />

            <div className="absolute right-3 top-3 flex items-center gap-1.5">
              <button
                type="button"
                aria-label={fav ? "Remover dos favoritos" : "Favoritar"}
                aria-pressed={fav}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFavorite(frontTrack.id);
                }}
                className="inline-grid h-[40px] w-[40px] place-items-center rounded-full bg-bg/80 text-text hover:bg-bg"
              >
                <Heart size={18} className={fav ? "fill-current" : undefined} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Adicionar à fila"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onEnqueueTrack(frontTrack);
                }}
                className="inline-grid h-[40px] w-[40px] place-items-center rounded-full bg-bg/80 text-text hover:bg-bg"
              >
                <ListPlus size={18} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Mais opções"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenActions(frontTrack);
                }}
                className="inline-grid h-[40px] w-[40px] place-items-center rounded-full bg-bg/80 text-text hover:bg-bg"
              >
                <MoreVertical size={18} aria-hidden="true" />
              </button>
            </div>

            <div
              className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 p-4"
              style={{
                background:
                  "linear-gradient(to top, rgba(9, 13, 14, 0.94) 0%, rgba(9, 13, 14, 0.62) 60%, transparent 100%)",
              }}
            >
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-[16px] font-semibold leading-snug text-text">
                  {frontTrack.title}
                </h3>
                <p className="truncate text-[13px] text-text-muted">
                  {frontTrack.artist || "Artista desconhecido"}
                </p>
                <p className="mt-0.5 truncate text-[11.5px] text-text-muted tabular-nums">
                  {[
                    frontTrack.album || null,
                    frontTrack.duration_sec > 0 ? formatClock(frontTrack.duration_sec) : null,
                    frontTrack.codec ? frontTrack.codec.toUpperCase() : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>

              <button
                type="button"
                aria-label={isCurrentPlaying ? "Pausar" : "Tocar"}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (activeTrackId === frontTrack.id && onTogglePlayPause) {
                    onTogglePlayPause();
                  } else {
                    onPlayTrack(frontTrack.id);
                  }
                }}
                className="inline-grid h-[48px] w-[48px] shrink-0 place-items-center rounded-full bg-accent text-on-accent"
              >
                {isCurrentPlaying ? (
                  <Pause size={20} aria-hidden="true" />
                ) : (
                  <Play size={20} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
});
