import { memo, type CSSProperties } from "react";
import type { Track } from "@udeck/contracts";
import {
  Heart,
  Image as ImageIcon,
  Pause,
  Pencil,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useFavorites } from "../../../hooks/useFavorites";
import { useTrackAudioProfile } from "../../../hooks/useTrackAudioProfile";
import { formatClock, formatRemainingClock } from "../../../lib/media";
import {
  computeDisplayedElapsed,
  resolveEffectiveDuration,
  usePlaybackClock,
  useSeekSlider,
} from "../../../lib/playbackClock";
import { WakeVolumeSlider } from "../../WakeVolumeSlider";

export interface DesktopStudioBarProps {
  trackId: string | null;
  track: Track | null | undefined;
  title: string;
  artist: string;
  albumYear: string;
  codec?: string | null;
  activeIndex: number;
  queueLength: number;
  fallbackDurationSec: number | null;
  isPlaying: boolean;
  controlsDisabled: boolean;
  random: boolean;
  repeat: boolean;
  single: boolean;
  volume: number;
  lastNonZeroVolume: number;
  entranceActive?: boolean;
  onTogglePlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (sec: number) => void;
  onVolumeChange: (vol: number) => void;
  onToggleRandom: () => void;
  onToggleRepeat: () => void;
  onEditCurrentTrack?: (track: Track) => void;
  onChangeCurrentCover?: (track: Track) => void;
}

/**
 * Isolated middle-column Track Spectrum component.
 * Subscribes to `usePlaybackClock` internally so `currentTime` ticks
 * never re-render the 3D carousel or the crate queue.
 */
const TrackSpectrum = memo(function TrackSpectrum({
  trackId,
  fallbackDurationSec,
  onSeek,
}: {
  trackId: string | null;
  fallbackDurationSec: number | null;
  onSeek: (sec: number) => void;
}) {
  const clock = usePlaybackClock(fallbackDurationSec);
  const seekHandlers = useSeekSlider(clock, onSeek);
  const { onChange: onSeekChange, ...seekPointerHandlers } = seekHandlers;
  const audioProfile = useTrackAudioProfile(trackId);

  const duration = resolveEffectiveDuration(clock.durationSec, fallbackDurationSec) ?? 0;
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
    <div
      data-testid="desktop-track-spectrum"
      className="desktop-track-spectrum flex min-w-0 items-center gap-3 rounded-[14px] px-3.5 py-1.5"
    >
      <span
        data-testid="player-elapsed"
        className="w-10 shrink-0 font-mono text-[11.5px] font-medium tabular-nums text-text-muted"
      >
        {formatClock(displayedElapsed)}
      </span>

      <div className="min-w-0 flex-1">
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
      </div>

      {showTotal ? (
        <button
          type="button"
          aria-label="Alternar tempo total e restante"
          aria-pressed={clock.showRemaining}
          onClick={clock.toggleShowRemaining}
          className="-my-2 w-12 shrink-0 cursor-pointer rounded-[6px] border-0 bg-transparent px-1 text-right font-mono text-[11.5px] font-medium tabular-nums text-text-muted transition-colors hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {clock.showRemaining
            ? formatRemainingClock(displayedElapsed, duration)
            : formatClock(duration)}
        </button>
      ) : (
        <span className="w-12 shrink-0 text-right font-mono text-[11.5px] text-text-muted tabular-nums">
          --:--
        </span>
      )}
    </div>
  );
});

/**
 * 3-column Studio Bar: Left (Metadata) | Center (Isolated TrackSpectrum ONLY) | Right (All Controls).
 */
