import { memo, useEffect, useState, type ReactNode } from "react";
import { Disc3 } from "lucide-react";
import { cn } from "../lib/cn";
import { resolveSafeCoverUrl } from "../lib/media";

const MAX_CACHE = 300;
const decodedCoverCache = new Set<string>();

export function isCoverDecoded(url?: string | null): boolean {
  return Boolean(url && decodedCoverCache.has(url));
}

export function markCoverDecoded(url: string): void {
  if (!url) return;
  if (decodedCoverCache.has(url)) {
    decodedCoverCache.delete(url);
  } else if (decodedCoverCache.size >= MAX_CACHE) {
    const first = decodedCoverCache.values().next().value;
    if (first) decodedCoverCache.delete(first);
  }
  decodedCoverCache.add(url);
}

export function clearDecodedCoverCache(): void {
  decodedCoverCache.clear();
}

export interface DeferredCoverProps {
  src?: string | null;
  alt?: string;
  size?: number;
  isScrolling?: boolean;
  dwellMs?: number;
  className?: string;
  fallback?: ReactNode;
}

export const DeferredCover = memo(function DeferredCover({
  src,
  alt = "",
  size = 48,
  isScrolling = false,
  dwellMs = 140,
  className,
  fallback,
}: DeferredCoverProps) {
  const safeSrc = resolveSafeCoverUrl(src);
  const isWarm = isCoverDecoded(safeSrc);

  const [shouldLoad, setShouldLoad] = useState(isWarm);
  const [isLoaded, setIsLoaded] = useState(isWarm);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!safeSrc) {
      setShouldLoad(false);
      setIsLoaded(false);
      return;
    }
    if (isCoverDecoded(safeSrc)) {
      setShouldLoad(true);
      setIsLoaded(true);
      return;
    }

    setShouldLoad(false);
    setIsLoaded(false);

    if (isScrolling) return;

    const timer = window.setTimeout(() => {
      setShouldLoad(true);
    }, dwellMs);

    return () => window.clearTimeout(timer);
  }, [safeSrc, isScrolling, dwellMs]);

  const showImage = Boolean(shouldLoad && safeSrc && failedSrc !== safeSrc);

  return (
    <div
      className={cn(
        "relative flex shrink-0 items-center justify-center overflow-hidden border border-border bg-surface",
        className,
      )}
      style={{ width: size, height: size }}
    >
      {!isLoaded &&
        (fallback ?? (
          <Disc3
            size={Math.round(size * 0.4)}
            className="text-text-muted/60"
            aria-hidden="true"
          />
        ))}

      {showImage && safeSrc && (
        <img
          src={safeSrc}
          alt={alt}
          width={size}
          height={size}
          decoding="async"
          loading="lazy"
          draggable={false}
          onLoad={() => {
            markCoverDecoded(safeSrc);
            setIsLoaded(true);
          }}
          onError={() => {
            setFailedSrc(safeSrc);
            setIsLoaded(false);
          }}
          className={cn(
            "absolute inset-0 h-full w-full object-cover object-center",
            isWarm
              ? "opacity-100"
              : cn("transition-opacity duration-150", isLoaded ? "opacity-100" : "opacity-0"),
          )}
        />
      )}
    </div>
  );
});
