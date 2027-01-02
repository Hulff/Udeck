import { Fragment, memo, useEffect, useRef, useState } from "react";
import type { Track } from "@udeck/contracts";
import {
  ChevronDown,
  ChevronUp,
  Flame,
  Headphones,
  Image as ImageIcon,
  Library,
  Maximize2,
  Minimize2,
  Music2,
  Pause,
  Pencil,
  Play,
  Repeat,
  Repeat1,
  Settings,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
  TriangleAlert,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useIsMobile } from "../hooks/useIsMobile";
import { formatClock, formatQueueDuration, formatRemainingClock, toCoverSizeUrl } from "../lib/media";
import { CoverImage } from "./CoverImage";
import { DesktopCrateQueue } from "./desktop/player/DesktopCrateQueue";
import { DesktopDiscCarousel } from "./desktop/player/DesktopDiscCarousel";
import { DesktopStudioBar } from "./desktop/player/DesktopStudioBar";
import { useDeckChoreography } from "./desktop/player/useDeckChoreography";
import { PictureDiscStage } from "./mobile/player/PictureDiscStage";
import { WakeVolumeSlider } from "./WakeVolumeSlider";
import { AmbientBackdrop } from "./AmbientBackdrop";
import { useCoverPalette } from "../hooks/useCoverPalette";
import { useTrackAudioProfile } from "../hooks/useTrackAudioProfile";
import {
  computeDisplayedElapsed,
  getPlayerSongId,
  getQueueItemSongId,
  playbackClockStore,
  resolveEffectiveDuration,
  usePlaybackClock,
  usePlaybackMeta,
  useSeekSlider,
  type PlaybackStateInput,
  type QueueItemInput,
} from "../lib/playbackClock";

/**
 * Isolated progress/seek bar for the fallback PlayerView layout.
 * Keeps 500 ms `usePlaybackClock` ticks scoped away from the full PlayerView tree.
 */
const PlayerSeekProgressBar = memo(function PlayerSeekProgressBar({
  trackId,
  fallbackDurationSec,
  stateDurationSec,
  onSeek,
}: {
  trackId: string | null;
  fallbackDurationSec: number | null;
  stateDurationSec?: number | null;
  onSeek: (elapsedSec: number) => void;
}) {
  const clock = usePlaybackClock(fallbackDurationSec);
  const seekHandlers = useSeekSlider(clock, onSeek);
  const { onChange: onSeekChange, ...seekPointerHandlers } = seekHandlers;
  const audioProfile = useTrackAudioProfile(trackId);

  const duration = resolveEffectiveDuration(clock.durationSec ?? stateDurationSec, fallbackDurationSec) ?? 0;
  const displayedElapsed = computeDisplayedElapsed(
    clock.storeState,
    clock.storeState.nowMs,
    fallbackDurationSec,
  );
  const showTotal = duration > 0 && displayedElapsed <= duration;
  const sliderValue =
    duration > 0
      ? Math.min(duration, clock.isDragging ? displayedElapsed : Math.floor(displayedElapsed))
      : 0;

  return (
    <div className="grid w-full gap-1.5">
      <WakeVolumeSlider
        value={sliderValue}
        min={0}
        max={duration > 0 ? duration : 0}
        step={1}
        disabled={duration <= 0}
        ariaLabel="Progresso da faixa"
        onRangeChange={onSeekChange}
        kind="seek"
        peaks={audioProfile.waveformPeaks}
        {...seekPointerHandlers}
        className="wake-seek w-full"
      />
      <div className="flex items-center justify-between text-[11.5px] font-medium tabular-nums text-text-muted">
        <span data-testid="player-elapsed">{formatClock(displayedElapsed)}</span>
        {showTotal && (
          <button
            type="button"
            aria-label="Alternar tempo total e restante"
            aria-pressed={clock.showRemaining}
            onClick={clock.toggleShowRemaining}
            className="-my-2 min-h-[44px] cursor-pointer rounded-[6px] border-0 bg-transparent px-1.5 text-[11.5px] font-medium tabular-nums text-text-muted transition-colors hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            {clock.showRemaining
              ? formatRemainingClock(displayedElapsed, duration)
              : formatClock(duration)}
          </button>
        )}
      </div>
    </div>
  );
});

