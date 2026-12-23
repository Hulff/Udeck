import { useEffect, useState } from "react";
import { isCoverDecoded, markCoverDecoded } from "../components/DeferredCover";

export function useProgressiveCover(
  thumbUrl?: string | null,
  fullUrl?: string | null,
  dwellMs = 200,
): string | null {
  const [hiResSrc, setHiResSrc] = useState<string | null>(() =>
    fullUrl && isCoverDecoded(fullUrl) ? fullUrl : null,
  );

  useEffect(() => {
    if (!fullUrl) {
      setHiResSrc(null);
      return;
    }
    if (isCoverDecoded(fullUrl)) {
      setHiResSrc(fullUrl);
      return;
    }

    setHiResSrc(null);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => {
        if (cancelled) return;
        markCoverDecoded(fullUrl);
        setHiResSrc(fullUrl);
      };
      img.src = fullUrl;
    }, dwellMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [fullUrl, dwellMs]);

  return hiResSrc ?? thumbUrl ?? null;
}
