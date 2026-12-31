import { useEffect } from "react";
import type { EntrancePhase } from "../hooks/useAppEntrance";
import { dismissBootSplash } from "../lib/bootSplash";

export interface AppEntranceSplashProps {
  phase: EntrancePhase;
  statusLabel?: string;
}

const UWAVE_BARS = [
  { x: 5, y: 9, height: 36, opacity: 1 },
  { x: 16.5, y: 22, height: 30, opacity: 0.92 },
  { x: 28, y: 30, height: 25, opacity: 0.84 },
  { x: 39.5, y: 18, height: 34, opacity: 0.92 },
  { x: 51, y: 9, height: 36, opacity: 1 },
] as const;

/**
 * Full-screen U-Wave entrance overlay (`booting` -> `waiting` -> `handoff` -> `done`).
 * Completely unmounts (`return null`) when `phase === "done"`.
 */
export function AppEntranceSplash({
  phase,
  statusLabel = "Inicializando biblioteca…",
}: AppEntranceSplashProps) {
  useEffect(() => {
    dismissBootSplash();
  }, []);

  if (phase === "done") {
    return null;
  }

  const isWaiting = phase === "waiting";
  const isHandoff = phase === "handoff";

  return (
    <div
      data-testid="app-entrance-splash"
      data-phase={phase}
      role="status"
      aria-live="polite"
      className={`app-entrance-splash fixed inset-0 z-[9990] flex flex-col items-center justify-center gap-4 bg-bg text-text ${
        isWaiting ? "splash-waiting " : ""
      }${isHandoff ? "app-entrance-splash--handoff pointer-events-none" : "pointer-events-auto"}`}
    >
      <svg
        width={60}
        height={60}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="overflow-visible"
      >
        {UWAVE_BARS.map((bar, idx) => (
          <rect
            key={idx}
            className="splash-uwave-bar"
            x={bar.x}
            y={bar.y}
            width="8"
            height={bar.height}
            rx="4"
            fill="var(--color-accent)"
            opacity={bar.opacity}
          />
        ))}
      </svg>

      <span className="splash-wordmark text-[22px] font-bold leading-none tracking-[-0.03em] text-text">
        Udeck
      </span>

      <span className="splash-status font-mono text-[11.5px] tracking-[0.02em] text-text-muted">
        {statusLabel}
      </span>
    </div>
  );
}
