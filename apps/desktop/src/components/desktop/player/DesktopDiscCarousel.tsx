import { memo, useRef, type CSSProperties, type WheelEvent } from "react";
import type { Track } from "@udeck/contracts";
import { Disc3 } from "lucide-react";
import { useDiscCoverTransform } from "../../../hooks/useDiscCoverTransform";
import { useProgressiveCover } from "../../../hooks/useProgressiveCover";
import { toCoverSizeUrl } from "../../../lib/media";
import { getQueueItemSongId, type QueueItemInput } from "../../../lib/playbackClock";
import { CoverImage } from "../../CoverImage";
import type { DeckAnimPhase } from "./useDeckChoreography";

export interface DesktopDiscCarouselProps {
  queue: QueueItemInput[];
  activeIndex: number;
  tracksById: Map<string, Track>;
  phase: DeckAnimPhase;
  isFastFlip: boolean;
  isPlaying: boolean;
  entranceActive?: boolean;
  onTogglePlayPause: () => void;
  onSelectIndex: (index: number) => void;
}

const WHEEL_THROTTLE_MS = 110;
const WINDOW_RADIUS = 5;

const CenterSleeveAndVinyl = memo(function CenterSleeveAndVinyl({
  trackId,
  coverRef,
  title,
  phase,
  isPlaying,
  entranceActive,
  onTogglePlayPause,
}: {
  trackId?: string | null;
  coverRef?: string | null;
  title: string;
  phase: DeckAnimPhase;
  isPlaying: boolean;
  entranceActive?: boolean;
  onTogglePlayPause: () => void;
}) {
  const discCoverTransform = useDiscCoverTransform(trackId);
  const progressiveCover = useProgressiveCover(
    toCoverSizeUrl(coverRef, "thumb"),
    toCoverSizeUrl(coverRef, "full"),
    180,
  );

  const vinylDeployed = phase === "playing" || phase === "paused" || phase === "deploying";
  const vinylPausedRetract = phase === "paused";
  const armResting = phase === "deploying" || phase === "paused";
  const armHidden = phase === "stowing" || phase === "sliding" || phase === "fast-flip";

  const sleeveShiftX = vinylDeployed ? (vinylPausedRetract ? -52 : -62) : 0;
  const vinylShiftX = vinylDeployed ? (vinylPausedRetract ? 56 : 70) : 4;

  return (
    <div
      data-testid="desktop-center-deck"
      data-phase={phase}
      className="desktop-center-deck relative flex items-center justify-center"
    >
      {/* Realistic Vinyl Disc behind sleeve */}
      <div
        data-testid="desktop-vinyl-disc"
        className={`desktop-vinyl-disc${entranceActive ? " enter-el" : ""}`}
        style={{
          transform: vinylDeployed
            ? `translate3d(${vinylShiftX}px, 0, 0) scale(1)`
            : `translate3d(${vinylShiftX}px, 0, 0) scale(0.92)`,
          opacity: vinylDeployed ? 1 : 0,
          ...(entranceActive ? ({ "--ex": "-44px", "--ey": "0px", "--ed": "150ms" } as CSSProperties) : {}),
        }}
      >
        <div
          className="desktop-vinyl-spin"
          style={{
            animationPlayState: isPlaying && phase === "playing" ? "running" : "paused",
          }}
        >
          <span className="desktop-vinyl-grooves" aria-hidden="true" />
          <div className="desktop-vinyl-label">
            <div
              data-testid="desktop-vinyl-cover-transform"
              className="h-full w-full"
              style={
                discCoverTransform
                  ? { transform: discCoverTransform, transformOrigin: "center center" }
                  : undefined
              }
            >
              <CoverImage
                src={progressiveCover}
                alt=""
                highQuality
                className="h-full w-full object-cover"
                fallback={
                  <div className="grid h-full w-full place-items-center bg-surface-raised">
                    <Disc3 size={28} className="text-text-muted" aria-hidden="true" />
                  </div>
                }
              />
            </div>
          </div>
          <span className="desktop-vinyl-spindle" aria-hidden="true" />
        </div>
        <span className="desktop-vinyl-specular" aria-hidden="true" />
      </div>

      {/* Tonearm SVG */}
      <svg
        data-testid="desktop-tonearm"
        aria-hidden="true"
        viewBox="0 0 80 180"
        className="desktop-tonearm"
        style={{
          opacity: armHidden ? 0 : 1,
          transform: armHidden
            ? "rotate(-20deg)"
            : armResting
              ? "rotate(-16deg)"
              : "rotate(10deg)",
        }}
      >
        <circle cx="56" cy="22" r="10" fill="rgba(255,255,255,0.16)" stroke="rgba(255,255,255,0.35)" strokeWidth="2" />
        <path
          d="M56 22 L44 118 L24 148"
          fill="none"
          stroke="rgba(255,255,255,0.85)"
          strokeWidth="4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <rect x="17" y="142" width="12" height="18" rx="3" transform="rotate(32 23 151)" fill="var(--color-accent)" />
      </svg>

      {/* Main Cover Sleeve (248x248) */}
      <button
        type="button"
        aria-label={isPlaying ? `Pausar ${title}` : `Tocar ${title}`}
        onClick={onTogglePlayPause}
        className={`desktop-center-sleeve${entranceActive ? " enter-el" : ""}`}
        style={{
          transform: `translate3d(${sleeveShiftX}px, 0, 0)`,
          ...(entranceActive ? ({ "--ex": "0px", "--ey": "14px", "--es": "0.95", "--ed": "50ms" } as CSSProperties) : {}),
        }}
      >
        <CoverImage
          src={progressiveCover}
          alt={title}
          highQuality
          className="h-full w-full object-cover"
          fallback={
            <div className="grid h-full w-full place-items-center bg-surface-raised">
              <Disc3 size={56} className="text-text-muted" aria-hidden="true" />
            </div>
          }
        />
      </button>
    </div>
  );
});

