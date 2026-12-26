/**
 * Fades out and removes the pre-JS `#udeck-boot-splash` overlay from `index.html`.
 * Safe to call multiple times or in test environments where the element is absent.
 */
export function dismissBootSplash(): void {
  if (typeof document === "undefined") return;
  const splash = document.getElementById("udeck-boot-splash");
  if (!splash || splash.dataset.dismissed === "1") return;
  splash.dataset.dismissed = "1";
  splash.classList.add("is-hidden");

  const prefersReduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (prefersReduced) {
    splash.remove();
    return;
  }

  window.setTimeout(() => {
    splash.remove();
  }, 320);
}
