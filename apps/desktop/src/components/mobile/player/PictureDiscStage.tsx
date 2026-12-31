import { memo, useEffect, useState } from "react";
import { Disc3 } from "lucide-react";
import { CoverImage } from "../../CoverImage";
import {
  DEFAULT_DISC_COVER_ADJUSTMENT,
  DISC_COVER_ADJUSTED_EVENT,
  getDiscCoverAdjustment,
  getDiscCoverTransform,
  resetDiscCoverAdjustment,
  type DiscCoverAdjustment,
} from "./discCoverAdjustment";

export interface PictureDiscStageProps {
  trackId?: string | null;
  coverRef?: string | null;
  isPlaying: boolean;
  adjustment?: DiscCoverAdjustment;
  className?: string;
}

export const PictureDiscStage = memo(function PictureDiscStage({
  trackId,
  coverRef,
  isPlaying,
  adjustment,
  className,
}: PictureDiscStageProps) {
  const [storedAdjustment, setStoredAdjustment] = useState<DiscCoverAdjustment>(() =>
    getDiscCoverAdjustment(trackId),
  );

  useEffect(() => {
    setStoredAdjustment(getDiscCoverAdjustment(trackId));
    if (!trackId || typeof window === "undefined") return;

    const onAdjusted = (event: Event) => {
      const detail = (event as CustomEvent<{ trackId?: string }>).detail;
      if (!detail?.trackId || detail.trackId === trackId) {
        setStoredAdjustment(getDiscCoverAdjustment(trackId));
      }
    };

    const onCoversUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ trackIds?: string[] }>).detail;
      const trackIds = detail?.trackIds;
      if (!trackIds || trackIds.length === 0 || trackIds.includes(trackId)) {
        resetDiscCoverAdjustment(trackId);
        setStoredAdjustment(DEFAULT_DISC_COVER_ADJUSTMENT);
      }
    };

    window.addEventListener(DISC_COVER_ADJUSTED_EVENT, onAdjusted);
    window.addEventListener("udeck:covers-updated", onCoversUpdated);
    return () => {
      window.removeEventListener(DISC_COVER_ADJUSTED_EVENT, onAdjusted);
      window.removeEventListener("udeck:covers-updated", onCoversUpdated);
    };
  }, [trackId]);

  const coverTransform = getDiscCoverTransform(adjustment ?? storedAdjustment);

  return (
    <div
      className={`mp-disc-stage relative flex min-h-[120px] w-full flex-1 items-center justify-center py-0.5${className ? ` ${className}` : ""}`}
    >
      <div
        data-testid="mp-disc-frame"
        className="mp-disc-frame relative aspect-square shrink-0"
      >
        {/* Non-rotating circular clip so Android WebView GPU compositing never breaks the circle */}
        <div
          className="absolute inset-0 overflow-hidden rounded-full border border-border-strong bg-surface"
          style={{ clipPath: "circle(50% at 50% 50%)" }}
        >
          {/* Spinning disc: full-bleed cover + vinyl grooves rotate together */}
          <div
            className="mp-disc-spin absolute inset-0"
            style={{ animationPlayState: isPlaying ? "running" : "paused" }}
          >
            <div
              data-testid="mp-disc-cover-transform"
              className="absolute inset-0 h-full w-full"
              style={
                coverTransform
                  ? { transform: coverTransform, transformOrigin: "center center" }
                  : undefined
              }
            >
              <CoverImage
                src={coverRef}
                alt=""
                highQuality
                className="absolute inset-0 h-full w-full object-cover"
                fallback={
                  <div className="grid h-full w-full place-items-center">
                    <Disc3 size={52} className="text-text-muted" aria-hidden="true" />
                  </div>
                }
              />
            </div>
            <span
              aria-hidden="true"
              data-testid="mp-disc-grooves"
              className="pointer-events-none absolute inset-0 rounded-full"
              style={{
                background:
                  "repeating-radial-gradient(circle at center, rgba(0,0,0,0.16) 0px, rgba(0,0,0,0.16) 1.5px, transparent 2.5px, transparent 5.5px)",
              }}
            />
          </div>
        </div>

        {/* Black center spindle dot */}
        <span
          aria-hidden="true"
          data-testid="mp-disc-spindle"
          className="pointer-events-none absolute top-1/2 left-1/2 z-10 h-[24px] w-[24px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-border-strong bg-black"
        />

        {/* Monochrome Tonearm SVG pivoted at top-right of the disc */}
        <svg
          aria-hidden="true"
          viewBox="0 0 60 120"
          className="mp-tonearm pointer-events-none absolute -top-2 -right-5 z-20 h-[44%] w-[22%]"
          style={{
            transformOrigin: "44px 18px",
            transform: isPlaying ? "rotate(9deg)" : "rotate(-17deg)",
          }}
        >
          <circle
            cx="44"
            cy="18"
            r="7.5"
            fill="var(--color-surface-raised)"
            stroke="var(--color-text-muted)"
            strokeWidth="2"
          />
          <path
            d="M44 18 L42 64 L22 104"
            fill="none"
            stroke="var(--color-text)"
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <rect
            x="16"
            y="99"
            width="10"
            height="13"
            rx="2"
            transform="rotate(24 21 105)"
            fill="var(--color-text-muted)"
          />
        </svg>
      </div>
    </div>
  );
});
