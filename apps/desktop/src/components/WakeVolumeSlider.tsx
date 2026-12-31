import { useEffect, useRef, useState, type ChangeEvent, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type TouchEvent } from "react";

interface WakeSliderProps {
  value: number;
  onChange?: (value: number) => void;
  ariaLabel: string;
  dataDockControl?: string;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  onRangeChange?: (event: ChangeEvent<HTMLInputElement>) => void;
  kind?: "volume" | "seek";
  density?: "compact" | "wide";
  peaks?: number[] | null;
  className?: string;
  onPointerDown?: (event: PointerEvent<HTMLInputElement>) => void;
  onPointerUp?: (event: PointerEvent<HTMLInputElement>) => void;
  onMouseDown?: (event: MouseEvent<HTMLInputElement>) => void;
  onMouseUp?: (event: MouseEvent<HTMLInputElement>) => void;
  onTouchStart?: (event: TouchEvent<HTMLInputElement>) => void;
  onTouchEnd?: (event: TouchEvent<HTMLInputElement>) => void;
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void;
  onKeyUp?: (event: KeyboardEvent<HTMLInputElement>) => void;
}

/**
 * A native range input with a light bar-wake visualization inspired by the
 * React Bits Wake Slider (https://reactbits.dev/c/micro/wake-slider).
 * Keeping the native input avoids a motion dependency and preserves keyboard
 * and assistive-technology behavior.
 */
export function WakeSlider({ value, onChange, onRangeChange, ariaLabel, dataDockControl, min = 0, max = 100, step = 1, disabled = false, kind = "volume", density = "wide", peaks = null, className = "", onPointerDown, onPointerUp, onMouseDown, onMouseUp, onTouchStart, onTouchEnd, onBlur, onKeyUp }: WakeSliderProps) {
  const [wake, setWake] = useState({ strength: 0, direction: 1 });
  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
  const pointerRef = useRef<{ x: number; time: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const fallbackBarCount = kind === "seek" ? 36 : density === "compact" ? 16 : 32;
  const [barCount, setBarCount] = useState(fallbackBarCount);
  const [barStep, setBarStep] = useState(4);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let redrawTimer: number | undefined;
    const updateBarCount = () => {
      const width = root.getBoundingClientRect().width;
      if (kind === "seek" && width > 0) {
        const resolved = Math.max(8, Math.floor(width / 4));
        setBarCount((current) => current === resolved ? current : resolved);
        setBarStep((current) => Math.abs(current - width / resolved) < 0.01 ? current : width / resolved);
      } else {
        const view = root.ownerDocument.defaultView;
        const styles = view?.getComputedStyle(root);
        const cssCount = Number.parseInt(styles?.getPropertyValue("--wake-bar-count") ?? "", 10);
        const resolved = Number.isFinite(cssCount) && cssCount >= 8 ? cssCount : fallbackBarCount;
        setBarCount((current) => current === resolved ? current : resolved);
      }
    };
    updateBarCount();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      updateBarCount();
      if (redrawTimer !== undefined) window.clearTimeout(redrawTimer);
      redrawTimer = window.setTimeout(updateBarCount, 300);
    });
    observer?.observe(root);
    return () => {
      observer?.disconnect();
      if (redrawTimer !== undefined) window.clearTimeout(redrawTimer);
    };
  }, [fallbackBarCount, kind]);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media) return;
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  function handlePointerMove(event: PointerEvent<HTMLInputElement>) {
    const previous = pointerRef.current;
    const now = performance.now();
    pointerRef.current = { x: event.clientX, time: now };
    if (reducedMotion || !previous) return;

    const deltaX = event.clientX - previous.x;
    const elapsed = Math.max(1, now - previous.time);
    const strength = Math.min(1, (Math.abs(deltaX) / elapsed) * 0.9);
    if (strength > 0.08) setWake({ strength, direction: deltaX < 0 ? -1 : 1 });
  }

  function handlePointerEnd() {
    pointerRef.current = null;
    setWake((current) => ({ ...current, strength: 0 }));
  }

  const range = Math.max(1, max - min);
  const normalizedValue = Math.max(min, Math.min(max, value));
  const normalizedPercent = ((normalizedValue - min) / range) * 100;
  return (
    <div ref={rootRef} data-kind={kind} data-density={density} className={`wake-volume ${className}`}>
      <div className="wake-volume__bars" aria-hidden="true">
        {Array.from({ length: barCount }, (_, index) => {
          const totalPeaks = 256;
          const peakIndex = kind === "seek" ? Math.floor(index * totalPeaks / barCount) : index;
          const sampledRealPeak =
            kind === "seek" && peaks && peaks.length > 0
              ? peaks[Math.min(peaks.length - 1, Math.floor((index / barCount) * peaks.length))]
              : null;
          const peak =
            sampledRealPeak !== null && Number.isFinite(sampledRealPeak)
              ? Math.max(0.12, Math.min(1, sampledRealPeak))
              : Math.min(1, Math.abs(Math.sin((peakIndex + 3) * 0.127) * Math.cos((peakIndex + 13) * 0.037)) * 1.35);
          const position = ((index + 0.5) / barCount) * 100;
          const distance = (normalizedPercent - position) * wake.direction;
          const wakeFactor = !reducedMotion && distance > 0
            ? Math.max(0, 1 - distance / 36) * wake.strength
            : 0;
          const atHandle = Math.abs(normalizedPercent - position) < 3.5;
          const height = 5 + peak * 10 + (atHandle ? 6 : 0) + wakeFactor * 10;
          const filled = position <= normalizedPercent;

          return (
            <span
              key={index}
              className={`wake-volume__bar${filled ? " is-filled" : ""}`}
              style={{ height: `${height}px`, ...(kind === "seek" ? { width: `${Math.max(1.5, barStep - 1.5)}px` } : {}) }}
            />
          );
        })}
      </div>
      <input
        className="wake-volume__input"
        data-dock-control={dataDockControl}
        type="range"
        min={min}
        max={max}
        step={step}
        value={normalizedValue}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(event) => {
          onChange?.(Number(event.currentTarget.value));
          onRangeChange?.(event);
        }}
        onPointerDown={(event) => {
          pointerRef.current = { x: event.clientX, time: performance.now() };
          onPointerDown?.(event);
        }}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => { handlePointerEnd(); onPointerUp?.(event); }}
        onPointerCancel={handlePointerEnd}
        onPointerLeave={handlePointerEnd}
        onKeyDown={handlePointerEnd}
        onMouseDown={onMouseDown}
        onMouseUp={onMouseUp}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onBlur={onBlur}
        onKeyUp={onKeyUp}
      />
    </div>
  );
}

// Keep the original name for the existing volume controls while sharing the
// same accessible native range with track seeking.
export const WakeVolumeSlider = WakeSlider;
