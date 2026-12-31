import { useEffect, useRef, useState } from "react";

export type EntrancePhase = "booting" | "waiting" | "handoff" | "done";

export interface UseAppEntranceResult {
  phase: EntrancePhase;
  isReadyClass: boolean;
  statusLabel: string;
  staggerActive: boolean;
}

const MIN_BOOT_MS = 1450;
const WAIT_THRESHOLD_MS = 1480;
const HANDOFF_DURATION_MS = 420;
const STAGGER_SETTLE_MS = 850;
const REDUCED_HANDOFF_MS = 140;
const BOOTED_KEY = "udeck:booted";

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return Boolean(window.matchMedia("(prefers-reduced-motion: reduce)")?.matches);
}

function isWarmBoot(): boolean {
  try {
    return typeof sessionStorage !== "undefined" && sessionStorage.getItem(BOOTED_KEY) === "1";
  } catch {
    return false;
  }
}

function markBooted(): void {
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(BOOTED_KEY, "1");
    }
  } catch {
    // ignore storage errors
  }
}

function isTestEnv(): boolean {
  try {
    return typeof import.meta !== "undefined" && (import.meta as { env?: { MODE?: string } }).env?.MODE === "test";
  } catch {
    return false;
  }
}

/**
 * State machine driving the U-Wave Pulse -> Handoff entrance choreography:
 * booting (0..1450ms) -> waiting (if !isAppReady after 1480ms) -> handoff (420ms) -> done (unmounted).
 */
export function useAppEntrance(
  isAppReady: boolean,
  options?: { forceAnimate?: boolean },
): UseAppEntranceResult {
  const skipInTest = isTestEnv() && !options?.forceAnimate;
  const reduced = prefersReducedMotion();
  const warm = isWarmBoot();

  const [phase, setPhase] = useState<EntrancePhase>(() =>
    skipInTest ? "done" : warm ? "handoff" : "booting",
  );
  const [minBootDone, setMinBootDone] = useState<boolean>(() => skipInTest || warm || reduced);
  const [staggerActive, setStaggerActive] = useState<boolean>(() => !skipInTest && !warm);
  const handoffStartedRef = useRef<boolean>(skipInTest || warm);

  useEffect(() => {
    if (skipInTest) return;
    if (warm) {
      const doneTimer = window.setTimeout(
        () => setPhase("done"),
        reduced ? REDUCED_HANDOFF_MS : HANDOFF_DURATION_MS,
      );
      return () => window.clearTimeout(doneTimer);
    }

    const minTimer = window.setTimeout(() => {
      setMinBootDone(true);
    }, reduced ? 0 : MIN_BOOT_MS);

    const waitTimer = window.setTimeout(() => {
      setPhase((current) => (current === "booting" ? "waiting" : current));
    }, reduced ? 0 : WAIT_THRESHOLD_MS);

    return () => {
      window.clearTimeout(minTimer);
      window.clearTimeout(waitTimer);
    };
  }, [skipInTest, warm, reduced]);

  useEffect(() => {
    if (skipInTest) return;
    if (handoffStartedRef.current) return;
    if (!minBootDone || !isAppReady) return;

    handoffStartedRef.current = true;
    markBooted();
    setPhase("handoff");

    const doneTimer = window.setTimeout(
      () => setPhase("done"),
      reduced ? REDUCED_HANDOFF_MS : HANDOFF_DURATION_MS,
    );
    const staggerTimer = window.setTimeout(
      () => setStaggerActive(false),
      reduced ? REDUCED_HANDOFF_MS : STAGGER_SETTLE_MS,
    );
    return () => {
      window.clearTimeout(doneTimer);
      window.clearTimeout(staggerTimer);
    };
  }, [minBootDone, isAppReady, reduced]);

  const isReadyClass = phase === "handoff" || phase === "done";
  const statusLabel =
    phase === "waiting"
      ? "Sincronizando biblioteca local…"
      : isAppReady
        ? "API local conectada"
        : "Inicializando biblioteca…";

  return { phase, isReadyClass, statusLabel, staggerActive };
}
