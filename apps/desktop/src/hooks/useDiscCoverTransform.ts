import { useEffect, useState } from "react";
import {
  DEFAULT_DISC_COVER_ADJUSTMENT,
  DISC_COVER_ADJUSTED_EVENT,
  getDiscCoverAdjustment,
  getDiscCoverTransform,
  resetDiscCoverAdjustment,
  type DiscCoverAdjustment,
} from "../components/mobile/player/discCoverAdjustment";

/**
 * Returns the CSS transform string for a track's disc cover crop adjustment,
 * staying synced with `udeck:disc-cover-adjusted` and `udeck:covers-updated` events.
 */
export function useDiscCoverTransform(
  trackId?: string | null,
  override?: DiscCoverAdjustment,
): string | undefined {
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

  return getDiscCoverTransform(override ?? storedAdjustment);
}
