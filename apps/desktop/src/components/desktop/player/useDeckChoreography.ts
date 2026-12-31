import { useCallback, useEffect, useRef, useState } from "react";

export type DeckAnimPhase =
  | "playing"
  | "paused"
  | "stowing"
  | "sliding"
  | "fast-flip"
  | "deploying";

export interface UseDeckChoreographyResult {
  phase: DeckAnimPhase;
  isFastFlip: boolean;
  triggerTrackChange: (nextIndex: number) => void;
}

const FAST_FLIP_WINDOW_MS = 340;
const STOW_MS = 115;
const SLIDE_MS = 210;
const DEPLOY_MS = 180;
const FAST_FLIP_SETTLE_MS = 190;

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return Boolean(window.matchMedia("(prefers-reduced-motion: reduce)")?.matches);
}

/**
 * 4-act vinyl deck choreography state machine with Fast-Flip coalescing,
 * incremental token cancellation, and reduced-motion support.
 */
export function useDeckChoreography(
  activeIndex: number,
  isPlaying: boolean,
): UseDeckChoreographyResult {
  const [phase, setPhase] = useState<DeckAnimPhase>(() => (isPlaying ? "playing" : "paused"));
  const [isFastFlip, setIsFastFlip] = useState(false);

  const prevIndexRef = useRef<number>(activeIndex);
  const lastSkipAtRef = useRef<number>(0);
  const tokenRef = useRef<number>(0);
  const timersRef = useRef<number[]>([]);
  const isPlayingRef = useRef<boolean>(isPlaying);
  isPlayingRef.current = isPlaying;

  const clearPendingTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  const schedule = useCallback((fn: () => void, delayMs: number) => {
    const id = window.setTimeout(fn, delayMs);
    timersRef.current.push(id);
  }, []);

  const runTransition = useCallback(
    (fast: boolean) => {
      tokenRef.current += 1;
      const token = tokenRef.current;
      clearPendingTimers();

      if (prefersReducedMotion()) {
        setIsFastFlip(false);
        setPhase(isPlayingRef.current ? "playing" : "paused");
        return;
      }

      if (fast) {
        setIsFastFlip(true);
        setPhase("fast-flip");
        schedule(() => {
          if (tokenRef.current !== token) return;
          setIsFastFlip(false);
          setPhase("deploying");
          schedule(() => {
            if (tokenRef.current !== token) return;
            setPhase(isPlayingRef.current ? "playing" : "paused");
          }, DEPLOY_MS);
        }, FAST_FLIP_SETTLE_MS);
        return;
      }

      // 4-Act Normal Transition (~620ms total)
      setIsFastFlip(false);
      setPhase("stowing");
      schedule(() => {
        if (tokenRef.current !== token) return;
        setPhase("sliding");
        schedule(() => {
          if (tokenRef.current !== token) return;
          setPhase("deploying");
          schedule(() => {
            if (tokenRef.current !== token) return;
            setPhase(isPlayingRef.current ? "playing" : "paused");
          }, DEPLOY_MS);
        }, SLIDE_MS);
      }, STOW_MS);
    },
    [clearPendingTimers, schedule],
  );

  const triggerTrackChange = useCallback(
    (nextIndex: number) => {
      const now = Date.now();
      const delta = now - lastSkipAtRef.current;
      lastSkipAtRef.current = now;
      prevIndexRef.current = nextIndex;
      runTransition(delta < FAST_FLIP_WINDOW_MS);
    },
    [runTransition],
  );

  // React to external activeIndex changes
  useEffect(() => {
    if (prevIndexRef.current === activeIndex) return;
    prevIndexRef.current = activeIndex;
    const now = Date.now();
    const delta = now - lastSkipAtRef.current;
    lastSkipAtRef.current = now;
    runTransition(delta < FAST_FLIP_WINDOW_MS);
  }, [activeIndex, runTransition]);

  // React to play/pause on the same disc
  useEffect(() => {
    if (phase === "playing" && !isPlaying) {
      setPhase("paused");
    } else if (phase === "paused" && isPlaying) {
      setPhase("playing");
    }
  }, [isPlaying, phase]);

  useEffect(() => {
    return () => {
      clearPendingTimers();
    };
  }, [clearPendingTimers]);

  return { phase, isFastFlip, triggerTrackChange };
}
