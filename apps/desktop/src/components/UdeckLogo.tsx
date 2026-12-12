import { useId } from "react";

interface UdeckLogoProps {
  size?: number;
  showWordmark?: boolean;
  playing?: boolean;
  className?: string;
}

export function UdeckLogo({ size = 24, showWordmark = true, playing = false, className = "" }: UdeckLogoProps) {
  const gradientId = useId();
  return (
    <span className={`udeck-logo inline-flex select-none items-center gap-2.5 ${playing ? "udeck-wave-playing" : ""} ${className}`}>
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden={showWordmark} role={showWordmark ? undefined : "img"} aria-label={showWordmark ? undefined : "Udeck"} className="shrink-0 overflow-visible">
        <defs>
          <linearGradient id={gradientId} x1="8%" y1="0%" x2="92%" y2="100%">
            <stop offset="0%" stopColor="var(--color-accent)" />
            <stop offset="100%" stopColor="var(--color-accent)" />
          </linearGradient>
        </defs>
        <rect className="uwave-bar uwave-b1" x="5" y="9" width="8" height="36" rx="4" fill={`url(#${gradientId})`} />
        <rect className="uwave-bar uwave-b2" x="16.5" y="22" width="8" height="30" rx="4" fill={`url(#${gradientId})`} opacity="0.92" />
        <rect className="uwave-bar uwave-b3" x="28" y="30" width="8" height="25" rx="4" fill={`url(#${gradientId})`} opacity="0.84" />
        <rect className="uwave-bar uwave-b4" x="39.5" y="18" width="8" height="34" rx="4" fill={`url(#${gradientId})`} opacity="0.92" />
        <rect className="uwave-bar uwave-b5" x="51" y="9" width="8" height="36" rx="4" fill={`url(#${gradientId})`} />
      </svg>
      {showWordmark && <span className="text-[18px] font-bold leading-none tracking-[-0.03em] text-text">Udeck</span>}
    </span>
  );
}
