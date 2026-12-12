import { useEffect, useRef } from "react";
import {
  ListMusic,
  Music2,
  Pause,
  Play,
  Repeat,
  Shuffle,
  SkipBack,
  SkipForward,
  TriangleAlert,
  Volume2,
  VolumeX,
} from "lucide-react";
import { formatClock, formatRemainingClock } from "../lib/media";
import { CoverImage } from "./CoverImage";
import { WakeVolumeSlider } from "./WakeVolumeSlider";
import {
  computeDisplayedElapsed,
  getPlayerSongId,
  getQueueItemSongId,
  playbackClockStore,
  resolveEffectiveDuration,
  usePlaybackClock,
  useSeekSlider,
  type PlaybackStateInput,
  type QueueItemInput,
} from "../lib/playbackClock";

export interface NowPlayingTrackMeta {
  title: string;
  artist: string;
  coverRef?: string | null;
  durationSec?: number | null;
}

export interface NowPlayingBarProps {
  state: PlaybackStateInput;
  queue: QueueItemInput[];
  currentTrack?: NowPlayingTrackMeta | null;
  hasAttemptedPlayback?: boolean;
  onTogglePlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (elapsedSec: number) => void;
  onSetVolume: (volume: number) => void;
  onToggleRepeat: () => void;
  onToggleRandom: () => void;
  onOpenQueue: () => void;
  onOpenSettings: () => void;
  onOpenPlayer?: () => void;
}

