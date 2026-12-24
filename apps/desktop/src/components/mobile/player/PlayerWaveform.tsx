import { memo, useMemo, useRef } from "react";
import type { PointerEvent } from "react";
import { cn } from "../../../lib/cn";
import { formatClock, formatRemainingClock } from "../../../lib/media";
import { resolveEffectiveDuration, usePlaybackClock } from "../../../lib/playbackClock";

const BAR_COUNT = 54;

function buildDeterministicPeaks(seedKey: string): number[] {
  let hash = 2166136261;
  for (let i = 0; i < seedKey.length; i += 1) {
    hash ^= seedKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const peaks: number[] = [];
  for (let i = 0; i < BAR_COUNT; i += 1) {
    hash ^= i + 0x9e3779b9;
    hash = Math.imul(hash, 0x85ebca6b);
    const norm = ((hash >>> 0) % 1000) / 1000;
    const envelope = 0.32 + 0.68 * Math.sin((i / (BAR_COUNT - 1)) * Math.PI);
    const height = Math.max(0.18, Math.min(1, (0.28 + norm * 0.72) * (0.55 + 0.45 * envelope)));
    peaks.push(height);
  }
  return peaks;
}

export interface PlayerWaveformProps {
  trackId?: string | null;
  title: string;
  peaks?: number[] | null;
  fallbackDurationSec?: number | null;
  disabled: boolean;
  onSeek: (sec: number) => void;
}

export const PlayerWaveform = memo(function PlayerWaveform({
  trackId,
  title,
  peaks,
  fallbackDurationSec,
  disabled,
  onSeek,
}: PlayerWaveformProps) {
  const clock = usePlaybackClock(fallbackDurationSec);
  const railRef = useRef<HTMLDivElement | null>(null);
  const draggingPointerIdRef = useRef<number | null>(null);

  const duration = resolveEffectiveDuration(clock.durationSec, fallbackDurationSec) ?? 0;
  const elapsed = clock.displayedElapsed;
  const progress = duration > 0 ? Math.min(1, Math.max(0, elapsed / duration)) : 0;

  const bars = useMemo(() => {
    if (peaks && peaks.length > 0) {
      const sampled: number[] = [];
      for (let i = 0; i < BAR_COUNT; i += 1) {
        const idx = Math.min(peaks.length - 1, Math.floor((i / BAR_COUNT) * peaks.length));
        const val = peaks[idx];
        sampled.push(Math.max(0.16, Math.min(1, Number.isFinite(val) ? val : 0.4)));
      }
      return sampled;
    }
    return buildDeterministicPeaks(trackId || title || "udeck-wave");
  }, [peaks, trackId, title]);

  const ratioFromClientX = (clientX: number): number => {
    const el = railRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || duration <= 0) return;
    draggingPointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    const sec = ratioFromClientX(e.clientX) * duration;
    clock.beginSeekDrag(sec);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (draggingPointerIdRef.current !== e.pointerId || duration <= 0) return;
    const sec = ratioFromClientX(e.clientX) * duration;
    clock.updateSeekDrag(sec);
  };

  const finishDrag = (e: PointerEvent<HTMLDivElement>, commit: boolean) => {
    if (draggingPointerIdRef.current !== e.pointerId) return;
    draggingPointerIdRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!commit || duration <= 0) return;
    const sec = ratioFromClientX(e.clientX) * duration;
    clock.commitSeekDrag(sec);
    onSeek(sec);
  };

  const playedCutoff = progress * BAR_COUNT;

  return (
    <div className="mp-waveform flex w-full shrink-0 flex-col gap-1">
      <div
        ref={railRef}
        role="slider"
        tabIndex={disabled || duration <= 0 ? -1 : 0}
        aria-label="Progresso da faixa"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(elapsed)}
        aria-disabled={disabled || duration <= 0}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishDrag(e, true)}
        onPointerCancel={(e) => finishDrag(e, false)}
        onKeyDown={(e) => {
          if (disabled || duration <= 0) return;
          if (e.key === "ArrowRight") {
            e.preventDefault();
            onSeek(Math.min(duration, elapsed + 5));
          } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            onSeek(Math.max(0, elapsed - 5));
          }
        }}
        className={cn(
          "flex h-[32px] w-full touch-none select-none items-center gap-[2.5px] py-[2px]",
          disabled || duration <= 0 ? "cursor-default opacity-50" : "cursor-pointer",
        )}
      >
        {bars.map((amp, idx) => {
          const isPlayed = idx < playedCutoff;
          return (
            <span
              key={idx}
              aria-hidden="true"
              className={cn(
                "flex-1 rounded-full transition-colors duration-75",
                isPlayed ? "bg-accent" : "bg-border-strong",
              )}
              style={{ height: `${Math.round(amp * 26)}px` }}
            />
          );
        })}
      </div>

      <div className="flex items-center justify-between font-mono text-[11px] text-text-muted tabular-nums">
        <span>{formatClock(elapsed)}</span>
        <span>{duration > 0 ? formatRemainingClock(elapsed, duration) : "--:--"}</span>
        <span>{duration > 0 ? formatClock(duration) : "--:--"}</span>
      </div>
    </div>
  );
});