export const DesktopStudioBar = memo(function DesktopStudioBar({
  trackId,
  track,
  title,
  artist,
  albumYear,
  codec,
  activeIndex,
  queueLength,
  fallbackDurationSec,
  isPlaying,
  controlsDisabled,
  random,
  repeat,
  single,
  volume,
  lastNonZeroVolume,
  entranceActive = false,
  onTogglePlayPause,
  onPrev,
  onNext,
  onSeek,
  onVolumeChange,
  onToggleRandom,
  onToggleRepeat,
  onEditCurrentTrack,
  onChangeCurrentCover,
}: DesktopStudioBarProps) {
  const { isFavorite, toggleFavorite } = useFavorites();
  const isMuted = volume <= 0;
  const favActive = Boolean(trackId && isFavorite(trackId));
  const trackPosLabel = queueLength > 0 && activeIndex >= 0 ? `#${activeIndex + 1}/${queueLength}` : null;

  return (
    <section
      data-testid="desktop-studio-bar"
      className={`desktop-studio-bar glass-card${entranceActive ? " enter-el" : ""}`}
      style={entranceActive ? ({ "--ex": "0px", "--ey": "16px", "--ed": "130ms" } as CSSProperties) : undefined}
    >
      {/* Left: Metadata with 150ms crossfade */}
      <div key={trackId ?? title} className="desktop-studio-meta min-w-0">
        <div className="flex items-center justify-between gap-2">
          <h1 className="m-0 min-w-0 truncate text-[18px] font-bold leading-tight tracking-[-0.02em] text-text">
            {title}
          </h1>
          {track && (onChangeCurrentCover || onEditCurrentTrack) && (
            <div className="flex shrink-0 items-center gap-1">
              {onChangeCurrentCover && (
                <button
                  type="button"
                  aria-label="Alterar capa"
                  title="Alterar capa"
                  onClick={() => onChangeCurrentCover(track)}
                  className="inline-grid h-7 w-7 place-items-center rounded-[8px] border border-transparent bg-transparent text-text-muted transition-colors hover:bg-surface-raised hover:text-text"
                >
                  <ImageIcon size={14} aria-hidden="true" />
                </button>
              )}
              {onEditCurrentTrack && (
                <button
                  type="button"
                  aria-label="Editar tags"
                  title="Editar tags"
                  onClick={() => onEditCurrentTrack(track)}
                  className="inline-grid h-7 w-7 place-items-center rounded-[8px] border border-transparent bg-transparent text-text-muted transition-colors hover:bg-surface-raised hover:text-text"
                >
                  <Pencil size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>
        <p className="m-0 mt-0.5 truncate text-[13px] font-medium text-text/75">
          {artist}
        </p>
        {(albumYear || codec || trackPosLabel) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] text-text-muted">
            {albumYear && <span className="truncate font-sans text-[11.5px]">{albumYear}</span>}
            {codec && <span className="player-codec-badge">{codec.toUpperCase()}</span>}
            {trackPosLabel && <span className="player-codec-badge">{trackPosLabel}</span>}
          </div>
        )}
      </div>

      {/* Middle: ONLY TrackSpectrum */}
      <TrackSpectrum
        trackId={trackId}
        fallbackDurationSec={fallbackDurationSec}
        onSeek={onSeek}
      />

      {/* Right: All Controls (Transport row + Favorite & Volume row) */}
      <div className="desktop-studio-controls flex w-[252px] shrink-0 flex-col gap-1.5">
        <div className="flex items-center justify-between gap-1">
          <button
            type="button"
            aria-label="Aleatório"
            title="Aleatório"
            aria-pressed={random}
            onClick={onToggleRandom}
            className={`player-ctrl-btn inline-grid h-9 w-9 place-items-center rounded-[10px] border border-transparent bg-transparent text-text-muted transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              random ? "is-active" : "hover:bg-surface-raised/60 hover:text-text"
            }`}
          >
            <Shuffle size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Anterior"
            title="Anterior"
            disabled={controlsDisabled}
            onClick={onPrev}
            className="player-ctrl-btn is-skip inline-grid h-9 w-9 place-items-center rounded-[10px] border border-transparent bg-transparent text-text transition-all hover:bg-surface-raised/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45"
          >
            <SkipBack size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={isPlaying ? "Pausar" : "Tocar"}
            title={isPlaying ? "Pausar" : "Tocar"}
            disabled={controlsDisabled}
            onClick={onTogglePlayPause}
            className="player-play-btn inline-grid h-[46px] w-[46px] place-items-center rounded-full border-0 bg-accent text-on-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isPlaying ? <Pause size={20} aria-hidden="true" /> : <Play size={20} aria-hidden="true" />}
          </button>
          <button
            type="button"
            aria-label="Próxima"
            title="Próxima"
            disabled={controlsDisabled}
            onClick={onNext}
            className="player-ctrl-btn is-skip inline-grid h-9 w-9 place-items-center rounded-[10px] border border-transparent bg-transparent text-text transition-all hover:bg-surface-raised/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45"
          >
            <SkipForward size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Repetir"
            title="Repetir"
            aria-pressed={repeat}
            onClick={onToggleRepeat}
            className={`player-ctrl-btn inline-grid h-9 w-9 place-items-center rounded-[10px] border border-transparent bg-transparent text-text-muted transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              repeat ? "is-active" : "hover:bg-surface-raised/60 hover:text-text"
            }`}
          >
            {repeat && single ? (
              <Repeat1 size={16} aria-hidden="true" />
            ) : (
              <Repeat size={16} aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label={favActive ? "Remover dos favoritos" : "Favoritar"}
            title={favActive ? "Remover dos favoritos" : "Favoritar"}
            aria-pressed={favActive}
            disabled={!trackId}
            onClick={() => trackId && toggleFavorite(trackId)}
            className={`inline-grid h-7 w-7 shrink-0 place-items-center rounded-[8px] border-0 bg-transparent transition-colors ${
              favActive ? "text-accent" : "text-text-muted hover:text-text"
            }`}
          >
            <Heart size={15} fill={favActive ? "currentColor" : "none"} aria-hidden="true" />
          </button>

          <button
            type="button"
            aria-label={isMuted ? "Ativar som" : "Silenciar"}
            title={isMuted ? "Ativar som" : "Silenciar"}
            onClick={() => onVolumeChange(isMuted ? lastNonZeroVolume || 78 : 0)}
            className="inline-grid h-7 w-7 shrink-0 place-items-center rounded-[8px] border-0 bg-transparent text-text-muted transition-colors hover:text-text"
          >
            {isMuted ? <VolumeX size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
          </button>

          <input
            type="range"
            aria-label="Volume"
            min={0}
            max={100}
            step={1}
            value={volume}
            onChange={(e) => onVolumeChange(Number(e.currentTarget.value))}
            className="h-1.5 min-w-0 flex-1 cursor-pointer accent-accent"
          />

          <span className="w-8 shrink-0 text-right font-mono text-[11px] font-medium tabular-nums text-text-muted">
            {volume}%
          </span>
        </div>
      </div>
    </section>
  );
});
