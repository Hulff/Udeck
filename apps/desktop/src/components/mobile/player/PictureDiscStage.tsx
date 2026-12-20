import { memo } from "react";
import { Disc3 } from "lucide-react";
import { CoverImage } from "../../CoverImage";

export interface PictureDiscStageProps {
  coverRef?: string | null;
  isPlaying: boolean;
}

export const PictureDiscStage = memo(function PictureDiscStage({
  coverRef,
  isPlaying,
}: PictureDiscStageProps) {
  return (
    <div className="mp-disc-stage relative flex shrink-0 items-center justify-center py-1">
      <div
        className="relative aspect-square shrink-0"
        style={{
          width: "min(252px, 30dvh)",
          height: "min(252px, 30dvh)",
        }}
      >
        {/* Non-rotating circular clip so Android WebView GPU compositing never breaks the circle */}
        <div
          className="absolute inset-0 overflow-hidden rounded-full border border-border-strong bg-surface"
          style={{ clipPath: "circle(50% at 50% 50%)" }}
        >
          {/* Spinning disc: full-bleed cover + subtle grooves rotate together */}
          <div
            className="mp-disc-spin absolute inset-0"
            style={{ animationPlayState: isPlaying ? "running" : "paused" }}
          >
            <CoverImage
              src={coverRef}
              alt=""
              className="absolute inset-0 h-full w-full scale-[1.03] object-cover"
              fallback={
                <div className="grid h-full w-full place-items-center">
                  <Disc3 size={44} className="text-text-muted" aria-hidden="true" />
                </div>
              }
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-full"
              style={{
                background:
                  "repeating-radial-gradient(circle at center, rgba(0,0,0,0.14) 0px, rgba(0,0,0,0.14) 1.5px, transparent 2.5px, transparent 5.5px)",
              }}
            />
          </div>

          {/* Stationary specular sheen (does NOT rotate) */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full"
            style={{
              background:
                "conic-gradient(from 25deg at 50% 50%, rgba(255,255,255,0.13) 0deg, transparent 52deg, transparent 175deg, rgba(255,255,255,0.09) 215deg, transparent 265deg, transparent 360deg)",
            }}
          />
        </div>

        {/* Center spindle hole (24px) */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-1/2 z-10 h-[24px] w-[24px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-border-strong bg-bg"
        />

        {/* Monochrome Tonearm SVG pivoted at top-right of the disc */}
        <svg
          aria-hidden="true"
          viewBox="0 0 60 120"
          className="mp-tonearm pointer-events-none absolute -top-2 -right-6 z-20 h-[124px] w-[62px]"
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
