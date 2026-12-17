import { useMediaQuery } from "./useMediaQuery";

/** Returns true on mobile viewports (< 768px, matching Tailwind's `md` breakpoint). */
export function useIsMobile(): boolean {
  return useMediaQuery("(max-width: 767px)");
}
