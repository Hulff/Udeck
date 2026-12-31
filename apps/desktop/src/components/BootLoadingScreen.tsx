import { UdeckLogo } from "./UdeckLogo";

export interface BootLoadingScreenProps {
  label?: string;
  fullscreen?: boolean;
  className?: string;
}

/**
 * Animated loading screen featuring the moving Udeck wave logo, wordmark,
 * mint shimmer progress track, and a status label.
 */
export function BootLoadingScreen({
  label = "Carregando…",
  fullscreen = true,
  className = "",
}: BootLoadingScreenProps) {
  return (
    <div
      className={`udeck-boot-screen${fullscreen ? " udeck-boot-screen--fullscreen" : ""} ${className}`.trim()}
      role="status"
      aria-live="polite"
      data-testid="boot-loading-screen"
    >
      <UdeckLogo size={56} showWordmark={false} playing reactive={false} />
      <span className="udeck-boot-wordmark">Udeck</span>
      <span className="udeck-boot-bar" aria-hidden="true" />
      {label ? <span className="udeck-boot-label">{label}</span> : null}
    </div>
  );
}
