import { memo, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/cn";
import { computeDisplayedElapsed, usePlaybackClock } from "../lib/playbackClock";
import { isTauriRuntime, tauriInvoke } from "../lib/tauriBridge";

export const SPECTRUM_BAR_COUNT = 24;
const DEFAULT_FPS = 30;
const IDLE_FRAME = new Array<number>(SPECTRUM_BAR_COUNT).fill(0);

export interface TrackSpectrumData {
  trackId: string;
  fps: number;
  bands: number;
  frames: number[][];
}

export interface SpectrumVisualizerProps {
  trackId?: string | null;
  isPlaying?: boolean;
  /** Optional pre-loaded spectrum data (useful in tests or when already fetched). */
  spectrum?: TrackSpectrumData | null;
  /** Optional override for elapsedSec (defaults to playbackClock's displayedElapsed). */
  elapsedSec?: number;
  className?: string;
  variant?: "desktop" | "mobile";
}

/**
 * Cross-platform 24-band audio spectrum visualizer synchronized to playback elapsed time.
 */
export const SpectrumVisualizer = memo(function SpectrumVisualizer({
  trackId,
  isPlaying,
  spectrum: spectrumProp,
  elapsedSec: elapsedSecProp,
  className,
  variant = "desktop",
}: SpectrumVisualizerProps) {
  const clock = usePlaybackClock();
  const [loadedSpectrum, setLoadedSpectrum] = useState<TrackSpectrumData | null>(null);
  const cacheRef = useRef<Map<string, TrackSpectrumData>>(new Map());

  useEffect(() => {
    if (spectrumProp !== undefined) return;
    if (!trackId) {
      setLoadedSpectrum(null);
      return;
    }

    const cached = cacheRef.current.get(trackId);
    if (cached) {
      setLoadedSpectrum(cached);
      return;
    }

    if (!isTauriRuntime()) {
      setLoadedSpectrum(null);
      return;
    }

    let cancelled = false;
    void tauriInvoke<TrackSpectrumData>("get_track_spectrum", { trackId })
      .then((data) => {
        if (cancelled) return;
        if (data && Array.isArray(data.frames) && data.frames.length > 0) {
          cacheRef.current.set(trackId, data);
          setLoadedSpectrum(data);
        } else {
          setLoadedSpectrum(null);
        }
      })
      .catch((err) => {
        console.warn("[SpectrumVisualizer] get_track_spectrum failed:", err);
        if (!cancelled) {
          setLoadedSpectrum(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [trackId, spectrumProp]);

  const activeSpectrum = spectrumProp !== undefined ? spectrumProp : loadedSpectrum;
  const activePlaying = isPlaying !== undefined ? isPlaying : clock.isPlaying;
  const [rafElapsed, setRafElapsed] = useState<number | null>(null);

  useEffect(() => {
    if (!activePlaying || !activeSpectrum || elapsedSecProp !== undefined) {
      setRafElapsed(null);
      return;
    }
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      return;
    }
    let rafId = 0;
    let lastRenderMs = 0;
    const tick = (now: number) => {
      if (now - lastRenderMs >= 33) {
        lastRenderMs = now;
        setRafElapsed(computeDisplayedElapsed(clock.storeState, Date.now()));
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [activePlaying, activeSpectrum, elapsedSecProp, clock.storeState]);

  const effectiveElapsed =
    elapsedSecProp !== undefined
      ? elapsedSecProp
      : rafElapsed !== null && activePlaying
        ? rafElapsed
        : clock.displayedElapsed;

  const activeFrame = useMemo(() => {
    if (!activeSpectrum || activeSpectrum.frames.length === 0) {
      return IDLE_FRAME;
    }
    const fps = activeSpectrum.fps > 0 ? activeSpectrum.fps : DEFAULT_FPS;
    const rawIdx = Math.floor(Math.max(0, effectiveElapsed) * fps);
    const frameIdx = Math.min(activeSpectrum.frames.length - 1, Math.max(0, rawIdx));
    const frame = activeSpectrum.frames[frameIdx];
    if (!frame || frame.length === 0) {
      return IDLE_FRAME;
    }
    if (frame.length === SPECTRUM_BAR_COUNT) {
      return frame;
    }
    return Array.from({ length: SPECTRUM_BAR_COUNT }, (_, idx) => {
      const mapped = Math.min(frame.length - 1, Math.floor((idx / SPECTRUM_BAR_COUNT) * frame.length));
      return frame[mapped] ?? 0;
    });
  }, [activeSpectrum, effectiveElapsed]);

  return (
    <div
      data-testid="spectrum-visualizer"
      data-playing={activePlaying ? "true" : "false"}
      aria-hidden="true"
      className={cn(
        "flex w-full items-end justify-between gap-[3px]",
        variant === "mobile" ? "h-7 px-1" : "h-9 px-0.5",
        className,
      )}
    >
      {activeFrame.map((rawVal, idx) => {
        const clamped = Math.max(0, Math.min(255, Math.round(Number.isFinite(rawVal) ? rawVal : 0)));
        const heightPct = Math.max(8, Math.round((clamped / 255) * 100));
        return (
          <span
            key={idx}
            data-testid="spectrum-bar"
            data-band={idx}
            data-value={clamped}
            style={{ height: `${heightPct}%` }}
            className={cn(
              "min-w-0 flex-1 rounded-full transition-[height] duration-75 ease-out",
              activePlaying ? "bg-accent/85" : "bg-text-muted/35",
            )}
          />
        );
      })}
    </div>
  );
});
