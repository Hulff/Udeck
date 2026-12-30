import { useEffect, useState } from "react";

export interface KeyboardViewportState {
  keyboardOpen: boolean;
  viewportHeight: number | null;
  keyboardInset: number;
}

const KEYBOARD_OPEN_THRESHOLD_PX = 100;

function readKeyboardViewport(): KeyboardViewportState {
  if (typeof window === "undefined") {
    return { keyboardOpen: false, viewportHeight: null, keyboardInset: 0 };
  }
  const vv = window.visualViewport;
  if (!vv) {
    return { keyboardOpen: false, viewportHeight: null, keyboardInset: 0 };
  }
  const offsetTop = vv.offsetTop ?? 0;
  const keyboardInset = Math.max(0, Math.round(window.innerHeight - (vv.height + offsetTop)));
  const keyboardOpen =
    keyboardInset >= KEYBOARD_OPEN_THRESHOLD_PX ||
    vv.height < window.innerHeight - KEYBOARD_OPEN_THRESHOLD_PX;
  return {
    keyboardOpen,
    viewportHeight: keyboardOpen ? Math.round(vv.height) : null,
    keyboardInset: keyboardOpen ? keyboardInset : 0,
  };
}

export function useKeyboardViewport(enabled: boolean): KeyboardViewportState {
  const [state, setState] = useState<KeyboardViewportState>(() =>
    enabled ? readKeyboardViewport() : { keyboardOpen: false, viewportHeight: null, keyboardInset: 0 },
  );

  useEffect(() => {
    if (!enabled || typeof window === "undefined") {
      setState({ keyboardOpen: false, viewportHeight: null, keyboardInset: 0 });
      return;
    }

    const update = () => {
      setState((prev) => {
        const next = readKeyboardViewport();
        if (
          prev.keyboardOpen === next.keyboardOpen &&
          prev.viewportHeight === next.viewportHeight &&
          prev.keyboardInset === next.keyboardInset
        ) {
          return prev;
        }
        return next;
      });
    };

    update();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [enabled]);

  return state;
}

export function isEditableField(el: unknown): el is HTMLElement {
  return (
    el instanceof HTMLElement &&
    el.matches("input, textarea, select, [contenteditable='true']")
  );
}

export function scrollFocusedFieldIntoView(target: EventTarget | null): void {
  if (isEditableField(target)) {
    target.scrollIntoView?.({ block: "center" });
  }
}