export function NowPlayingBar({
  state,
  queue,
  currentTrack,
  hasAttemptedPlayback = true,
  onTogglePlayPause,
  onPrev,
  onNext,
  onSeek,
  onSetVolume,
  onToggleRepeat,
  onToggleRandom,
  onOpenQueue,
  onOpenSettings,
  onOpenPlayer,
}: NowPlayingBarProps) {
  const lastNonZeroVolumeRef = useRef<number>(78);
  const clock = usePlaybackClock();
  const seekHandlers = useSeekSlider(clock, onSeek);
  const { onChange: onSeekChange, ...seekPointerHandlers } = seekHandlers;

  useEffect(() => {
    playbackClockStore.syncSnapshot(state);
  }, [state]);

  const status = state.state ?? state.status;
  const activeSongId = clock.songId ?? getPlayerSongId(state);
  const activeTrackId = clock.trackId ?? state.trackId ?? null;

  const hasTrackOrQueue = Boolean(activeTrackId) || queue.length > 0;
  const isLibraryOutside = state.errorCode === "LIBRARY_OUTSIDE_MPD";
  const isOfflineError = status === "offline" && hasAttemptedPlayback;
  const shouldRender = hasTrackOrQueue || isLibraryOutside || isOfflineError;

  if (!shouldRender) return null;

  const matchedQueueItem =
    (activeSongId ? queue.find((item) => getQueueItemSongId(item) === activeSongId) : undefined) ??
    (activeTrackId ? queue.find((item) => item.trackId === activeTrackId) : undefined) ??
    (queue.length > 0 ? queue[0] : undefined);

  const title = currentTrack?.title || matchedQueueItem?.title || "Nenhuma faixa em reprodução";
  const artist = currentTrack?.artist || matchedQueueItem?.artist || "Artista desconhecido";

  const isPlaying = clock.isPlaying;
  const fallbackDurationSec = currentTrack?.durationSec ?? matchedQueueItem?.durationSec ?? null;
  const duration = resolveEffectiveDuration(clock.durationSec ?? state.durationSec, fallbackDurationSec) ?? 0;
  const displayedElapsed = computeDisplayedElapsed(clock.storeState, clock.storeState.nowMs, fallbackDurationSec);
  const showTotal = duration > 0 && displayedElapsed <= duration;
  const sliderValue =
    duration > 0 ? Math.min(duration, clock.isDragging ? displayedElapsed : Math.floor(displayedElapsed)) : 0;
  const volume = state.volume ?? 0;
  const isMuted = volume <= 0;

  if (volume > 0) {
    lastNonZeroVolumeRef.current = volume;
  }

  return (
    <section
      data-testid="now-playing-bar"
      aria-label="Reprodução atual"
      className="flex-none border-t border-border bg-surface text-text"
    >
      {(isLibraryOutside || isOfflineError) && (
        <div
          role="alert"
          data-testid="now-playing-error-banner"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-bg px-4 py-2 text-[12px]"
        >
          <div className="flex min-w-0 items-center gap-2 text-warning">
            <TriangleAlert size={16} className="shrink-0" aria-hidden="true" />
            <span className="truncate font-medium">
              {isLibraryOutside
                ? "Biblioteca fora do music_directory do MPD"
                : "MPD indisponível para reprodução local"}
            </span>
          </div>
          <button
            type="button"
            className="secondary-button min-h-[44px] shrink-0 px-3 text-[12px]"
            onClick={onOpenSettings}
          >
            Configurar MPD
          </button>
        </div>
      )}

      {hasTrackOrQueue && (
        <div className="now-playing-bar-content flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2 md:flex-nowrap md:px-4">
          {/* Left: cover + track metadata */}
          <button
            type="button"
            aria-label="Abrir Player"
            onClick={onOpenPlayer}
            className="now-playing-track flex min-h-[44px] min-w-0 flex-1 items-center gap-3 rounded-[10px] border-0 bg-transparent px-1.5 py-1 text-left transition-colors hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent md:max-w-[260px]"
          >
            <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-[8px] border border-border bg-surface-raised text-text-muted">
              <CoverImage
                src={currentTrack?.coverRef}
                alt=""
                className="h-full w-full object-cover"
                fallback={<Music2 size={18} aria-hidden="true" />}
              />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-semibold text-text" title={title}>
                {title}
              </span>
              <span className="block truncate text-[12px] text-text-muted" title={artist}>
                {artist}
              </span>
            </span>
          </button>

          {/* Center: transport controls + seek bar */}
          <div className="now-playing-controls order-3 flex w-full min-w-0 flex-col items-center gap-1 md:order-2 md:max-w-[460px] md:flex-1">
            <div className="now-playing-transport flex items-center justify-center gap-2">
              <button
                type="button"
                aria-label="Anterior"
                title="Anterior"
                disabled={queue.length === 0 || status === "offline"}
                onClick={onPrev}
                className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] border-0 bg-transparent text-text-muted hover:bg-surface-raised hover:text-text disabled:cursor-not-allowed disabled:opacity-45"
              >
                <SkipBack size={18} />
              </button>
              <button
                type="button"
                aria-label={isPlaying ? "Pausar" : "Tocar"}
                title={isPlaying ? "Pausar" : "Tocar"}
                disabled={queue.length === 0 || status === "offline"}
                onClick={onTogglePlayPause}
                className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-full border-0 bg-accent text-on-accent hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {isPlaying ? <Pause size={18} /> : <Play size={18} />}
              </button>
              <button
                type="button"
                aria-label="Próxima"
                title="Próxima"
                disabled={queue.length === 0 || status === "offline"}
                onClick={onNext}
                className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] border-0 bg-transparent text-text-muted hover:bg-surface-raised hover:text-text disabled:cursor-not-allowed disabled:opacity-45"
              >
                <SkipForward size={18} />
              </button>
            </div>

            <div className="now-playing-seek flex w-full items-center gap-2">
              <span
                data-testid="now-playing-time"
                className="inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-text-muted"
              >
                <span data-testid="now-playing-elapsed">{formatClock(displayedElapsed)}</span>
                {showTotal && (
                  <>
                    <span aria-hidden="true">/</span>
                    <button
                      type="button"
                      aria-label="Alternar tempo total e restante"
                      aria-pressed={clock.showRemaining}
                      onClick={clock.toggleShowRemaining}
                      className="-my-2.5 min-h-[44px] cursor-pointer rounded-[4px] border-0 bg-transparent px-1 text-[11px] tabular-nums text-text-muted transition-colors hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      {clock.showRemaining
                        ? formatRemainingClock(displayedElapsed, duration)
                        : formatClock(duration)}
                    </button>
                  </>
                )}
              </span>
              <WakeVolumeSlider
                value={sliderValue}
                ariaLabel="Progresso da faixa"
                min={0}
                max={duration > 0 ? duration : 0}
                step={1}
                disabled={duration <= 0 || status === "offline"}
                onRangeChange={onSeekChange}
                kind="seek"
                {...seekPointerHandlers}
                className="w-full min-w-0"
              />
            </div>
          </div>

          {/* Right: repeat, random, volume, queue */}
          <div className="now-playing-actions order-2 flex shrink-0 items-center gap-1 md:order-3">
            <button
              type="button"
              aria-label="Repetir"
              title="Repetir"
              aria-pressed={state.repeat}
              onClick={onToggleRepeat}
              className={`inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] border-0 transition-colors ${
                state.repeat
                  ? "bg-surface-raised text-accent"
                  : "bg-transparent text-text-muted hover:bg-surface-raised hover:text-text"
              }`}
            >
              <Repeat size={17} />
            </button>
            <button
              type="button"
              aria-label="Aleatório"
              title="Aleatório"
              aria-pressed={state.random}
              onClick={onToggleRandom}
              className={`inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] border-0 transition-colors ${
                state.random
                  ? "bg-surface-raised text-accent"
                  : "bg-transparent text-text-muted hover:bg-surface-raised hover:text-text"
              }`}
            >
              <Shuffle size={17} />
            </button>

            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label={isMuted ? "Ativar som" : "Silenciar"}
                title={isMuted ? "Ativar som" : "Silenciar"}
                onClick={() => onSetVolume(isMuted ? lastNonZeroVolumeRef.current || 78 : 0)}
                className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] border-0 bg-transparent text-text-muted hover:bg-surface-raised hover:text-text"
              >
                {isMuted ? <VolumeX size={17} /> : <Volume2 size={17} />}
              </button>
              <WakeVolumeSlider
                value={volume}
                ariaLabel="Volume"
                onChange={onSetVolume}
                density="compact"
                className="w-20 shrink-0"
              />
            </div>

            <button
              type="button"
              aria-label={`Fila de reprodução (${queue.length})`}
              title="Fila de reprodução"
              onClick={onOpenQueue}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-[10px] border border-border-strong bg-bg px-2.5 text-[12px] font-medium text-text hover:border-accent"
            >
              <ListMusic size={17} />
              <span className="rounded-full bg-surface-raised px-1.5 py-0.5 text-[11px] tabular-nums text-accent">
                {queue.length}
              </span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
