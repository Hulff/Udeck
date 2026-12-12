import { useEffect } from "react";
import { getCachedCoverObjectUrl, loadCoverObjectUrl, needsAuthenticatedCoverFetch } from "../lib/coverLoader";
import { resolveSafeCoverUrl } from "../lib/media";

const DEFAULT_PRIMARY = "61, 214, 176";
const DEFAULT_SECONDARY = "24, 92, 74";
const cache = new Map<string, [string, string]>();

function paletteFromImage(image: HTMLImageElement): [string, string] {
  const canvas = document.createElement("canvas");
  canvas.width = 24;
  canvas.height = 24;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return [DEFAULT_PRIMARY, DEFAULT_SECONDARY];
  context.drawImage(image, 0, 0, 24, 24);
  const pixels = context.getImageData(0, 0, 24, 24).data;
  let r = 0; let g = 0; let b = 0; let count = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const brightness = (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
    if (brightness < 24 || brightness > 235) continue;
    r += pixels[i]; g += pixels[i + 1]; b += pixels[i + 2]; count++;
  }
  if (!count) return [DEFAULT_PRIMARY, DEFAULT_SECONDARY];
  const primary = `${Math.round(r / count)}, ${Math.round(g / count)}, ${Math.round(b / count)}`;
  return [primary, `${Math.round((r / count) * 0.52)}, ${Math.round((g / count) * 0.52)}, ${Math.round((b / count) * 0.52)}`];
}

export function useCoverPalette(coverRef?: string | null): void {
  useEffect(() => {
    let cancelled = false;
    const apply = ([primary, secondary]: [string, string]) => {
      if (cancelled) return;
      document.documentElement.style.setProperty("--ambient-1", primary);
      document.documentElement.style.setProperty("--ambient-2", secondary);
    };
    const safeUrl = resolveSafeCoverUrl(coverRef);
    if (!safeUrl) {
      apply([DEFAULT_PRIMARY, DEFAULT_SECONDARY]);
      return () => { cancelled = true; };
    }
    const cached = cache.get(safeUrl);
    if (cached) {
      apply(cached);
      return () => { cancelled = true; };
    }
    void (async () => {
      const source = needsAuthenticatedCoverFetch(safeUrl)
        ? getCachedCoverObjectUrl(safeUrl) ?? await loadCoverObjectUrl(safeUrl)
        : safeUrl;
      if (cancelled) return;
      if (!source) {
        apply([DEFAULT_PRIMARY, DEFAULT_SECONDARY]);
        return;
      }
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.onload = () => {
        if (cancelled) return;
        try {
          const palette = paletteFromImage(image);
          cache.set(safeUrl, palette);
          apply(palette);
        } catch {
          apply([DEFAULT_PRIMARY, DEFAULT_SECONDARY]);
        }
      };
      image.onerror = () => apply([DEFAULT_PRIMARY, DEFAULT_SECONDARY]);
      image.src = source;
    })();
    return () => { cancelled = true; };
  }, [coverRef]);
}
