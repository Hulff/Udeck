import "@testing-library/jest-dom/vitest";

// jsdom lacks these browser APIs used by vaul/Radix primitives.
if (typeof window !== "undefined") {
  if (typeof window.ResizeObserver === "undefined") {
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (typeof Element !== "undefined" && !Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = () => {};
    Element.prototype.releasePointerCapture = () => {};
    Element.prototype.hasPointerCapture = () => false;
  }
  if (typeof HTMLElement !== "undefined" && !HTMLElement.prototype.scrollTo) {
    HTMLElement.prototype.scrollTo = function (optionsOrLeft?: ScrollToOptions | number, top?: number) {
      if (typeof optionsOrLeft === "number") {
        this.scrollLeft = optionsOrLeft;
        this.scrollTop = top ?? this.scrollTop;
      } else if (optionsOrLeft) {
        this.scrollLeft = optionsOrLeft.left ?? this.scrollLeft;
        this.scrollTop = optionsOrLeft.top ?? this.scrollTop;
      }
    };
  }
}
