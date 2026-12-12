import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import {
  ListMusic,
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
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
  const dockRef = useRef<HTMLElement | null>(null);
  const dockCardRef = useRef<HTMLDivElement | null>(null);
  const playButtonRef = useRef<HTMLButtonElement | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const isInteractingRef = useRef(false);
  const [isOpen, setIsOpen] = useState(false);
  const clock = usePlaybackClock();
  const seekHandlers = useSeekSlider(clock, onSeek);
  const { onChange: onSeekChange, onPointerDown: seekOnPointerDown, ...seekPointerHandlers } = seekHandlers;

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

  useEffect(() => {
    const node = dockRef.current;
    const root = document.documentElement;
    if (!node || !hasTrackOrQueue) {
      root.style.removeProperty("--dock-h");
      return;
    }

    const updateHeight = () => {
      const dockHeight = node.querySelector<HTMLElement>(".now-playing-dock")?.getBoundingClientRect().height ?? 0;
      root.style.setProperty("--dock-h", `${Math.ceil(dockHeight) + 32}px`);
    };
    updateHeight();

    if (typeof ResizeObserver === "undefined") {
      return () => root.style.removeProperty("--dock-h");
    }
    const observer = new ResizeObserver(updateHeight);
    observer.observe(node);
    const dockCard = node.querySelector<HTMLElement>(".now-playing-dock");
    if (dockCard) observer.observe(dockCard);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--dock-h");
    };
  }, [hasTrackOrQueue, isOpen]);

  useEffect(() => {
    const clearTimers = () => {
      if (openTimerRef.current !== null) {
        window.clearTimeout(openTimerRef.current);
        openTimerRef.current = null;
      }
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };

    const handlePointerUp = () => {
      window.setTimeout(() => {
        isInteractingRef.current = false;
      }, 0);
    };

    const handlePointerDown = (event: globalThis.PointerEvent) => {
      if (event.pointerType === "touch" && dockCardRef.current && !dockCardRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && isOpen) {
        setIsOpen(false);
        playButtonRef.current?.focus();
      }
    };

    document.addEventListener("pointerup", handlePointerUp);
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      clearTimers();
      document.removeEventListener("pointerup", handlePointerUp);
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  function clearHoverTimers() {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }

  function scheduleOpen() {
    clearHoverTimers();
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      setIsOpen(true);
    }, 80);
  }

  function scheduleClose() {
    clearHoverTimers();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      const card = dockCardRef.current;
      if (isInteractingRef.current) return;
      if (card && (card.matches(":hover") || card.matches(":has(:focus-visible)"))) return;
      setIsOpen(false);
    }, 300);
  }

  function handleDockPointerEnter(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "mouse") {
      scheduleOpen();
    }
  }

  function handleDockPointerLeave(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "mouse") {
      scheduleClose();
    }
  }

  function handleCoreClick(event: MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, input, a")) return;
    setIsOpen((current) => !current);
  }

  function handleDockKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Tab") {
      const node = dockRef.current;
      if (!node) return;
      const width = node.getBoundingClientRect().width;
      const order = width >= 700
        ? ["random", "repeat", "mute", "volume", "queue", "track", "previous", "play", "next", "seek", "duration"]
        : ["track", "previous", "play", "next", "seek", "duration", "random", "repeat", "mute", "volume", "queue"];
      const controls = order.map((name) => node.querySelector<HTMLElement>(`[data-dock-control="${name}"]`)).filter((item): item is HTMLElement => Boolean(item && !item.matches(":disabled")));
      const index = controls.indexOf(document.activeElement as HTMLElement);
      const next = index + (event.shiftKey ? -1 : 1);
      if (index >= 0 && next >= 0 && next < controls.length) {
        event.preventDefault();
        controls[next]?.focus();
      }
    }
  }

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
  const repeatMode = state.repeat ? (state.single ? "track" : "queue") : "off";
  if (volume > 0) {
    lastNonZeroVolumeRef.current = volume;
  }

  return (
    <section
      ref={dockRef}
      data-testid="now-playing-bar"
      aria-label="Reprodução atual"
      className={`now-playing-dock-container flex-none text-text ${hasTrackOrQueue
          ? "now-playing-dock-container--floating"
          : "border-t border-border bg-surface"
        }`}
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
        <div
          ref={dockCardRef}
          className={`now-playing-bar-content now-playing-dock${isOpen ? " is-open" : ""}`}
          onKeyDown={handleDockKeyDown}
          onPointerEnter={handleDockPointerEnter}
          onPointerLeave={handleDockPointerLeave}
        >
          <span className="now-playing-dock-backdrop" aria-hidden="true"><CoverImage src={currentTrack?.coverRef} alt="" className="h-full w-full object-cover" fallback={<span />} /></span>

          <div className="now-playing-dock-side now-playing-dock-side--left">
            <div className="now-playing-dock-side-inner now-playing-dock-side-inner--left">
              <div className="now-playing-actions" aria-label="Ações da faixa">
                <button type="button" data-dock-control="random" aria-label="Aleatório" title="Aleatório" aria-pressed={state.random} onClick={onToggleRandom} className={`dock-control now-playing-action-button now-playing-action-button--dot ${state.random ? "is-active" : ""}`}><Shuffle size={17} /></button>
                <button type="button" data-dock-control="repeat" aria-label={`Repetir: ${repeatMode === "off" ? "desativado" : repeatMode === "queue" ? "fila" : "faixa"}`} title={`Repetir ${repeatMode === "off" ? "desativado" : repeatMode === "queue" ? "fila inteira" : "faixa atual"}`} aria-pressed={repeatMode !== "off"} onClick={onToggleRepeat} className={`dock-control now-playing-action-button now-playing-action-button--dot ${repeatMode !== "off" ? "is-active" : ""}`}>{repeatMode === "track" ? <Repeat1 size={17} /> : <Repeat size={17} />}</button>
                <div className="now-playing-volume">
                  <button type="button" data-dock-control="mute" aria-label={isMuted ? "Ativar som" : "Silenciar"} title={isMuted ? "Ativar som" : "Silenciar"} aria-pressed={isMuted} onClick={() => onSetVolume(isMuted ? lastNonZeroVolumeRef.current || 78 : 0)} className="dock-control now-playing-mute-button">{isMuted ? <VolumeX size={17} /> : <Volume2 size={17} />}</button>
                  <input type="range" data-dock-control="volume" aria-label="Volume" min={0} max={100} value={volume} onPointerDown={() => { isInteractingRef.current = true; }} onChange={(event) => onSetVolume(Number(event.currentTarget.value))} className="now-playing-volume-slider" style={{ "--volume-level": `${volume}%` } as CSSProperties} />
                </div>
                <button type="button" data-dock-control="queue" aria-label={`Fila de reprodução (${queue.length})`} title="Fila de reprodução" onClick={onOpenQueue} className="dock-control now-playing-queue-button"><ListMusic size={17} /><span className="now-playing-queue-count">{queue.length}</span></button>
              </div>

            </div>
          </div>

          <div className="now-playing-dock-core" onClick={handleCoreClick}>
            <div className="now-playing-core-body">
              <button type="button" data-dock-control="track" aria-label="Abrir Player" onClick={onOpenPlayer} className="now-playing-track dock-control">
                <span className="now-playing-cover"><CoverImage src={currentTrack?.coverRef} alt="" className="h-full w-full object-cover" fallback={<Music2 size={18} aria-hidden="true" />} /></span>
                <span className="now-playing-track-copy"><span className="now-playing-title" title={title}>{title}</span><span className="now-playing-artist" title={artist}>{artist}</span></span>
              </button>
              <div className="now-playing-transport" role="group" aria-label="Controles de reprodução">
                <button type="button" data-dock-control="previous" aria-label="Anterior" title="Anterior" disabled={queue.length === 0 || status === "offline"} onClick={onPrev} className="dock-control now-playing-transport-button text-text-muted hover:text-text"><SkipBack size={18} /></button>
                <button ref={playButtonRef} type="button" data-dock-control="play" aria-label={isPlaying ? "Pausar" : "Tocar"} title={isPlaying ? "Pausar" : "Tocar"} disabled={queue.length === 0 || status === "offline"} onClick={onTogglePlayPause} className="dock-control now-playing-play-button">{isPlaying ? <Pause size={18} /> : <Play size={18} />}</button>
                <button type="button" data-dock-control="next" aria-label="Próxima" title="Próxima" disabled={queue.length === 0 || status === "offline"} onClick={onNext} className="dock-control now-playing-transport-button text-text-muted hover:text-text"><SkipForward size={18} /></button>
              </div>
            </div>
            <div className="now-playing-core-progress" aria-hidden="true">
              <span
                className="now-playing-core-progress-fill"
                style={{ width: `${duration > 0 ? Math.min(100, Math.max(0, (displayedElapsed / duration) * 100)) : 0}%` }}
              />
            </div>
          </div>

          <div className="now-playing-dock-side now-playing-dock-side--right">
            <div className="now-playing-dock-side-inner now-playing-dock-side-inner--right">
              <div className="now-playing-seek" data-dock-area="seek">
                <span data-dock-control="elapsed" data-testid="now-playing-time" className="now-playing-time now-playing-time--elapsed"><span data-testid="now-playing-elapsed">{formatClock(displayedElapsed)}</span></span>
                <WakeVolumeSlider
                  value={sliderValue}
                  ariaLabel="Progresso da faixa"
                  min={0}
                  max={duration > 0 ? duration : 0}
                  step={1}
                  disabled={duration <= 0 || status === "offline"}
                  onRangeChange={onSeekChange}
                  kind="seek"
                  dataDockControl="seek"
                  {...seekPointerHandlers}
                  onPointerDown={(event) => {
                    isInteractingRef.current = true;
                    seekOnPointerDown?.(event);
                  }}
                  className="now-playing-seek-slider"
                />
                {showTotal && <span className="now-playing-time now-playing-time--duration"><span aria-hidden="true">/</span><button type="button" data-dock-control="duration" aria-label="Alternar tempo total e restante" aria-pressed={clock.showRemaining} onClick={clock.toggleShowRemaining} className="dock-duration-control">{clock.showRemaining ? formatRemainingClock(displayedElapsed, duration) : formatClock(duration)}</button></span>}
              </div>

            </div>
          </div>
        </div>
      )}
    </section>
  );
}
