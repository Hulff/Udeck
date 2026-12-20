import { useCallback, useEffect, useRef, useState } from "react";

const IDLE_TIMEOUT_MS = 5000;

export interface UseIdleFocusOptions {
  enabled: boolean;
  blocked: boolean;
  timeoutMs?: number;
  onBeforeEnterFocus?: () => void;
}

export function useIdleFocus({
  enabled,
  blocked,
  timeoutMs = IDLE_TIMEOUT_MS,
  onBeforeEnterFocus,
}: UseIdleFocusOptions) {
  const [isFocused, setIsFocused] = useState(false);
  const timerRef = useRef<number | null>(null);
  const onBeforeEnterFocusRef = useRef(onBeforeEnterFocus);
  onBeforeEnterFocusRef.current = onBeforeEnterFocus;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const scheduleTimer = useCallback(() => {
    clearTimer();
    if (!enabled || blocked) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      onBeforeEnterFocusRef.current?.();
      setIsFocused(true);
    }, timeoutMs);
  }, [enabled, blocked, timeoutMs, clearTimer]);

  const enterFocus = useCallback(() => {
    if (!enabled || blocked) return;
    clearTimer();
    onBeforeEnterFocusRef.current?.();
    setIsFocused(true);
  }, [enabled, blocked, clearTimer]);

  const exitFocus = useCallback(() => {
    setIsFocused(false);
    scheduleTimer();
  }, [scheduleTimer]);

  useEffect(() => {
    if (!enabled || blocked) {
      clearTimer();
      setIsFocused(false);
      return;
    }

    scheduleTimer();

    const onActivity = () => {
      setIsFocused((prev) => {
        if (prev) return prev;
        scheduleTimer();
        return prev;
      });
    };

    window.addEventListener("pointerdown", onActivity, { passive: true });
    window.addEventListener("keydown", onActivity, { passive: true });
    window.addEventListener("wheel", onActivity, { passive: true });
    window.addEventListener("scroll", onActivity, { passive: true });

    return () => {
      clearTimer();
      window.removeEventListener("pointerdown", onActivity);
      window.removeEventListener("keydown", onActivity);
      window.removeEventListener("wheel", onActivity);
      window.removeEventListener("scroll", onActivity);
    };
  }, [enabled, blocked, scheduleTimer, clearTimer]);

  return { isFocused, enterFocus, exitFocus };
}
