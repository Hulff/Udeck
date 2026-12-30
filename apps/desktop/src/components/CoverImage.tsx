import { useEffect, useState, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { logCoverDiag } from "../lib/debugDiag";
import {
  getCachedCoverObjectUrl,
  loadCoverObjectUrl,
  needsAuthenticatedCoverFetch,
} from "../lib/coverLoader";
import { resolveSafeCoverUrl } from "../lib/media";

export interface CoverImageProps {
  src?: string | null;
  alt?: string;
  className?: string;
  fallback: ReactNode;
  highQuality?: boolean;
}

interface AuthLoadState {
  sourceUrl: string;
  objectUrl: string | null;
  status: "loading" | "ready" | "error";
}

const letterboxScaleCache = new Map<string, number>();

function detectLetterboxScale(img: HTMLImageElement, cacheKey: string, highQuality = false): number {
  const fullKey = `${cacheKey}::${highQuality ? "hq" : "std"}`;
  const cached = letterboxScaleCache.get(fullKey);
  if (cached !== undefined) return cached;
  if (typeof document === "undefined") return 1;
  try {
    const size = highQuality ? 64 : 32;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return 1;
    ctx.drawImage(img, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;

    const isBarRow = (y: number, white: boolean) => {
      for (let x = 2; x < size - 2; x += 2) {
        const idx = (y * size + x) * 4;
        if (white) {
          if (data[idx] < 235 || data[idx + 1] < 235 || data[idx + 2] < 235) {
            return false;
          }
        } else if (data[idx] > 22 || data[idx + 1] > 22 || data[idx + 2] > 22) {
          return false;
        }
      }
      return true;
    };
    const isLetterboxRow = (y: number) => isBarRow(y, false) || isBarRow(y, true);

    const maxScan = Math.floor(size * 0.32);
    let topBars = 0;
    while (topBars < maxScan && isLetterboxRow(topBars)) topBars += 1;
    let bottomBars = 0;
    while (bottomBars < maxScan && isLetterboxRow(size - 1 - bottomBars)) bottomBars += 1;

    const minBar = Math.min(topBars, bottomBars);
    const minBarThreshold = highQuality ? 4 : 2;
    const maxZoom = highQuality ? 1.38 : 1.65;
    const scale =
      topBars >= minBarThreshold &&
      bottomBars >= minBarThreshold &&
      topBars + bottomBars <= Math.floor(size * 0.5)
        ? Math.min(maxZoom, Number((size / (size - 2 * minBar) + 0.03).toFixed(3)))
        : 1;
    letterboxScaleCache.set(fullKey, scale);
    return scale;
  } catch {
    letterboxScaleCache.set(fullKey, 1);
    return 1;
  }
}

/** Render cover artwork safely, fetching authenticated loopback covers as cached `blob:` URLs and falling back cleanly on error. */
export function CoverImage({ src, alt = "", className, fallback, highQuality = false }: CoverImageProps) {
  const safeSrc = resolveSafeCoverUrl(src);
  const requiresAuth = safeSrc ? needsAuthenticatedCoverFetch(safeSrc) : false;

  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [zoomScale, setZoomScale] = useState<number>(() =>
    highQuality && safeSrc
      ? (letterboxScaleCache.get(`${safeSrc}::hq`) ?? 1)
      : 1,
  );
  const [authState, setAuthState] = useState<AuthLoadState | null>(() => {
    if (!safeSrc || !requiresAuth) return null;
    const cached = getCachedCoverObjectUrl(safeSrc);
    return cached
      ? { sourceUrl: safeSrc, objectUrl: cached, status: "ready" }
      : { sourceUrl: safeSrc, objectUrl: null, status: "loading" };
  });

  useEffect(() => {
    if (!safeSrc || !requiresAuth) return;
    const cached = getCachedCoverObjectUrl(safeSrc);
    if (cached) {
      setAuthState({ sourceUrl: safeSrc, objectUrl: cached, status: "ready" });
      return;
    }

    let cancelled = false;
    setAuthState({ sourceUrl: safeSrc, objectUrl: null, status: "loading" });

    void loadCoverObjectUrl(safeSrc).then((objectUrl) => {
      if (cancelled) return;
      if (objectUrl) {
        setAuthState({ sourceUrl: safeSrc, objectUrl, status: "ready" });
      } else {
        setAuthState({ sourceUrl: safeSrc, objectUrl: null, status: "error" });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [safeSrc, requiresAuth]);

  if (!safeSrc) {
    return <>{fallback}</>;
  }

  const cachedObjectUrl = requiresAuth ? getCachedCoverObjectUrl(safeSrc) : null;
  const effectiveObjectUrl =
    cachedObjectUrl ??
    (authState && authState.sourceUrl === safeSrc && authState.status === "ready"
      ? authState.objectUrl
      : null);
  const displaySrc = requiresAuth ? effectiveObjectUrl : safeSrc;

  if (!displaySrc || failedSrc === safeSrc) {
    return <>{fallback}</>;
  }

  return (
    <img
      src={displaySrc}
      alt={alt}
      crossOrigin="anonymous"
      loading={highQuality ? "eager" : undefined}
      decoding={highQuality ? "sync" : undefined}
      fetchPriority={highQuality ? "high" : undefined}
      className={cn("block h-full w-full min-h-full min-w-full object-cover object-center", className)}
      style={{
        objectFit: "cover",
        objectPosition: "center",
        transform: zoomScale > 1 ? `scale(${zoomScale})` : undefined,
      }}
      onLoad={(e) => {
        logCoverDiag("load", displaySrc);
        if (highQuality && safeSrc) {
          const detected = detectLetterboxScale(e.currentTarget, safeSrc, true);
          if (detected !== zoomScale) setZoomScale(detected);
        }
      }}
      onError={() => {
        logCoverDiag("error", displaySrc);
        setFailedSrc(safeSrc);
      }}
    />
  );
}
