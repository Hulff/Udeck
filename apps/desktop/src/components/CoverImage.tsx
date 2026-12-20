import { useEffect, useState, type ReactNode } from "react";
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
}

interface AuthLoadState {
  sourceUrl: string;
  objectUrl: string | null;
  status: "loading" | "ready" | "error";
}

let coverDiagCount = 0;
function logCoverDiag(event: "load" | "error", src: string) {
  if (coverDiagCount >= 3) return;
  coverDiagCount += 1;
  console.debug(`[CoverImage:${event}]`, { src });
}

/** Render cover artwork safely, fetching authenticated loopback covers as cached `blob:` URLs and falling back cleanly on error. */
export function CoverImage({ src, alt = "", className, fallback }: CoverImageProps) {
  const safeSrc = resolveSafeCoverUrl(src);
  const requiresAuth = safeSrc ? needsAuthenticatedCoverFetch(safeSrc) : false;

  const [failedSrc, setFailedSrc] = useState<string | null>(null);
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
      className={className}
      onLoad={() => logCoverDiag("load", safeSrc)}
      onError={() => {
        logCoverDiag("error", safeSrc);
        setFailedSrc(safeSrc);
      }}
    />
  );
}
