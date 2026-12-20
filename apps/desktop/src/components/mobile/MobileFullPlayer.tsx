import { memo, useEffect, useState } from "react";
import type { PlayerStatus } from "@udeck/contracts";
import {
  ChevronDown,
  Disc3,
  ListMusic,
  Maximize2,
  MoreVertical,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
} from "lucide-react";
import { cn } from "../../lib/cn";
import { useIdleFocus } from "../../hooks/useIdleFocus";
import { formatClock, formatRemainingClock } from "../../lib/media";
import {
  resolveEffectiveDuration,
  usePlaybackClock,
  useSeekSlider,
  type QueueItemInput,
} from "../../lib/playbackClock";
import { CoverImage } from "../CoverImage";
import { MobileQueueSheet } from "./MobileQueueSheet";
import { WakeShield } from "./WakeShield";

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
    <div className="flex w-full flex-col gap-1.5">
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
      <div className="flex items-center justify-between font-mono text-[12px] text-text-muted tabular-nums">
        <span>{formatClock(elapsed)}</span>
        {duration > 0 ? (
          <button
            type="button"
            className="min-h-[32px] px-1 font-mono text-[12px] text-text-muted hover:text-text tabular-nums"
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

const IdleProgressBar = memo(function IdleProgressBar({
  fallbackDurationSec,
}: {
  fallbackDurationSec?: number | null;
}) {
  const clock = usePlaybackClock(fallbackDurationSec);
  const duration = resolveEffectiveDuration(clock.durationSec, fallbackDurationSec) ?? 0;
  const ratio = duration > 0 ? Math.min(1, Math.max(0, clock.displayedElapsed / duration)) : 0;

  return (
    <div
      data-testid="idle-progress-bar"
      aria-hidden="true"
      className="fixed inset-x-4 z-[62] h-[2.5px] overflow-hidden rounded-full bg-border"
      style={{ bottom: "max(14px, env(safe-area-inset-bottom))" }}
    >
      <div
        className="h-full w-full origin-left bg-accent"
        style={{ transform: `scaleX(${ratio})` }}
      />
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
  consume: boolean;
  queue: QueueItemInput[];
  activeTrackId?: string | null;
  onTogglePlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (sec: number) => void;
  onToggleRandom: () => void;
  onToggleRepeat: () => void;
  onToggleConsume: () => void;
  onPlayIndex: (index: number) => void;
  onMoveQueueItem: (fromPosition: number, toPosition: number) => void;
  onRemoveQueueItem: (position: number) => void;
  onClearQueue: () => void;
  onOpenTrackActions?: () => void;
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
  consume,
  queue,
  activeTrackId,
  onTogglePlayPause,
  onPrev,
  onNext,
  onSeek,
  onToggleRandom,
  onToggleRepeat,
  onToggleConsume,
  onPlayIndex,
  onMoveQueueItem,
  onRemoveQueueItem,
  onClearQueue,
  onOpenTrackActions,
}: MobileFullPlayerProps) {
  const [queueSheetOpen, setQueueSheetOpen] = useState(false);

  useEffect(() => {
    if (!open) {
      setQueueSheetOpen(false);
    }
  }, [open]);

  const isInputFocused =
    typeof document !== "undefined" &&
    (document.activeElement?.tagName === "INPUT" || document.activeElement?.tagName === "TEXTAREA");

  const { isFocused, enterFocus, exitFocus } = useIdleFocus({
    enabled: open,
    blocked: queueSheetOpen || isInputFocused,
  });

  const controlsDisabled = queue.length === 0 || status === "offline";
  const currentIdx = queue.findIndex((item) => Boolean(activeTrackId) && item.trackId === activeTrackId);
  const queueCounter = queue.length > 0 ? `${currentIdx >= 0 ? currentIdx + 1 : 1}/${queue.length}` : "0/0";

  return (
    <>
      <section
        className={cn(
          "mobile-full-player fixed inset-0 z-[60] flex flex-col bg-bg text-text",
          open ? "is-open pointer-events-auto" : "pointer-events-none",
          isFocused && "is-idle-focus",
        )}
        aria-hidden={!open}
        role="dialog"
        aria-modal={open || undefined}
        aria-label="Player em tela cheia"
        data-testid="mobile-full-player"
      >
        <header
          className={cn(
            "mobile-full-player-header flex shrink-0 items-center justify-between border-b border-border px-2 transition-[opacity,transform] duration-300",
            isFocused && "pointer-events-none -translate-y-3 opacity-0",
          )}
        >
          <button
            type="button"
            className="inline-grid h-[48px] w-[48px] place-items-center rounded-[10px] text-text hover:bg-surface"
            aria-label="Recolher player"
            onClick={onClose}
          >
            <ChevronDown size={22} aria-hidden="true" />
          </button>

          <span className="text-[12.5px] font-medium text-text-muted">Tocando agora</span>

          <div className="flex items-center">
            <button
              type="button"
              className="inline-grid h-[48px] w-[48px] place-items-center rounded-[10px] text-text-muted hover:bg-surface hover:text-text"
              aria-label="Modo foco"
              title="Modo foco"
              onClick={enterFocus}
            >
              <Maximize2 size={18} aria-hidden="true" />
            </button>
            {onOpenTrackActions && (
              <button
                type="button"
                className="inline-grid h-[48px] w-[48px] place-items-center rounded-[10px] text-text-muted hover:bg-surface hover:text-text"
                aria-label="Opções da faixa"
                onClick={onOpenTrackActions}
              >
                <MoreVertical size={20} aria-hidden="true" />
              </button>
            )}
          </div>
        </header>

        <div className="mobile-full-player-body flex flex-1 flex-col items-center justify-between gap-4 overflow-hidden px-6 py-4">
          <div
            className={cn(
              "relative mt-2 flex items-center justify-center transition-transform duration-300",
              isFocused ? "translate-y-8 scale-110" : "scale-100",
            )}
          >
            <div
              className="mobile-vinyl-disc mobile-vinyl-spin relative grid aspect-square w-[min(70vw,272px)] place-items-center rounded-full border border-border-strong"
              style={{
                background:
                  "repeating-radial-gradient(circle at center, #111518 0px, #111518 3px, #181d21 4px, #111518 6px)",
                animationPlayState: isPlaying ? "running" : "paused",
              }}
            >
              <div className="grid h-[44%] w-[44%] place-items-center overflow-hidden rounded-full border-2 border-border-strong bg-surface">
                <CoverImage
                  src={coverRef}
                  alt=""
                  className="h-full w-full object-cover"
                  fallback={<Disc3 size={34} className="text-text-muted" aria-hidden="true" />}
                />
              </div>
              <span
                aria-hidden="true"
                className="absolute h-3.5 w-3.5 rounded-full border border-border-strong bg-bg"
              />
            </div>

            <svg
              aria-hidden="true"
              viewBox="0 0 60 120"
              className={cn(
                "pointer-events-none absolute -right-4 -top-2 h-[116px] w-[58px] origin-[44px_18px] transition-transform duration-300",
                isPlaying ? "rotate-[18deg]" : "rotate-[-4deg]",
              )}
            >
              <circle cx="44" cy="18" r="8" fill="#1b2226" stroke="#8f9b99" strokeWidth="2" />
              <path
                d="M44 18 L42 64 L22 104"
                fill="none"
                stroke="#f1f5f4"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <rect x="16" y="99" width="10" height="14" rx="2" transform="rotate(24 21 106)" fill="#8f9b99" />
            </svg>
          </div>

          <div
            className={cn(
              "flex w-full max-w-[360px] flex-col gap-0.5 transition-[transform,opacity] duration-300",
              isFocused ? "translate-y-12 text-center" : "text-left",
            )}
          >
            <h2 className="truncate text-[18px] font-semibold leading-snug text-text">{title}</h2>
            <p className="truncate text-[14px] text-text-muted">{artist}</p>
            {album && !isFocused && <p className="truncate text-[12px] text-text-muted">{album}</p>}
          </div>

          <div
            className={cn(
              "flex w-full max-w-[360px] flex-col gap-3 transition-[opacity,transform] duration-300",
              isFocused && "pointer-events-none translate-y-4 opacity-0",
            )}
          >
            {open && (
              <FullPlayerScrubber
                fallbackDurationSec={durationSec}
                disabled={status === "offline"}
                onSeek={onSeek}
              />
            )}

            <div
              className="flex w-full items-center justify-between gap-2"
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

            <button
              type="button"
              onClick={() => setQueueSheetOpen(true)}
              className="flex min-h-[46px] w-full items-center justify-between rounded-[12px] border border-border bg-surface px-4 text-[13px] font-medium text-text hover:bg-surface-raised"
            >
              <span className="inline-flex items-center gap-2">
                <ListMusic size={18} aria-hidden="true" />
                <span>Fila de reprodução</span>
              </span>
              <span className="text-[12px] text-text-muted tabular-nums">
                {queueCounter} · Ver fila
              </span>
            </button>
          </div>
        </div>

        {open && isFocused && <IdleProgressBar fallbackDurationSec={durationSec} />}
      </section>

      <WakeShield active={open && isFocused} onWake={exitFocus} />

      <MobileQueueSheet
        open={queueSheetOpen}
        onClose={() => setQueueSheetOpen(false)}
        queue={queue}
        activeTrackId={activeTrackId}
        consume={consume}
        onToggleConsume={onToggleConsume}
        onPlayIndex={onPlayIndex}
        onMoveItem={onMoveQueueItem}
        onRemoveItem={onRemoveQueueItem}
        onClearQueue={onClearQueue}
      />
    </>
  );
});
