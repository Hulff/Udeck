import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { PlayerStatus, Track } from "@udeck/contracts";
import { ChevronDown, Maximize2, Pencil } from "lucide-react";
import { useFavorites } from "../../../hooks/useFavorites";
import { useIdleFocus } from "../../../hooks/useIdleFocus";
import { useProgressiveCover } from "../../../hooks/useProgressiveCover";
import { useTrackAudioProfile } from "../../../hooks/useTrackAudioProfile";
import { cn } from "../../../lib/cn";
import { toCoverSizeUrl } from "../../../lib/media";
import type { QueueItemInput } from "../../../lib/playbackClock";
import { WakeShield } from "../WakeShield";
import { PictureDiscStage } from "./PictureDiscStage";
import { PlayerMetadata } from "./PlayerMetadata";
import { PlayerTransport } from "./PlayerTransport";
import { PlayerWaveform } from "./PlayerWaveform";
import { VinylQueueShelf } from "./VinylQueueShelf";

export interface MobileFullPlayerProps {
  open: boolean;
  onClose: () => void;
  track?: Track | null;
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
  canRestoreOrder?: boolean;
  shuffleSeq?: number;
  queue: QueueItemInput[];
  activeTrackId?: string | null;
  resolveCoverRef?: (item: QueueItemInput) => string | null;
  onTogglePlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (sec: number) => void;
  onToggleRandom: () => void;
  onRestoreOrder?: () => void;
  onToggleRepeat: () => void;
  onToggleConsume: () => void;
  onPlayIndex: (index: number) => void;
  onMoveQueueItem: (fromPosition: number, toPosition: number) => void;
  onRemoveQueueItem: (position: number) => void;
  onClearQueue: () => void;
  onEditCurrentTrack?: (track: Track) => void;
}

