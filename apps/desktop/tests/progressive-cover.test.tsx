import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useProgressiveCover } from "../src/hooks/useProgressiveCover";
import { clearDecodedCoverCache, markCoverDecoded } from "../src/components/DeferredCover";

function Probe({
  thumbUrl,
  fullUrl,
  dwellMs = 200,
}: {
  thumbUrl?: string | null;
  fullUrl?: string | null;
  dwellMs?: number;
}) {
  const resolved = useProgressiveCover(thumbUrl, fullUrl, dwellMs);
  return <span data-testid="resolved-cover">{resolved ?? "none"}</span>;
}

describe("useProgressiveCover", () => {
  const originalImage = globalThis.Image;

  afterEach(() => {
    vi.useRealTimers();
    globalThis.Image = originalImage;
    clearDecodedCoverCache();
  });

  it("returns thumbUrl immediately and upgrades to fullUrl after 200ms dwell", () => {
    vi.useFakeTimers();
    const createdImages: Array<{ src: string; onload: (() => void) | null }> = [];
    globalThis.Image = class MockImage {
      decoding = "";
      onload: (() => void) | null = null;
      private _src = "";
      set src(val: string) {
        this._src = val;
        createdImages.push(this);
      }
      get src() {
        return this._src;
      }
    } as unknown as typeof Image;

    render(
      <Probe
        thumbUrl="udeck://cover/track/t-1?size=thumb"
        fullUrl="udeck://cover/track/t-1?size=full"
        dwellMs={200}
      />,
    );

    expect(screen.getByTestId("resolved-cover")).toHaveTextContent(
      "udeck://cover/track/t-1?size=thumb",
    );

    act(() => {
      vi.advanceTimersByTime(199);
    });
    expect(createdImages).toHaveLength(0);

    act(() => {
      vi.advanceTimersByTime(5);
    });
    expect(createdImages).toHaveLength(1);
    expect(createdImages[0].src).toBe("udeck://cover/track/t-1?size=full");

    act(() => {
      createdImages[0].onload?.();
    });
    expect(screen.getByTestId("resolved-cover")).toHaveTextContent(
      "udeck://cover/track/t-1?size=full",
    );
  });

  it("cancels pending hi-res upgrade on rapid track skip", () => {
    vi.useFakeTimers();
    const createdImages: Array<{ src: string; onload: (() => void) | null }> = [];
    globalThis.Image = class MockImage {
      decoding = "";
      onload: (() => void) | null = null;
      private _src = "";
      set src(val: string) {
        this._src = val;
        createdImages.push(this);
      }
      get src() {
        return this._src;
      }
    } as unknown as typeof Image;

    const { rerender } = render(
      <Probe
        thumbUrl="udeck://cover/track/t-1?size=thumb"
        fullUrl="udeck://cover/track/t-1?size=full"
        dwellMs={200}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(120);
    });

    // Skip to t-2 before 200ms elapsed
    rerender(
      <Probe
        thumbUrl="udeck://cover/track/t-2?size=thumb"
        fullUrl="udeck://cover/track/t-2?size=full"
        dwellMs={200}
      />,
    );

    expect(screen.getByTestId("resolved-cover")).toHaveTextContent(
      "udeck://cover/track/t-2?size=thumb",
    );

    act(() => {
      vi.advanceTimersByTime(120);
    });
    // t-1 must NOT have triggered, and t-2 hasn't hit 200ms yet
    expect(createdImages).toHaveLength(0);

    act(() => {
      vi.advanceTimersByTime(90);
    });
    expect(createdImages).toHaveLength(1);
    expect(createdImages[0].src).toBe("udeck://cover/track/t-2?size=full");
  });

  it("returns warm fullUrl immediately at 0ms", () => {
    markCoverDecoded("udeck://cover/track/t-warm?size=full");
    render(
      <Probe
        thumbUrl="udeck://cover/track/t-warm?size=thumb"
        fullUrl="udeck://cover/track/t-warm?size=full"
        dwellMs={200}
      />,
    );
    expect(screen.getByTestId("resolved-cover")).toHaveTextContent(
      "udeck://cover/track/t-warm?size=full",
    );
  });
});
