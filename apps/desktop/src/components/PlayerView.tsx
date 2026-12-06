import { Fragment, useEffect, useRef, useState } from "react";
import type { Track } from "@udeck/contracts";
import {
  ChevronDown,
  ChevronUp,
  Flame,
  Headphones,
  Library,
  Music2,
  Pause,
  Play,
  Repeat,
  Settings,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
  TriangleAlert,
  Volume2,
  VolumeX,
} from "lucide-react";
import { formatClock, formatQueueDuration, formatRemainingClock, resolveSafeCoverUrl } from "../lib/media";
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
}

export function PlayerView({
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
}: PlayerViewProps) {
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const dragIndexRef = useRef<number | null>(null);
  const lastNonZeroVolumeRef = useRef<number>(78);
  const clock = usePlaybackClock();
  const seekHandlers = useSeekSlider(clock, onSeek);

  useEffect(() => {
    playbackClockStore.syncSnapshot(state);
  }, [state]);

  useEffect(() => {
    if (queue.length === 0) {
      setConfirmingClear(false);
    }
  }, [queue.length]);

  const status = state.state ?? state.status;
  const activeSongId = clock.songId ?? getPlayerSongId(state);
  const activeTrackId = clock.trackId ?? state.trackId ?? null;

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
            <div className="h-32 w-32 animate-pulse rounded-[12px] bg-surface-raised sm:h-44 sm:w-44 lg:h-[280px] lg:w-[280px]" />
            <div className="h-5 w-48 animate-pulse rounded-[8px] bg-surface-raised" />
            <div className="h-4 w-36 animate-pulse rounded-[8px] bg-surface-raised" />
            <div className="h-3 w-full animate-pulse rounded-[8px] bg-surface-raised" />
            <div className="flex gap-3">
              <div className="h-11 w-11 animate-pulse rounded-[10px] bg-surface-raised" />
              <div className="h-11 w-11 animate-pulse rounded-full bg-surface-raised" />
              <div className="h-11 w-11 animate-pulse rounded-[10px] bg-surface-raised" />
            </div>
          </div>
          <div className="grid content-start gap-3 rounded-[12px] border border-border bg-surface p-5">
            <div className="h-5 w-40 animate-pulse rounded-[8px] bg-surface-raised" />
            <div className="h-14 w-full animate-pulse rounded-[10px] bg-surface-raised" />
            <div className="h-14 w-full animate-pulse rounded-[10px] bg-surface-raised" />
            <div className="h-14 w-full animate-pulse rounded-[10px] bg-surface-raised" />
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
  const coverSrc = resolveSafeCoverUrl(currentTrackMeta?.coverRef);

  const isPlaying = clock.isPlaying;
  const fallbackDurationSec = currentTrackMeta?.duration_sec ?? matchedQueueItem?.durationSec ?? null;
  const duration = resolveEffectiveDuration(clock.durationSec ?? state.durationSec, fallbackDurationSec) ?? 0;
  const displayedElapsed = computeDisplayedElapsed(clock.storeState, clock.storeState.nowMs, fallbackDurationSec);
  const showTotal = duration > 0 && displayedElapsed <= duration;
  const sliderValue =
    duration > 0 ? Math.min(duration, clock.isDragging ? displayedElapsed : Math.floor(displayedElapsed)) : 0;
  const isMuted = volume <= 0;

  const totalQueueSec = queue.reduce((sum, item) => sum + (item.durationSec ?? 0), 0);
  const queueCountLabel = `${queue.length} ${queue.length === 1 ? "faixa" : "faixas"}`;
  const queueSummary =
    totalQueueSec > 0
      ? `Fila · ${queueCountLabel} · ${formatQueueDuration(totalQueueSec)}`
      : `Fila · ${queueCountLabel}`;

  const controlsDisabled = queue.length === 0;

  return (
    <section
      data-testid="player-view"
      aria-label="Player"
      className="mx-auto w-full max-w-[1120px] px-4 py-4 sm:px-6 sm:py-6 lg:px-8"
    >
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start lg:gap-8">
        {/* Left Column: Now Playing */}
        <div
          data-testid="player-now-playing"
          className="flex flex-col items-center gap-4 rounded-[12px] border border-border bg-surface p-4 sm:p-5 lg:items-stretch"
        >
          <div className="flex w-full items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-accent">
              Tocando agora
            </span>
          </div>

          <div className="flex w-full flex-col items-center gap-3 sm:flex-row sm:items-center sm:gap-5 lg:flex-col lg:items-center lg:gap-4">
            <div className="grid h-28 w-28 shrink-0 place-items-center overflow-hidden rounded-[12px] border border-border bg-surface-raised text-text-muted sm:h-36 sm:w-36 lg:h-[280px] lg:w-[280px]">
              {coverSrc ? (
                <img src={coverSrc} alt="" className="h-full w-full object-cover" />
              ) : (
                <Music2 size={42} aria-hidden="true" />
              )}
            </div>

            <div className="grid w-full min-w-0 gap-1 text-center sm:text-left lg:text-center">
              <h1 className="m-0 line-clamp-2 text-[18px] font-semibold leading-snug text-text sm:text-[20px]">
                {title}
              </h1>
              <p className="m-0 truncate text-[14px] text-text-muted">{artist}</p>
              {albumYear && (
                <p className="m-0 truncate text-[12px] text-text-muted">{albumYear}</p>
              )}
            </div>
          </div>

          {/* Seek bar */}
          <div className="grid w-full gap-1.5">
            <input
              type="range"
              min={0}
              max={duration > 0 ? duration : 0}
              step={1}
              value={sliderValue}
              disabled={duration <= 0}
              aria-label="Progresso da faixa"
              {...seekHandlers}
              className="h-2 min-h-[24px] w-full cursor-pointer accent-accent disabled:cursor-not-allowed disabled:opacity-45"
            />
            <div className="flex items-center justify-between text-[12px] tabular-nums text-text-muted">
              <span data-testid="player-elapsed">{formatClock(displayedElapsed)}</span>
              {showTotal && (
                <button
                  type="button"
                  aria-label="Alternar tempo total e restante"
                  aria-pressed={clock.showRemaining}
                  onClick={clock.toggleShowRemaining}
                  className="-my-2 min-h-[44px] cursor-pointer rounded-[6px] border-0 bg-transparent px-1.5 text-[12px] tabular-nums text-text-muted transition-colors hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  {clock.showRemaining
                    ? formatRemainingClock(displayedElapsed, duration)
                    : formatClock(duration)}
                </button>
              )}
            </div>
          </div>

          {/* Primary transport controls */}
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              aria-label="Anterior"
              title="Anterior"
              disabled={controlsDisabled}
              onClick={onPrev}
              className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] border border-border bg-bg text-text-muted transition-colors hover:border-border-strong hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45"
            >
              <SkipBack size={19} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={isPlaying ? "Pausar" : "Tocar"}
              title={isPlaying ? "Pausar" : "Tocar"}
              disabled={controlsDisabled}
              onClick={onTogglePlayPause}
              className="inline-grid min-h-[48px] min-w-[48px] place-items-center rounded-full border-0 bg-accent text-on-accent transition-opacity hover:opacity-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isPlaying ? <Pause size={20} aria-hidden="true" /> : <Play size={20} aria-hidden="true" />}
            </button>
            <button
              type="button"
              aria-label="Próxima"
              title="Próxima"
              disabled={controlsDisabled}
              onClick={onNext}
              className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] border border-border bg-bg text-text-muted transition-colors hover:border-border-strong hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45"
            >
              <SkipForward size={19} aria-hidden="true" />
            </button>
          </div>

          {/* Volume + Mode toggles */}
          <div className="grid w-full gap-3 border-t border-border pt-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label={isMuted ? "Ativar som" : "Silenciar"}
                title={isMuted ? "Ativar som" : "Silenciar"}
                onClick={() => onVolumeChange(isMuted ? lastNonZeroVolumeRef.current || 78 : 0)}
                className="inline-grid min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-[10px] border-0 bg-transparent text-text-muted transition-colors hover:bg-surface-raised hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                {isMuted ? <VolumeX size={18} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={volume}
                aria-label="Volume"
                onChange={(e) => onVolumeChange(Number(e.target.value))}
                className="h-2 min-h-[24px] w-full min-w-0 cursor-pointer accent-accent"
              />
              <span className="w-9 shrink-0 text-right text-[12px] tabular-nums text-text-muted">
                {volume}%
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2" role="group" aria-label="Modos de reprodução">
              <button
                type="button"
                aria-pressed={state.repeat}
                onClick={onToggleRepeat}
                className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-[10px] border px-2 text-[12px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                  state.repeat
                    ? "border-accent bg-surface-raised text-accent"
                    : "border-border bg-bg text-text-muted hover:border-border-strong hover:text-text"
                }`}
              >
                <Repeat size={15} aria-hidden="true" />
                <span>Repetir</span>
              </button>
              <button
                type="button"
                aria-pressed={state.random}
                onClick={onToggleRandom}
                className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-[10px] border px-2 text-[12px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                  state.random
                    ? "border-accent bg-surface-raised text-accent"
                    : "border-border bg-bg text-text-muted hover:border-border-strong hover:text-text"
                }`}
              >
                <Shuffle size={15} aria-hidden="true" />
                <span>Aleatório</span>
              </button>
              <button
                type="button"
                aria-pressed={state.consume}
                onClick={onToggleConsume}
                className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-[10px] border px-2 text-[12px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                  state.consume
                    ? "border-accent bg-surface-raised text-accent"
                    : "border-border bg-bg text-text-muted hover:border-border-strong hover:text-text"
                }`}
              >
                <Flame size={15} aria-hidden="true" />
                <span>Consumir</span>
              </button>
            </div>
          </div>
        </div>

        {/* Right Column: Queue */}
        <div
          data-testid="player-queue"
          className="flex max-h-[calc(100vh-140px)] min-w-0 flex-col gap-3 overflow-hidden rounded-[12px] border border-border bg-surface p-4 sm:p-5"
        >
          <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
            <h2 className="m-0 text-[15px] font-semibold text-text tabular-nums">{queueSummary}</h2>
            {queue.length > 0 && (
              <div className="flex items-center gap-2">
                {confirmingClear ? (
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
                      className="secondary-button min-h-[44px] min-w-[44px] px-3 text-[12px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      Cancelar
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmingClear(true)}
                    className="secondary-button min-h-[44px] min-w-[44px] px-3 text-[12px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    Limpar fila
                  </button>
                )}
              </div>
            )}
          </div>

          <ul
            aria-label="Fila de reprodução"
            className="library-scroll-region m-0 flex min-h-0 min-w-0 flex-1 flex-col gap-1.5 overflow-y-auto overflow-x-hidden p-0 pr-1"
          >
            {queue.map((item, idx) => {
              const isCurrent = idx === activeIndex;
              const itemTrack = item.trackId ? tracksById.get(item.trackId) : undefined;
              const itemCover = resolveSafeCoverUrl(itemTrack?.coverRef);
              const showUpNextAfter = isCurrent && idx < queue.length - 1;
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
                    className={`player-queue-row group flex min-h-[56px] w-full min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-[10px] border px-2 py-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                      isCurrent
                        ? "active border-border-strong border-l-2 border-l-accent bg-surface-raised"
                        : "border-border bg-bg hover:border-border-strong hover:bg-surface-raised"
                    } ${isDragTarget ? "ring-1 ring-accent" : ""}`}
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

                      <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-[6px] border border-border bg-surface-raised text-text-muted">
                        {itemCover ? (
                          <img src={itemCover} alt="" className="h-full w-full object-cover" />
                        ) : (
                          <Music2 size={16} aria-hidden="true" />
                        )}
                      </span>

                      <span className="min-w-0 flex-1">
                        <span
                          className={`block truncate text-[13px] font-medium ${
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
                        className="player-row-remove inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[8px] border-0 bg-transparent text-text-muted transition-all hover:bg-surface hover:text-warning focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                  {showUpNextAfter && (
                    <li
                      role="presentation"
                      className="px-2 pt-2.5 pb-0.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-text-muted"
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
}
