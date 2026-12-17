import { memo, useEffect, useState } from "react";
import type { PlayerStatus } from "@udeck/contracts";
import {
  ChevronDown,
  ListMusic,
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
} from "lucide-react";
import { cn } from "../../lib/cn";
import { formatClock, formatRemainingClock } from "../../lib/media";
import {
  resolveEffectiveDuration,
  usePlaybackClock,
  useSeekSlider,
  type QueueItemInput,
} from "../../lib/playbackClock";
import { CoverImage } from "../CoverImage";

const FullPlayerScrubber = memo(function FullPlayerScrubber({
  fallbackDurationSec,
  disabled,
  onSeek,
}: {
  fallbackDurationSec?: number | null;
  disabled: boolean;
  onSeek: (elapsedSec: number) => void;
}) {
  const clock = usePlaybackClock(fallbackDurationSec);
  const seekHandlers = useSeekSlider(clock, onSeek);
  const duration = resolveEffectiveDuration(clock.durationSec, fallbackDurationSec) ?? 0;
  const elapsed = clock.displayedElapsed;
  const sliderVal = duration > 0 ? Math.min(duration, clock.isDragging ? elapsed : Math.floor(elapsed)) : 0;

  return (
    <div className="flex w-full flex-col gap-2">
      <input
        type="range"
        aria-label="Progresso da faixa"
        min={0}
        max={duration > 0 ? duration : 0}
        step={1}
        value={sliderVal}
        disabled={disabled || duration <= 0}
        className="h-[44px] w-full cursor-pointer accent-[var(--color-accent)]"
        {...seekHandlers}
      />
      <div className="flex items-center justify-between text-[12px] text-text-muted tabular-nums">
        <span>{formatClock(elapsed)}</span>
        {duration > 0 ? (
          <button
            type="button"
            className="min-h-[32px] px-1 text-[12px] text-text-muted hover:text-text tabular-nums"
            aria-label="Alternar tempo total e restante"
            aria-pressed={clock.showRemaining}
            onClick={clock.toggleShowRemaining}
          >
            {clock.showRemaining ? formatRemainingClock(elapsed, duration) : formatClock(duration)}
          </button>
        ) : (
          <span>--:--</span>
        )}
      </div>
    </div>
  );
});

export interface MobileFullPlayerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  artist: string;
  album?: string | null;
  coverRef?: string | null;
  durationSec?: number | null;
  isPlaying: boolean;
  status: PlayerStatus;
  random: boolean;
  repeatMode: "off" | "queue" | "track";
  queue: QueueItemInput[];
  activeTrackId?: string | null;
  onTogglePlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (sec: number) => void;
  onToggleRandom: () => void;
  onToggleRepeat: () => void;
  onPlayIndex: (index: number) => void;
  onClearQueue?: () => void;
}

