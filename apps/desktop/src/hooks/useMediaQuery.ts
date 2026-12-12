import { useEffect, useState } from "react";

function readMatch(query: string): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function") {
    try {
      return window.matchMedia(query).matches;
    } catch {
      /* fall through to width heuristic */
    }
  }
  const minWidth = /min-width:\s*(\d+)px/.exec(query);
  if (minWidth) return window.innerWidth >= Number(minWidth[1]);
  const maxWidth = /max-width:\s*(\d+)px/.exec(query);
  if (maxWidth) return window.innerWidth <= Number(maxWidth[1]);
  return false;
}

/** Small matchMedia subscription that also works when matchMedia is missing (jsdom). */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => readMatch(query));

  useEffect(() => {
    const update = () => setMatches(readMatch(query));
    update();
    const mq = typeof window.matchMedia === "function" ? window.matchMedia(query) : null;
    mq?.addEventListener?.("change", update);
    window.addEventListener("resize", update);
    return () => {
      mq?.removeEventListener?.("change", update);
      window.removeEventListener("resize", update);
    };
  }, [query]);

  return matches;
}
