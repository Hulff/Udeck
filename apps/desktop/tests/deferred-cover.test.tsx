import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toCoverSizeUrl } from "../src/lib/media";
import { CoverImage } from "../src/components/CoverImage";
import { DeferredCover, clearDecodedCoverCache } from "../src/components/DeferredCover";

describe("toCoverSizeUrl", () => {
  it("appends size=thumb or size=full to udeck cover URLs and replaces existing size param", () => {
    expect(toCoverSizeUrl("udeck://cover/track/t-1", "thumb")).toBe(
      "udeck://cover/track/t-1?size=thumb",
    );
    expect(toCoverSizeUrl("udeck://cover/track/t-1?size=thumb", "full")).toBe(
      "udeck://cover/track/t-1?size=full",
    );
    expect(toCoverSizeUrl("http://udeck.localhost/cover/track/t-1", "full")).toBe(
      "http://udeck.localhost/cover/track/t-1?size=full",
    );
  });

  it("leaves external/blob URLs unchanged and returns null for empty input", () => {
    expect(toCoverSizeUrl("https://example.com/cover.jpg", "thumb")).toBe(
      "https://example.com/cover.jpg",
    );
    expect(toCoverSizeUrl("blob:http://localhost/123", "full")).toBe(
      "blob:http://localhost/123",
    );
    expect(toCoverSizeUrl(null, "thumb")).toBeNull();
    expect(toCoverSizeUrl("", "thumb")).toBeNull();
  });
});

describe("DeferredCover", () => {
  afterEach(() => {
    vi.useRealTimers();
    clearDecodedCoverCache();
  });

  it("pauses cold cover loading while isScrolling is true and loads after 140ms dwell", () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <DeferredCover src="https://example.com/cold-1.jpg" alt="Album" isScrolling={true} dwellMs={140} />,
    );

    // Scrolling: no img yet
    expect(screen.queryByRole("img")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByRole("img")).toBeNull();

    // Stop scrolling -> starts 140ms dwell timer
    rerender(
      <DeferredCover src="https://example.com/cold-1.jpg" alt="Album" isScrolling={false} dwellMs={140} />,
    );
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(screen.queryByRole("img")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(50);
    });
    const img = screen.getByRole("img");
    expect(img).toHaveAttribute("src", "https://example.com/cold-1.jpg");
    expect(img).toHaveAttribute("decoding", "async");
    expect(img).toHaveAttribute("draggable", "false");
  });

  it("cancels pending cold load on unmount before dwellMs", () => {
    vi.useFakeTimers();
    const { unmount } = render(
      <DeferredCover src="https://example.com/unmount-1.jpg" alt="Album" isScrolling={false} dwellMs={140} />,
    );
    act(() => {
      vi.advanceTimersByTime(60);
    });
    unmount();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("renders warm cached covers immediately at 0ms even while scrolling", () => {
    vi.useFakeTimers();
    const { unmount } = render(
      <DeferredCover src="https://example.com/warm-1.jpg" alt="Album" isScrolling={false} dwellMs={140} />,
    );
    act(() => {
      vi.advanceTimersByTime(150);
    });
    fireEvent.load(screen.getByRole("img"));
    unmount();

    // Second render with same URL -> 0ms warm hit even with isScrolling={true}
    render(
      <DeferredCover src="https://example.com/warm-1.jpg" alt="Album" isScrolling={true} dwellMs={140} />,
    );
    expect(screen.getByRole("img")).toHaveAttribute("src", "https://example.com/warm-1.jpg");
  });
});

describe("CoverImage letterbox canvas gating", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("skips canvas.getContext letterbox detection when highQuality is false and runs it when highQuality is true", () => {
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext");

    const { rerender } = render(
      <CoverImage src="https://example.com/list-thumb.jpg" alt="Thumb" fallback={<span>fallback</span>} />,
    );
    fireEvent.load(screen.getByRole("img"));
    expect(getContextSpy).not.toHaveBeenCalled();

    rerender(
      <CoverImage
        src="https://example.com/player-hq.jpg"
        alt="Player"
        highQuality
        fallback={<span>fallback</span>}
      />,
    );
    fireEvent.load(screen.getByRole("img"));
    expect(getContextSpy).toHaveBeenCalledWith("2d");
  });
});