export const MobileFullPlayer = memo(function MobileFullPlayer({
  open,
  onClose,
  title,
  artist,
  album,
  coverRef,
  durationSec,
  isPlaying,
  status,
  random,
  repeatMode,
  queue,
  activeTrackId,
  onTogglePlayPause,
  onPrev,
  onNext,
  onSeek,
  onToggleRandom,
  onToggleRepeat,
  onPlayIndex,
  onClearQueue,
}: MobileFullPlayerProps) {
  const [showQueue, setShowQueue] = useState(false);

  useEffect(() => {
    if (!open) {
      setShowQueue(false);
    }
  }, [open]);

  const controlsDisabled = queue.length === 0 || status === "offline";

  return (
    <section
      className={cn(
        "mobile-full-player fixed inset-0 z-[60] flex flex-col bg-bg text-text",
        open ? "is-open pointer-events-auto" : "pointer-events-none",
      )}
      aria-hidden={!open}
      role="dialog"
      aria-modal={open || undefined}
      aria-label="Player em tela cheia"
      data-testid="mobile-full-player"
    >
      <header className="mobile-full-player-header flex shrink-0 items-center justify-between border-b border-border px-2">
        <button
          type="button"
          className="inline-grid h-[48px] w-[48px] place-items-center rounded-[10px] text-text hover:bg-surface"
          aria-label="Recolher player"
          onClick={onClose}
        >
          <ChevronDown size={22} aria-hidden="true" />
        </button>

        <span className="text-[13px] font-semibold text-text-muted">
          {showQueue ? `Fila (${queue.length})` : "Tocando agora"}
        </span>

        <button
          type="button"
          className={cn(
            "inline-grid h-[48px] w-[48px] place-items-center rounded-[10px] hover:bg-surface",
            showQueue ? "text-accent" : "text-text-muted hover:text-text",
          )}
          aria-label="Alternar fila"
          aria-pressed={showQueue}
          onClick={() => setShowQueue((prev) => !prev)}
        >
          <ListMusic size={20} aria-hidden="true" />
        </button>
      </header>

      {!showQueue ? (
        <div className="mobile-full-player-body flex flex-1 flex-col items-center justify-between gap-5 overflow-y-auto px-6 py-6">
          <div className="grid aspect-square w-[min(78vw,320px)] shrink-0 place-items-center overflow-hidden rounded-[12px] border border-border bg-surface">
            <CoverImage
              src={coverRef}
              alt=""
              className="h-full w-full object-cover"
              fallback={<Music2 size={48} className="text-text-muted" aria-hidden="true" />}
            />
          </div>

          <div className="flex w-full max-w-[360px] flex-col gap-1 text-left">
            <h2 className="truncate text-[18px] font-semibold leading-snug text-text">{title}</h2>
            <p className="truncate text-[14px] text-text-muted">{artist}</p>
            {album && <p className="truncate text-[12px] text-text-muted">{album}</p>}
          </div>

          <div className="w-full max-w-[360px]">
            {open && (
              <FullPlayerScrubber
                fallbackDurationSec={durationSec}
                disabled={status === "offline"}
                onSeek={onSeek}
              />
            )}
          </div>

          <div
            className="flex w-full max-w-[360px] items-center justify-between gap-2 pb-2"
            role="group"
            aria-label="Controles de reprodução"
          >
            <button
              type="button"
              className={cn(
                "inline-grid min-h-[48px] min-w-[48px] place-items-center rounded-[10px] hover:bg-surface",
                random ? "text-accent" : "text-text-muted hover:text-text",
              )}
              aria-label="Aleatório"
              aria-pressed={random}
              onClick={onToggleRandom}
            >
              <Shuffle size={20} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="inline-grid min-h-[48px] min-w-[48px] place-items-center rounded-[10px] text-text hover:bg-surface disabled:opacity-45"
              aria-label="Anterior"
              disabled={controlsDisabled}
              onClick={onPrev}
            >
              <SkipBack size={22} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="inline-grid h-[56px] w-[56px] place-items-center rounded-full bg-accent text-on-accent disabled:opacity-45"
              aria-label={isPlaying ? "Pausar" : "Tocar"}
              disabled={controlsDisabled}
              onClick={onTogglePlayPause}
            >
              {isPlaying ? <Pause size={24} aria-hidden="true" /> : <Play size={24} aria-hidden="true" />}
            </button>

            <button
              type="button"
              className="inline-grid min-h-[48px] min-w-[48px] place-items-center rounded-[10px] text-text hover:bg-surface disabled:opacity-45"
              aria-label="Próxima"
              disabled={controlsDisabled}
              onClick={onNext}
            >
              <SkipForward size={22} aria-hidden="true" />
            </button>

            <button
              type="button"
              className={cn(
                "inline-grid min-h-[48px] min-w-[48px] place-items-center rounded-[10px] hover:bg-surface",
                repeatMode !== "off" ? "text-accent" : "text-text-muted hover:text-text",
              )}
              aria-label={`Repetir: ${repeatMode === "off" ? "desativado" : repeatMode === "queue" ? "fila" : "faixa"}`}
              aria-pressed={repeatMode !== "off"}
              onClick={onToggleRepeat}
            >
              {repeatMode === "track" ? (
                <Repeat1 size={20} aria-hidden="true" />
              ) : (
                <Repeat size={20} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      ) : (
        <div className="mobile-full-player-body flex flex-1 flex-col overflow-hidden">
          {queue.length > 0 && onClearQueue && (
            <div className="flex shrink-0 items-center justify-end border-b border-border px-4 py-2">
              <button
                type="button"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[10px] border border-border px-3 text-[12px] text-text-muted hover:bg-surface hover:text-text"
                onClick={onClearQueue}
              >
                <Trash2 size={14} aria-hidden="true" />
                <span>Limpar fila</span>
              </button>
            </div>
          )}

          <div className="flex-1 overflow-y-auto px-3 py-2">
            {queue.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-text-muted">
                <Music2 size={28} aria-hidden="true" />
                <p className="text-[14px]">Fila vazia</p>
              </div>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {queue.map((item, idx) => {
                  const isCurrent = Boolean(activeTrackId) && item.trackId === activeTrackId;
                  return (
                    <li key={`${item.trackId}-${idx}`}>
                      <button
                        type="button"
                        onClick={() => onPlayIndex(idx)}
                        className="flex min-h-[56px] w-full items-center justify-between gap-3 px-2 py-2 text-left hover:bg-surface"
                      >
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span
                            className={cn(
                              "truncate text-[14px] font-medium",
                              isCurrent ? "text-accent" : "text-text",
                            )}
                          >
                            {item.title}
                          </span>
                          <span className="truncate text-[12px] text-text-muted">{item.artist}</span>
                        </div>
                        <span className="shrink-0 text-[12px] text-text-muted tabular-nums">
                          {item.durationSec ? formatClock(item.durationSec) : "--:--"}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
});