export interface PlayerViewProps {
  state: PlaybackStateInput;
  queue: QueueItemInput[];
  tracksById: Map<string, Track>;
  isLoading?: boolean;
  onPlayIndex: (index: number) => void;
  onTogglePlayPause: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSeek: (elapsedSec: number) => void;
  onVolumeChange: (volume: number) => void;
  onToggleRepeat: () => void;
  onToggleRandom: () => void;
  onToggleConsume: () => void;
  onMoveItem: (fromPosition: number, toPosition: number) => void;
  onRemoveItem: (position: number) => void;
  onClearQueue: () => void;
  onNavigateLibrary: () => void;
  onNavigateSettings: () => void;
  onEditCurrentTrack?: (track: Track) => void;
  onChangeCurrentCover?: (track: Track) => void;
  entranceActive?: boolean;
  focusMode?: boolean;
  onToggleFocusMode?: (next?: boolean) => void;
}

export const PlayerView = memo(function PlayerView({
  state,
  queue,
  tracksById,
  isLoading = false,
  onPlayIndex,
  onTogglePlayPause,
  onNext,
  onPrev,
  onSeek,
  onVolumeChange,
  onToggleRepeat,
  onToggleRandom,
  onToggleConsume,
  onMoveItem,
  onRemoveItem,
  onClearQueue,
  onNavigateLibrary,
  onNavigateSettings,
  onEditCurrentTrack,
  onChangeCurrentCover,
  entranceActive = false,
  focusMode = false,
  onToggleFocusMode,
}: PlayerViewProps) {
  const isMobile = useIsMobile();
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const dragIndexRef = useRef<number | null>(null);
  const lastNonZeroVolumeRef = useRef<number>(78);
  const playbackMeta = usePlaybackMeta();
  const paletteSongId = playbackMeta.songId ?? getPlayerSongId(state);
  const paletteQueueItem =
    (paletteSongId ? queue.find((item) => getQueueItemSongId(item) === paletteSongId) : undefined) ??
    (playbackMeta.trackId
      ? queue.find((item) => item.trackId === playbackMeta.trackId)
      : undefined);
  const paletteTrackId =
    paletteQueueItem?.trackId ?? playbackMeta.trackId ?? state.trackId ?? queue[0]?.trackId ?? null;
  useCoverPalette(paletteTrackId ? tracksById.get(paletteTrackId)?.coverRef : null);

  useEffect(() => {
    playbackClockStore.syncSnapshot(state);
  }, [state]);

  useEffect(() => {
    if (queue.length === 0) {
      setConfirmingClear(false);
    }
  }, [queue.length]);

  const status = state.state ?? state.status;
  const activeSongId = playbackMeta.songId ?? getPlayerSongId(state);
  const activeTrackId = playbackMeta.trackId ?? state.trackId ?? null;

  const activeBySongIdForDeck = activeSongId
    ? queue.findIndex((item) => getQueueItemSongId(item) === activeSongId)
    : -1;
  const activeIndexForDeck =
    activeBySongIdForDeck >= 0
      ? activeBySongIdForDeck
      : activeTrackId
        ? queue.findIndex((item) => item.trackId === activeTrackId)
        : -1;
  const deckChoreo = useDeckChoreography(activeIndexForDeck, playbackMeta.isPlaying);

  useEffect(() => {
    if (isMobile || queue.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "Escape" && focusMode) {
        e.preventDefault();
        onToggleFocusMode?.(false);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        deckChoreo.triggerTrackChange(Math.min(queue.length - 1, Math.max(0, activeIndexForDeck) + 1));
        onNext();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        deckChoreo.triggerTrackChange(Math.max(0, Math.max(0, activeIndexForDeck) - 1));
        onPrev();
      } else if (e.code === "Space") {
        e.preventDefault();
        onTogglePlayPause();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isMobile, queue.length, focusMode, onToggleFocusMode, deckChoreo, activeIndexForDeck, onNext, onPrev, onTogglePlayPause]);

  const volume = state.volume ?? 0;
  if (volume > 0) {
    lastNonZeroVolumeRef.current = volume;
  }

  if (isLoading) {
    return (
      <section
        data-testid="player-loading"
        aria-busy="true"
        aria-label="Carregando player"
        className="mx-auto w-full max-w-[1120px] px-4 py-6 sm:px-6 lg:px-8"
      >
        <div className="grid min-h-[420px] grid-cols-1 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-8">
          <div className="flex flex-col items-center gap-4 rounded-[12px] border border-border bg-surface p-5 lg:items-start">
            <div className="h-32 w-32 rounded-[12px] bg-surface-raised sm:h-44 sm:w-44 lg:h-[280px] lg:w-[280px]" />
            <div className="h-5 w-48 rounded-[8px] bg-surface-raised" />
            <div className="h-4 w-36 rounded-[8px] bg-surface-raised" />
            <div className="h-3 w-full rounded-[8px] bg-surface-raised" />
            <div className="flex gap-3">
              <div className="h-11 w-11 rounded-[10px] bg-surface-raised" />
              <div className="h-11 w-11 rounded-full bg-surface-raised" />
              <div className="h-11 w-11 rounded-[10px] bg-surface-raised" />
            </div>
          </div>
          <div className="grid content-start gap-3 rounded-[12px] border border-border bg-surface p-5">
            <div className="h-5 w-40 rounded-[8px] bg-surface-raised" />
            <div className="h-14 w-full rounded-[10px] bg-surface-raised" />
            <div className="h-14 w-full rounded-[10px] bg-surface-raised" />
            <div className="h-14 w-full rounded-[10px] bg-surface-raised" />
          </div>
        </div>
      </section>
    );
  }

  if (state.errorCode === "LIBRARY_OUTSIDE_MPD") {
    return (
      <section
        data-testid="player-error-card"
        role="alert"
        className="mx-auto grid min-h-[420px] w-full max-w-[680px] place-items-center px-4 py-8 sm:px-6"
      >
        <div className="grid w-full justify-items-start gap-4 rounded-[12px] border border-warning bg-surface p-6 text-text">
          <div className="grid h-11 w-11 place-items-center rounded-[10px] bg-surface-raised text-warning">
            <TriangleAlert size={22} aria-hidden="true" />
          </div>
          <div className="grid gap-1.5">
            <h1 className="m-0 text-[18px] font-semibold text-text">
              Biblioteca fora do music_directory do MPD
            </h1>
            <p className="m-0 text-[13px] leading-relaxed text-text-muted">
              Ajuste a opção <code>music_directory</code> em <code>~/.config/mpd/mpd.conf</code> para
              apontar para a pasta pai da biblioteca local e reinicie o MPD.
            </p>
          </div>
          <button
            type="button"
            onClick={onNavigateSettings}
            className="primary-button inline-flex min-h-[44px] items-center gap-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Settings size={16} aria-hidden="true" />
            <span>Configurar MPD</span>
          </button>
        </div>
      </section>
    );
  }

  if (status === "offline") {
    return (
      <section
        data-testid="player-offline-card"
        role="alert"
        className="mx-auto grid min-h-[420px] w-full max-w-[680px] place-items-center px-4 py-8 sm:px-6"
      >
        <div className="grid w-full justify-items-start gap-4 rounded-[12px] border border-border-strong bg-surface p-6 text-text">
          <div className="grid h-11 w-11 place-items-center rounded-[10px] bg-surface-raised text-warning">
            <TriangleAlert size={22} aria-hidden="true" />
          </div>
          <div className="grid gap-1.5">
            <h1 className="m-0 text-[18px] font-semibold text-text">Player offline</h1>
            <p className="m-0 text-[13px] leading-relaxed text-text-muted">
              O daemon MPD não está acessível no momento. Verifique se o serviço está ativo em loopback ou
              Unix socket.
            </p>
          </div>
          <button
            type="button"
            onClick={onNavigateSettings}
            className="primary-button inline-flex min-h-[44px] items-center gap-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Settings size={16} aria-hidden="true" />
            <span>Configurar MPD</span>
          </button>
        </div>
      </section>
    );
  }

  if (queue.length === 0 && !activeTrackId) {
    return (
      <section
        data-testid="player-empty-card"
        className="mx-auto grid min-h-[420px] w-full max-w-[680px] place-items-center px-4 py-8 sm:px-6"
      >
        <div className="grid w-full justify-items-center gap-4 rounded-[12px] border border-border bg-surface p-8 text-center text-text">
          <div className="grid h-12 w-12 place-items-center rounded-[12px] bg-surface-raised text-accent">
            <Headphones size={24} aria-hidden="true" />
          </div>
          <div className="grid gap-1.5">
            <h1 className="m-0 text-[18px] font-semibold text-text">Nada tocando</h1>
            <p className="m-0 max-w-[340px] text-[13px] leading-relaxed text-text-muted">
              Escolha uma faixa na biblioteca ou peça uma música no chat para montar a fila de reprodução.
            </p>
          </div>
          <button
            type="button"
            onClick={onNavigateLibrary}
            className="primary-button inline-flex min-h-[44px] items-center gap-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Library size={16} aria-hidden="true" />
            <span>Ir para a Biblioteca</span>
          </button>
        </div>
      </section>
    );
  }

  const activeBySongId = activeSongId
    ? queue.findIndex((item) => getQueueItemSongId(item) === activeSongId)
    : -1;
  const activeIndex =
    activeBySongId >= 0
      ? activeBySongId
      : activeTrackId
        ? queue.findIndex((item) => item.trackId === activeTrackId)
        : -1;
  const matchedQueueItem =
    activeIndex >= 0 ? queue[activeIndex] : queue.length > 0 ? queue[0] : undefined;
  const resolvedTrackId = matchedQueueItem?.trackId ?? activeTrackId;
  const currentTrackMeta = resolvedTrackId ? tracksById.get(resolvedTrackId) : undefined;

  const title = currentTrackMeta?.title || matchedQueueItem?.title || "Nenhuma faixa em reprodução";
  const artist = currentTrackMeta?.artist || matchedQueueItem?.artist || "Artista desconhecido";
  const albumPart = currentTrackMeta?.album?.trim() || "";
  const yearPart = currentTrackMeta?.year ? String(currentTrackMeta.year) : "";
  const albumYear = [albumPart, yearPart].filter(Boolean).join(" · ");

  const isPlaying = playbackMeta.isPlaying;
  const fallbackDurationSec = currentTrackMeta?.duration_sec ?? matchedQueueItem?.durationSec ?? null;
  const isMuted = volume <= 0;

  const totalQueueSec = queue.reduce((sum, item) => sum + (item.durationSec ?? 0), 0);
  const queueCountLabel = `${queue.length} ${queue.length === 1 ? "faixa" : "faixas"}`;
  const queueSummary =
    totalQueueSec > 0
      ? `Fila · ${queueCountLabel} · ${formatQueueDuration(totalQueueSec)}`
      : `Fila · ${queueCountLabel}`;

  const controlsDisabled = queue.length === 0;

  if (!isMobile) {
    return (
      <section
        data-testid="player-view"
        aria-label="Player"
        className={`player-view player-view--desktop-discs${focusMode ? " is-focus-mode" : ""}`}
      >
        <AmbientBackdrop />

        {onToggleFocusMode && (
          <button
            type="button"
            data-testid="desktop-focus-toggle"
            aria-label={focusMode ? "Sair do Modo Foco" : "Modo Foco"}
            title={focusMode ? "Sair do Modo Foco (Esc)" : "Modo Foco"}
            aria-pressed={focusMode}
            onClick={() => onToggleFocusMode()}
            className="player-chip-btn fixed right-6 top-4 z-40 inline-flex min-h-[34px] items-center gap-1.5 px-2.5 text-[12px] font-medium"
          >
            {focusMode ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
            <span>{focusMode ? "Sair do Foco" : "Modo Foco"}</span>
          </button>
        )}

        <div data-testid="player-now-playing" className="flex min-h-0 flex-1 flex-col justify-between gap-3">
          <DesktopDiscCarousel
            queue={queue}
            activeIndex={activeIndex}
            tracksById={tracksById}
            phase={deckChoreo.phase}
            isFastFlip={deckChoreo.isFastFlip}
            isPlaying={isPlaying}
            entranceActive={entranceActive}
            onTogglePlayPause={onTogglePlayPause}
            onSelectIndex={(idx) => {
              deckChoreo.triggerTrackChange(idx);
              onPlayIndex(idx);
            }}
          />

          <DesktopStudioBar
            trackId={resolvedTrackId}
            track={currentTrackMeta}
            title={title}
            artist={artist}
            albumYear={albumYear}
            codec={currentTrackMeta?.codec}
            activeIndex={activeIndex}
            queueLength={queue.length}
            fallbackDurationSec={fallbackDurationSec}
            isPlaying={isPlaying}
            controlsDisabled={controlsDisabled}
            random={Boolean(state.random)}
            repeat={Boolean(state.repeat)}
            single={Boolean(state.single)}
            volume={volume}
            lastNonZeroVolume={lastNonZeroVolumeRef.current}
            entranceActive={entranceActive}
            onTogglePlayPause={onTogglePlayPause}
            onPrev={() => {
              deckChoreo.triggerTrackChange(Math.max(0, activeIndex - 1));
              onPrev();
            }}
            onNext={() => {
              deckChoreo.triggerTrackChange(Math.min(queue.length - 1, activeIndex + 1));
              onNext();
            }}
            onSeek={onSeek}
            onVolumeChange={onVolumeChange}
            onToggleRandom={onToggleRandom}
            onToggleRepeat={onToggleRepeat}
            onEditCurrentTrack={onEditCurrentTrack}
            onChangeCurrentCover={onChangeCurrentCover}
          />
        </div>

        <DesktopCrateQueue
          queue={queue}
          activeIndex={activeIndex}
          tracksById={tracksById}
          consume={Boolean(state.consume)}
          confirmingClear={confirmingClear}
          entranceActive={entranceActive}
          onSetConfirmingClear={setConfirmingClear}
          onToggleConsume={onToggleConsume}
          onClearQueue={onClearQueue}
          onPlayIndex={(idx) => {
            deckChoreo.triggerTrackChange(idx);
            onPlayIndex(idx);
          }}
          onMoveItem={onMoveItem}
          onRemoveItem={onRemoveItem}
        />
      </section>
    );
  }

  return (
    <section
      data-testid="player-view"
      aria-label="Player"
      className="player-view mx-auto w-full max-w-[1160px] px-4 py-4 sm:px-6 sm:py-6 lg:px-8"
    >
      <AmbientBackdrop />
      <div className="player-layout grid grid-cols-1 gap-5 lg:grid-cols-[minmax(360px,430px)_minmax(0,1fr)] lg:items-start lg:gap-6">
        {/* Left Column: Now Playing */}
        <div
          data-testid="player-now-playing"
          className="player-now-playing glass-card relative flex flex-col gap-6 overflow-hidden p-5 sm:p-7"
        >
          <span className="player-card-backdrop" aria-hidden="true">
            <CoverImage
              src={currentTrackMeta?.coverRef}
              alt=""
              className="h-full w-full object-cover"
              fallback={<span />}
            />
          </span>

          <div className="relative z-10 flex w-full flex-col items-center gap-4">
            <div className="player-cover-stage relative flex w-full justify-center">
              <span className="player-cover-glow" aria-hidden="true" />
              <PictureDiscStage
                trackId={resolvedTrackId}
                coverRef={currentTrackMeta?.coverRef}
                isPlaying={isPlaying}
                className="mp-disc-stage--desktop"
              />
            </div>

            <div className="player-track-meta grid w-full min-w-0 gap-1 text-center">
              <h1 className="m-0 line-clamp-2 text-[20px] font-bold leading-tight tracking-[-0.02em] text-text sm:text-[22px]">
                {title}
              </h1>
              <p className="m-0 truncate text-[14px] font-medium text-text/80">{artist}</p>
              {(albumYear || currentTrackMeta?.codec) && (
                <div className="player-track-submeta mt-1 inline-flex flex-wrap items-center justify-center gap-2 text-[12px] text-text-muted">
                  {albumYear && <span className="truncate">{albumYear}</span>}
                  {currentTrackMeta?.codec && (
                    <span className="player-codec-badge">{(currentTrackMeta.codec || "").toUpperCase()}</span>
                  )}
                </div>
              )}
              {currentTrackMeta && (onEditCurrentTrack || onChangeCurrentCover) && (
                <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                  {onChangeCurrentCover && (
                    <button
                      type="button"
                      className="secondary-button inline-flex min-h-[34px] items-center gap-1.5 px-2.5 text-[12px]"
                      onClick={() => onChangeCurrentCover(currentTrackMeta)}
                    >
                      <ImageIcon size={14} aria-hidden="true" />
                      <span>Alterar capa</span>
                    </button>
                  )}
                  {onEditCurrentTrack && (
                    <button
                      type="button"
                      className="secondary-button inline-flex min-h-[34px] items-center gap-1.5 px-2.5 text-[12px]"
                      onClick={() => onEditCurrentTrack(currentTrackMeta)}
                    >
                      <Pencil size={14} aria-hidden="true" />
                      <span>Editar tags</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="relative z-10 flex w-full flex-col gap-4">
            {/* Seek waveform */}
            <PlayerSeekProgressBar
              trackId={resolvedTrackId}
              fallbackDurationSec={fallbackDurationSec}
              stateDurationSec={state.durationSec}
              onSeek={onSeek}
            />

            {/* Unified Transport Controls */}
            <div className="player-transport flex items-center justify-center gap-3">
              <button
                type="button"
                aria-label="Aleatório"
                title="Aleatório"
                aria-pressed={state.random}
                onClick={onToggleRandom}
                className={`player-ctrl-btn inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[12px] border border-transparent bg-transparent text-text-muted transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                  state.random ? "is-active" : "hover:bg-surface-raised/60 hover:text-text"
                }`}
              >
                <Shuffle size={18} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Anterior"
                title="Anterior"
                disabled={controlsDisabled}
                onClick={onPrev}
                className="player-ctrl-btn is-skip inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[12px] border border-transparent bg-transparent text-text transition-all hover:bg-surface-raised/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45"
              >
                <SkipBack size={20} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={isPlaying ? "Pausar" : "Tocar"}
                title={isPlaying ? "Pausar" : "Tocar"}
                disabled={controlsDisabled}
                onClick={onTogglePlayPause}
                className="player-play-btn inline-grid min-h-[58px] min-w-[58px] place-items-center rounded-full border-0 bg-accent text-on-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45"
              >
                {isPlaying ? <Pause size={22} aria-hidden="true" /> : <Play size={22} aria-hidden="true" />}
              </button>
              <button
                type="button"
                aria-label="Próxima"
                title="Próxima"
                disabled={controlsDisabled}
                onClick={onNext}
                className="player-ctrl-btn is-skip inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[12px] border border-transparent bg-transparent text-text transition-all hover:bg-surface-raised/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45"
              >
                <SkipForward size={20} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Repetir"
                title="Repetir"
                aria-pressed={state.repeat}
                onClick={onToggleRepeat}
                className={`player-ctrl-btn inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[12px] border border-transparent bg-transparent text-text-muted transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                  state.repeat ? "is-active" : "hover:bg-surface-raised/60 hover:text-text"
                }`}
              >
                {state.repeat && state.single ? (
                  <Repeat1 size={18} aria-hidden="true" />
                ) : (
                  <Repeat size={18} aria-hidden="true" />
                )}
              </button>
            </div>

            {/* Minimal Recessed Volume Row */}
            <div className="player-volume-row flex items-center gap-2 rounded-[14px] px-3 py-1.5">
              <button
                type="button"
                aria-label={isMuted ? "Ativar som" : "Silenciar"}
                title={isMuted ? "Ativar som" : "Silenciar"}
                onClick={() => onVolumeChange(isMuted ? lastNonZeroVolumeRef.current || 78 : 0)}
                className="inline-grid min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-[10px] border-0 bg-transparent text-text-muted transition-colors hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                {isMuted ? <VolumeX size={18} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />}
              </button>
              <WakeVolumeSlider
                value={volume}
                ariaLabel="Volume"
                onChange={onVolumeChange}
                className="w-full min-w-0"
              />
              <span className="w-9 shrink-0 text-right text-[12px] font-medium tabular-nums text-text-muted">
                {volume}%
              </span>
            </div>
          </div>
        </div>

        {/* Right Column: Queue */}
        <div
          data-testid="player-queue"
          className="player-queue glass-card flex max-h-[calc(100vh-120px)] min-w-0 flex-col overflow-hidden"
        >
          <div className="player-queue-header flex flex-none flex-wrap items-center justify-between gap-2 px-5 pt-5 pb-4">
            <h2 className="m-0 text-[16px] font-semibold tracking-[-0.015em] text-text tabular-nums">{queueSummary}</h2>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={state.consume}
                onClick={onToggleConsume}
                className={`player-chip-btn inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 px-3 text-[12.5px] font-medium transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                  state.consume ? "is-active" : ""
                }`}
              >
                <Flame size={14} aria-hidden="true" />
                <span>Consumir</span>
              </button>
              {queue.length > 0 && (
                confirmingClear ? (
                  <div className="flex items-center gap-2" role="group" aria-label="Confirmar limpeza da fila">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmingClear(false);
                        onClearQueue();
                      }}
                      className="primary-button min-h-[44px] min-w-[44px] px-3 text-[12px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      Confirmar
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmingClear(false)}
                      className="player-chip-btn min-h-[44px] min-w-[44px] px-3 text-[12px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      Cancelar
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmingClear(true)}
                    className="player-chip-btn min-h-[44px] min-w-[44px] px-3 text-[12.5px] font-medium transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    Limpar fila
                  </button>
                )
              )}
            </div>
          </div>

          <ul
            aria-label="Fila de reprodução"
            className="library-scroll-region m-0 flex min-h-0 min-w-0 flex-1 flex-col gap-1 overflow-y-auto overflow-x-hidden px-3 py-3"
          >
            {queue.map((item, idx) => {
              const isCurrent = idx === activeIndex;
              const isPlayed = activeIndex >= 0 && idx < activeIndex;
              const showUpNextAfter = isCurrent && idx < queue.length - 1;
              const itemTrack = item.trackId ? tracksById.get(item.trackId) : undefined;
              const isDragTarget = dragOverIndex === idx;

              return (
                <Fragment key={`${item.trackId ?? "track"}-${item.position}`}>
                  <li
                    draggable
                    tabIndex={0}
                    aria-current={isCurrent ? "true" : undefined}
                    data-testid={`player-queue-row-${idx}`}
                    onDragStart={(e) => {
                      dragIndexRef.current = idx;
                      try {
                        e.dataTransfer?.setData("text/plain", String(idx));
                        if (e.dataTransfer) {
                          e.dataTransfer.effectAllowed = "move";
                        }
                      } catch {
                        /* ignore synthetic event without dataTransfer */
                      }
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (dragOverIndex !== idx) {
                        setDragOverIndex(idx);
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      let fromIdx = dragIndexRef.current;
                      try {
                        const raw = e.dataTransfer?.getData("text/plain");
                        if (raw !== undefined && raw !== "") {
                          const parsed = Number.parseInt(raw, 10);
                          if (Number.isInteger(parsed)) {
                            fromIdx = parsed;
                          }
                        }
                      } catch {
                        /* fallback to dragIndexRef */
                      }
                      dragIndexRef.current = null;
                      setDragOverIndex(null);
                      if (
                        fromIdx !== null &&
                        fromIdx !== idx &&
                        fromIdx >= 0 &&
                        fromIdx < queue.length
                      ) {
                        onMoveItem(queue[fromIdx].position, item.position);
                      }
                    }}
                    onDragEnd={() => {
                      dragIndexRef.current = null;
                      setDragOverIndex(null);
                    }}
                    onClick={(e) => {
                      const target = e.target as HTMLElement | null;
                      if (target?.closest("[data-row-actions]")) return;
                      onPlayIndex(item.position);
                    }}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter") return;
                      const target = e.target as HTMLElement | null;
                      if (target?.closest("[data-row-actions]") || target?.tagName === "BUTTON") return;
                      e.preventDefault();
                      onPlayIndex(item.position);
                    }}
                    className={`player-queue-row group flex min-h-[56px] w-full min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-[12px] border px-2.5 py-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                      isCurrent
                        ? "active glass-floating border-border-strong"
                        : "border-transparent bg-transparent hover:bg-surface-raised/60"
                    } ${isPlayed ? "is-played" : ""} ${isDragTarget ? "ring-1 ring-accent" : ""}`}
                  >
                    <button
                      type="button"
                      aria-label={`Tocar ${item.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onPlayIndex(item.position);
                      }}
                      className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 rounded-[8px] border-0 bg-transparent px-1 text-left text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      <span
                        className={`grid h-7 w-7 shrink-0 place-items-center rounded-[6px] text-[12px] tabular-nums ${
                          isCurrent ? "text-accent" : "text-text-muted"
                        }`}
                      >
                        {isCurrent && isPlaying ? (
                          <span className="eq-bars" aria-hidden="true">
                            <i />
                            <i />
                            <i />
                          </span>
                        ) : isCurrent ? (
                          <Play size={14} aria-hidden="true" />
                        ) : (
                          idx + 1
                        )}
                      </span>

                      <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-[8px] border border-border bg-surface-raised text-text-muted">
                        <CoverImage
                          src={toCoverSizeUrl(itemTrack?.coverRef, "thumb")}
                          alt=""
                          className="h-full w-full object-cover"
                          fallback={<Music2 size={16} aria-hidden="true" />}
                        />
                      </span>

                      <span className="min-w-0 flex-1">
                        <span
                          className={`block truncate text-[13.5px] font-medium ${
                            isCurrent ? "text-accent" : "text-text"
                          }`}
                        >
                          {item.title}
                        </span>
                        <span className="block truncate text-[12px] text-text-muted">{item.artist}</span>
                      </span>

                      <span className="shrink-0 text-[12px] tabular-nums text-text-muted">
                        {item.durationSec !== null && item.durationSec > 0
                          ? formatClock(item.durationSec)
                          : "—"}
                      </span>
                    </button>

                    <div
                      data-row-actions
                      onClick={(e) => e.stopPropagation()}
                      className="flex shrink-0 items-center"
                    >
                      <button
                        type="button"
                        aria-label="Mover para cima"
                        title={`Mover ${item.title} para cima`}
                        disabled={idx === 0}
                        onClick={() => onMoveItem(item.position, item.position - 1)}
                        className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[8px] border-0 bg-transparent text-text-muted transition-colors hover:bg-surface hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <ChevronUp size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="Mover para baixo"
                        title={`Mover ${item.title} para baixo`}
                        disabled={idx === queue.length - 1}
                        onClick={() => onMoveItem(item.position, item.position + 1)}
                        className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[8px] border-0 bg-transparent text-text-muted transition-colors hover:bg-surface hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <ChevronDown size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="Remover da fila"
                        title={`Remover ${item.title} da fila`}
                        onClick={() => onRemoveItem(item.position)}
                        className="player-row-remove inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[8px] border-0 bg-transparent text-text-muted transition-[color,background-color,opacity] hover:bg-surface hover:text-warning focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                  {showUpNextAfter && (
                    <li
                      role="presentation"
                      className="player-queue-section-label px-3 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-text-muted"
                    >
                      Tocando a seguir
                    </li>
                  )}
                </Fragment>
              );
            })}
          </ul>
        </div>
      </div>
    </section>
  );
});
