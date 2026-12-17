import { memo } from "react";
import { Music2, Pause, Play, SkipForward } from "lucide-react";
import { CoverImage } from "../CoverImage";
import { resolveEffectiveDuration, usePlaybackClock } from "../../lib/playbackClock";

const MiniPlayerProgressBar = memo(function MiniPlayerProgressBar({
  fallbackDurationSec,
}: {
  fallbackDurationSec?: number | null;
}) {
  const clock = usePlaybackClock(fallbackDurationSec);
  const duration = resolveEffectiveDuration(clock.durationSec, fallbackDurationSec) ?? 0;
  const ratio = duration > 0 ? Math.min(1, Math.max(0, clock.displayedElapsed / duration)) : 0;

  return (
    <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[3px] overflow-hidden bg-border">
      <div
        className="h-full w-full origin-left bg-accent"
        style={{ transform: `scaleX(${ratio})` }}
      />
    </div>
  );
});

export interface MobileMiniPlayerProps {
  title: string;
  artist: string;
  coverRef?: string | null;
  durationSec?: number | null;
  isPlaying: boolean;
  disabled?: boolean;
  onTogglePlayPause: () => void;
  onNext: () => void;
  onExpand: () => void;
}

export const MobileMiniPlayer = memo(function MobileMiniPlayer({
  title,
  artist,
  coverRef,
  durationSec,
  isPlaying,
  disabled = false,
  onTogglePlayPause,
  onNext,
  onExpand,
}: MobileMiniPlayerProps) {
  return (
    <section
      className="mobile-mini-player fixed inset-x-0 z-[29] flex h-[60px] items-center gap-2 border-t border-border bg-surface-raised px-3 text-text"
      aria-label="Mini player"
      data-testid="mobile-mini-player"
    >
      <button
        type="button"
        className="flex min-h-[48px] min-w-0 flex-1 items-center gap-3 text-left"
        aria-label="Expandir player"
        onClick={onExpand}
      >
        <span className="grid h-[44px] w-[44px] shrink-0 place-items-center overflow-hidden rounded-[8px] border border-border bg-surface">
          <CoverImage
            src={coverRef}
            alt=""
            className="h-full w-full object-cover"
            fallback={<Music2 size={18} className="text-text-muted" aria-hidden="true" />}
          />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13.5px] font-semibold leading-tight text-text">{title}</span>
          <span className="truncate text-[12px] leading-tight text-text-muted">{artist}</span>
        </span>
      </button>

      <div className="flex shrink-0 items-center">
        <button
          type="button"
          className="inline-grid h-[48px] w-[48px] place-items-center rounded-[10px] text-text hover:bg-surface disabled:opacity-45"
          aria-label={isPlaying ? "Pausar" : "Tocar"}
          disabled={disabled}
          onClick={onTogglePlayPause}
        >
          {isPlaying ? <Pause size={20} aria-hidden="true" /> : <Play size={20} aria-hidden="true" />}
        </button>
        <button
          type="button"
          className="inline-grid h-[48px] w-[48px] place-items-center rounded-[10px] text-text-muted hover:bg-surface hover:text-text disabled:opacity-45"
          aria-label="Próxima"
          disabled={disabled}
          onClick={onNext}
        >
          <SkipForward size={20} aria-hidden="true" />
        </button>
      </div>

      <MiniPlayerProgressBar fallbackDurationSec={durationSec} />
    </section>
  );
});
