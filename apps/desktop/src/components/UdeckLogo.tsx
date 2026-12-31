import { useEffect, useId, useState } from "react";
import { useTrackAudioProfile } from "../hooks/useTrackAudioProfile";
import { computeDisplayedElapsed, usePlaybackClock } from "../lib/playbackClock";

interface UdeckLogoProps {
  size?: number;
  showWordmark?: boolean;
  playing?: boolean;
  reactive?: boolean;
  className?: string;
}

const DEFAULT_BARS = [
  { cls: "uwave-b1", x: 5, y: 9, height: 36, opacity: 1 },
  { cls: "uwave-b2", x: 16.5, y: 22, height: 30, opacity: 0.92 },
  { cls: "uwave-b3", x: 28, y: 30, height: 25, opacity: 0.84 },
  { cls: "uwave-b4", x: 39.5, y: 18, height: 34, opacity: 0.92 },
  { cls: "uwave-b5", x: 51, y: 9, height: 36, opacity: 1 },
] as const;

export function UdeckLogo({
  size = 24,
  showWordmark = true,
  playing = false,
  reactive = true,
  className = "",
}: UdeckLogoProps) {
  const gradientId = useId();
  const clock = usePlaybackClock();
  const activeTrackId = playing && reactive ? clock.trackId : null;
  const profile = useTrackAudioProfile(activeTrackId);
  const [liveBands, setLiveBands] = useState<number[] | null>(null);

  const reducedMotion =
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);

  useEffect(() => {
    if (!playing || !reactive || reducedMotion || !profile.frames || profile.frames.length === 0) {
      setLiveBands(null);
      return;
    }

    const frames = profile.frames;
    const fps = profile.fps > 0 ? profile.fps : 30;
    const updateForNow = () => {
      const elapsed = computeDisplayedElapsed(clock.storeState, Date.now());
      const idx = Math.min(frames.length - 1, Math.max(0, Math.floor(Math.max(0, elapsed) * fps)));
      const frame = frames[idx];
      if (frame && frame.length >= 5) {
        setLiveBands(frame.slice(0, 5));
      }
    };

    updateForNow();
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      return;
    }
    let rafId = 0;
    let lastMs = 0;
    const tick = (now: number) => {
      if (now - lastMs >= 33) {
        lastMs = now;
        updateForNow();
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [playing, reactive, reducedMotion, profile.frames, profile.fps, clock.storeState]);

  const useCssWave = playing && !liveBands;

  return (
    <span
      data-testid="udeck-logo"
      data-cava-active={liveBands ? "true" : "false"}
      className={`udeck-logo inline-flex select-none items-center gap-2.5 ${useCssWave ? "udeck-wave-playing" : ""} ${className}`}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden={showWordmark}
        role={showWordmark ? undefined : "img"}
        aria-label={showWordmark ? undefined : "Udeck"}
        className="shrink-0 overflow-visible"
      >
        <defs>
          <linearGradient id={gradientId} x1="8%" y1="0%" x2="92%" y2="100%">
            <stop offset="0%" stopColor="var(--color-accent)" />
            <stop offset="100%" stopColor="var(--color-accent)" />
          </linearGradient>
        </defs>
        {DEFAULT_BARS.map((bar, idx) => {
          const val = liveBands ? liveBands[idx] : null;
          const height =
            val !== null && Number.isFinite(val)
              ? Math.max(10, Math.round(10 + (Math.max(0, Math.min(255, val)) / 255) * 44))
              : bar.height;
          const y = val !== null ? Math.round((64 - height) / 2) : bar.y;
          return (
            <rect
              key={bar.cls}
              data-testid="udeck-logo-bar"
              className={`uwave-bar ${bar.cls}`}
              x={bar.x}
              y={y}
              width="8"
              height={height}
              rx="4"
              fill={`url(#${gradientId})`}
              opacity={bar.opacity}
              style={liveBands ? { transition: "height 60ms linear, y 60ms linear" } : undefined}
            />
          );
        })}
      </svg>
      {showWordmark && (
        <span className="text-[18px] font-bold leading-none tracking-[-0.03em] text-text">
          Udeck
        </span>
      )}
    </span>
  );
}
