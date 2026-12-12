import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCoverPalette } from "../src/hooks/useCoverPalette";
import { clearCoverAuthProviders, registerCoverAuthProvider } from "../src/lib/coverLoader";

class PaletteImageMock {
  crossOrigin: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private currentSrc = "";
  set src(value: string) {
    this.currentSrc = value;
    queueMicrotask(() => this.onload?.());
  }
  get src() { return this.currentSrc; }
}

describe("useCoverPalette", () => {
  afterEach(() => {
    document.documentElement.style.removeProperty("--ambient-1");
    document.documentElement.style.removeProperty("--ambient-2");
    clearCoverAuthProviders();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("updates the ambient palette when the active cover changes", async () => {
    let sampledUrl = "";
    vi.stubGlobal("Image", PaletteImageMock);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({
      drawImage: (image: CanvasImageSource) => { sampledUrl = (image as unknown as PaletteImageMock).src; },
      getImageData: () => {
        const [r, g, b] = sampledUrl.includes("blue-cover") ? [30, 90, 210] : [220, 40, 30];
        const data = new Uint8ClampedArray(24 * 24 * 4);
        for (let i = 0; i < data.length; i += 4) {
          data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
        }
        return { data } as ImageData;
      },
    } as unknown as CanvasRenderingContext2D));

    const { rerender } = renderHook(({ coverRef }: { coverRef: string }) => useCoverPalette(coverRef), {
      initialProps: { coverRef: "https://covers.example/red-cover.png" },
    });

    await waitFor(() => expect(document.documentElement.style.getPropertyValue("--ambient-1")).toBe("220, 40, 30"));
    expect(document.documentElement.style.getPropertyValue("--ambient-2")).toBe("114, 21, 16");

    act(() => rerender({ coverRef: "https://covers.example/blue-cover.png" }));
    await waitFor(() => expect(document.documentElement.style.getPropertyValue("--ambient-1")).toBe("30, 90, 210"));
    expect(document.documentElement.style.getPropertyValue("--ambient-2")).toBe("16, 47, 109");
  });

  it("falls back safely when an authenticated local cover cannot be loaded", async () => {
    vi.stubGlobal("Image", PaletteImageMock);
    const fetchCover = vi.fn().mockResolvedValue({ ok: false });
    registerCoverAuthProvider({ baseUrl: "http://127.0.0.1:8765", token: "local-test-token", fetch: fetchCover as typeof fetch });
    document.documentElement.style.setProperty("--ambient-1", "220, 40, 30");
    document.documentElement.style.setProperty("--ambient-2", "114, 21, 16");

    renderHook(() => useCoverPalette("http://127.0.0.1:8765/api/tracks/local-track/cover"));

    await waitFor(() => expect(document.documentElement.style.getPropertyValue("--ambient-1")).toBe("61, 214, 176"));
    expect(document.documentElement.style.getPropertyValue("--ambient-2")).toBe("24, 92, 74");
    expect(fetchCover).toHaveBeenCalledOnce();
  });
});