/**
 * Full-bleed 3D open-stage disc carousel with persistent queue node keys,
 * 4-act / Fast-Flip choreography, and mouse wheel navigation.
 */
export const DesktopDiscCarousel = memo(function DesktopDiscCarousel({
  queue,
  activeIndex,
  tracksById,
  phase,
  isFastFlip,
  isPlaying,
  entranceActive = false,
  onTogglePlayPause,
  onSelectIndex,
}: DesktopDiscCarouselProps) {
  const lastWheelAtRef = useRef<number>(0);

  const resolvedIndex = activeIndex >= 0 ? activeIndex : 0;

  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (queue.length <= 1) return;
    const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(delta) < 12) return;
    const now = Date.now();
    if (now - lastWheelAtRef.current < WHEEL_THROTTLE_MS) return;
    lastWheelAtRef.current = now;
    const next = delta > 0
      ? Math.min(queue.length - 1, resolvedIndex + 1)
      : Math.max(0, resolvedIndex - 1);
    if (next !== resolvedIndex) {
      onSelectIndex(next);
    }
  };

  return (
    <div
      data-testid="desktop-disc-carousel"
      onWheel={handleWheel}
      className={`desktop-disc-carousel relative flex min-h-[250px] w-full flex-1 items-center justify-center overflow-visible${
        isFastFlip ? " is-fast-flip" : ""
      }`}
    >
      <div className="desktop-carousel-stage relative flex h-full w-full items-center justify-center">
        {queue.map((item, idx) => {
          const offset = idx - resolvedIndex;
          if (Math.abs(offset) > WINDOW_RADIUS) {
            return null;
          }
          const track = item.trackId ? tracksById.get(item.trackId) : undefined;
          const coverRef = track?.coverRef ?? null;
          const title = track?.title || item.title || "Faixa";
          const itemKey = getQueueItemSongId(item) ?? `${item.trackId ?? "item"}-${idx}`;

          if (offset === 0) {
            return (
              <div
                key={itemKey}
                data-carousel-offset="0"
                className="desktop-carousel-node is-center"
                style={{
                  zIndex: 30,
                  transform: "translate3d(0px, 0px, 0px) scale(1)",
                  opacity: 1,
                }}
              >
                <CenterSleeveAndVinyl
                  trackId={track?.id ?? item.trackId ?? null}
                  coverRef={coverRef}
                  title={title}
                  phase={phase}
                  isPlaying={isPlaying}
                  entranceActive={entranceActive}
                  onTogglePlayPause={onTogglePlayPause}
                />
              </div>
            );
          }

          const absOff = Math.abs(offset);
          const sign = offset < 0 ? -1 : 1;
          const tx = sign * (absOff === 1 ? 260 : absOff === 2 ? 430 : absOff === 3 ? 575 : 700 + (absOff - 3) * 110);
          const scale = absOff === 1 ? 0.78 : absOff === 2 ? 0.64 : absOff === 3 ? 0.52 : 0.42;
          const rot = sign * (absOff <= 3 ? 5 : 7);
          const opacity = absOff === 1 ? 0.84 : absOff === 2 ? 0.58 : absOff === 3 ? 0.34 : 0;
          const staggerMs = isFastFlip ? 0 : absOff * 18;

          return (
            <button
              key={itemKey}
              type="button"
              data-carousel-offset={offset}
              aria-label={`Tocar #${idx + 1} ${title}`}
              onClick={() => onSelectIndex(idx)}
              className={`desktop-carousel-node is-side${entranceActive ? " enter-el" : ""}`}
              style={{
                zIndex: 25 - absOff,
                opacity,
                transform: `translate3d(${tx}px, ${absOff * 6}px, 0) scale(${scale}) rotate(${rot}deg)`,
                transitionDelay: `${staggerMs}ms`,
                pointerEvents: absOff > 3 ? "none" : "auto",
                ...(entranceActive ? ({ "--ex": `${sign * 24}px`, "--ey": "0px", "--ed": "120ms" } as CSSProperties) : {}),
              }}
            >
              <CoverImage
                src={toCoverSizeUrl(coverRef, "thumb")}
                alt=""
                className="h-full w-full object-cover"
                fallback={
                  <div className="grid h-full w-full place-items-center bg-surface-raised">
                    <Disc3 size={34} className="text-text-muted" aria-hidden="true" />
                  </div>
                }
              />
              {absOff <= 3 && (
                <span className="desktop-side-pill">
                  #{idx + 1} · {title}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
});