export const MobileFullPlayer = memo(function MobileFullPlayer({
  open,
  onClose,
  track,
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
  canRestoreOrder,
  shuffleSeq,
  queue,
  activeTrackId,
  resolveCoverRef,
  onTogglePlayPause,
  onPrev,
  onNext,
  onSeek,
  onToggleRandom,
  onRestoreOrder,
  onToggleRepeat,
  onToggleConsume,
  onPlayIndex,
  onMoveQueueItem,
  onRemoveQueueItem,
  onClearQueue,
  onEditCurrentTrack,
}: MobileFullPlayerProps) {
  const [infoOpen, setInfoOpen] = useState(false);
  const [focusVars, setFocusVars] = useState<{ discDy: number; captionTop: number }>({
    discDy: 48,
    captionTop: 380,
  });

  const containerRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const { isFavorite, toggleFavorite } = useFavorites();
  const audioProfile = useTrackAudioProfile(track?.id ?? activeTrackId);
  const progressiveCover = useProgressiveCover(
    toCoverSizeUrl(coverRef, "thumb"),
    toCoverSizeUrl(coverRef, "full"),
    40,
  );

  useEffect(() => {
    if (!open) {
      setInfoOpen(false);
    } else if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("udeck:close-sheets"));
    }
    if (!open || typeof document === "undefined") return;
    const prevOverscroll = document.documentElement.style.overscrollBehavior;
    document.documentElement.style.overscrollBehavior = "none";
    return () => {
      document.documentElement.style.overscrollBehavior = prevOverscroll;
    };
  }, [open]);

  const computeFocusGeometry = useCallback(() => {
    const container = containerRef.current;
    const body = bodyRef.current;
    if (!container || !body) return;

    body.scrollTop = 0;

    const discStage =
      body.querySelector<HTMLElement>('[data-testid="mp-disc-frame"]') ??
      body.querySelector<HTMLElement>(".mp-disc-stage");
    if (!discStage) return;

    const containerRect = container.getBoundingClientRect();
    const discRect = discStage.getBoundingClientRect();
    if (containerRect.height <= 0 || discRect.height <= 0) return;

    const currentDiscCenterY = discRect.top - containerRect.top + discRect.height / 2;
    const targetCenterY = containerRect.height * 0.41;
    const discDy = Math.round(targetCenterY - currentDiscCenterY);
    const captionTop = Math.round(targetCenterY + (discRect.height * 1.18) / 2 + 28);

    setFocusVars({ discDy, captionTop });
  }, []);

  const isInputFocused =
    typeof document !== "undefined" &&
    (document.activeElement?.tagName === "INPUT" || document.activeElement?.tagName === "TEXTAREA");

  const { isFocused, enterFocus, exitFocus } = useIdleFocus({
    enabled: open,
    blocked: infoOpen || isInputFocused,
    timeoutMs: 5000,
    onBeforeEnterFocus: computeFocusGeometry,
  });

  const handleManualFocus = () => {
    if (infoOpen) {
      setInfoOpen(false);
    }
    computeFocusGeometry();
    enterFocus();
  };

  const controlsDisabled = queue.length === 0 || status === "offline";
  const isSingleTrack = queue.length === 1;
  const currentIdx = queue.findIndex((item) => Boolean(activeTrackId) && item.trackId === activeTrackId);
  const queueLabel =
    queue.length > 0 ? `${currentIdx >= 0 ? currentIdx + 1 : 1} / ${queue.length} · Local` : "0 / 0 · Local";

  const effectiveTrackId = track?.id ?? activeTrackId ?? null;
  const effectiveAlbum = track?.album?.trim() || album?.trim() || null;

  const focusStyle = {
    "--focus-disc-dy": `${focusVars.discDy}px`,
    "--focus-caption-top": `${focusVars.captionTop}px`,
  } as CSSProperties;

  return (
    <>
      <section
        ref={containerRef}
        style={focusStyle}
        className={cn(
          "mobile-full-player fixed inset-0 z-[60] flex w-full max-w-full flex-col overflow-hidden overscroll-none bg-bg text-text",
          open ? "is-open pointer-events-auto" : "pointer-events-none",
          isSingleTrack && "is-single-track",
          isFocused && "is-idle-focus",
        )}
        aria-hidden={!open}
        role="dialog"
        aria-modal={open || undefined}
        aria-label="Player em tela cheia"
        data-testid="mobile-full-player"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Topbar */}
        <header className="mobile-full-player-header relative z-10 flex shrink-0 items-center justify-between border-b border-border px-2">
          <button
            type="button"
            className="inline-grid h-[44px] w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface"
            aria-label="Recolher player"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }}
          >
            <ChevronDown size={22} aria-hidden="true" />
          </button>

          <div className="flex min-w-0 flex-col items-center">
            <span className="text-[12.5px] font-semibold leading-tight text-text">
              Tocando agora
            </span>
            <span className="font-mono text-[10.5px] leading-tight text-text-muted tabular-nums">
              {queueLabel}
            </span>
          </div>

          <div className="flex shrink-0 items-center">
            {track && onEditCurrentTrack && (
              <button
                type="button"
                className="inline-grid h-[44px] w-[44px] place-items-center rounded-[10px] text-text-muted hover:bg-surface hover:text-text"
                aria-label="Editar faixa"
                title="Editar faixa"
                onClick={() => onEditCurrentTrack(track)}
              >
                <Pencil size={18} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="inline-grid h-[44px] w-[44px] place-items-center rounded-[10px] text-text-muted hover:bg-surface hover:text-text"
              aria-label="Modo foco"
              title="Modo foco"
              onClick={handleManualFocus}
            >
              <Maximize2 size={19} aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Scrollable only when inline info drawer is expanded; fits 100% height otherwise */}
        <div
          ref={bodyRef}
          className={cn(
            "mobile-full-player-body no-scrollbar relative z-10 flex min-h-0 w-full max-w-full flex-1 flex-col justify-between gap-1.5 overflow-x-hidden overscroll-contain px-5 pt-1",
            infoOpen ? "overflow-y-auto" : "overflow-y-hidden",
          )}
        >
          <PictureDiscStage
            trackId={effectiveTrackId}
            coverRef={progressiveCover}
            isPlaying={isPlaying}
          />

          <PlayerMetadata
            track={track}
            title={title}
            artist={artist}
            album={effectiveAlbum}
            isFavorite={Boolean(effectiveTrackId && isFavorite(effectiveTrackId))}
            onToggleFavorite={
              effectiveTrackId ? () => toggleFavorite(effectiveTrackId) : undefined
            }
            infoOpen={infoOpen}
            onToggleInfo={() => setInfoOpen((prev) => !prev)}
          />

          {open && (
            <PlayerWaveform
              trackId={effectiveTrackId}
              title={title}
              peaks={audioProfile.waveformPeaks}
              fallbackDurationSec={durationSec}
              disabled={status === "offline"}
              onSeek={onSeek}
            />
          )}

          <PlayerTransport
            isPlaying={isPlaying}
            disabled={controlsDisabled}
            random={random}
            repeatMode={repeatMode}
            onToggleRandom={onToggleRandom}
            onPrev={onPrev}
            onTogglePlayPause={onTogglePlayPause}
            onNext={onNext}
            onToggleRepeat={onToggleRepeat}
          />

          {!isSingleTrack && (
            <VinylQueueShelf
              queue={queue}
              curIdx={currentIdx}
              isPlaying={isPlaying}
              consume={consume}
              canRestoreOrder={canRestoreOrder}
              shuffleSeq={shuffleSeq}
              resolveCoverRef={resolveCoverRef}
              onTogglePlayPause={onTogglePlayPause}
              onPlayIndex={onPlayIndex}
              onToggleConsume={onToggleConsume}
              onRestoreOrder={onRestoreOrder}
              onClearQueue={onClearQueue}
              onMoveQueueItem={onMoveQueueItem}
              onRemoveQueueItem={onRemoveQueueItem}
            />
          )}
        </div>

        {/* Dedicated Focus Mode Caption — zero text-align jump */}
        <div
          className="mp-focus-caption pointer-events-none absolute right-6 left-6 z-10 text-center"
          style={{ top: "var(--focus-caption-top)" }}
          aria-hidden={!isFocused}
        >
          <h2 className="truncate text-[24px] font-bold leading-tight text-text">{title}</h2>
          <p className="mt-1 truncate text-[15px] text-text-muted">{artist}</p>
          {effectiveAlbum && (
            <p className="mt-0.5 truncate text-[12.5px] text-text-muted">{effectiveAlbum}</p>
          )}
        </div>
      </section>

      <WakeShield active={open && isFocused} onWake={exitFocus} />
    </>
  );
});
