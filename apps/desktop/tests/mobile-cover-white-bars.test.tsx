import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Track } from "@udeck/contracts";
import { CoverImage } from "../src/components/CoverImage";
import { TrackCoverSheet } from "../src/features/covers/TrackCoverSheet";
import * as tauriBridge from "../src/lib/tauriBridge";

const EXISTING_COVER_TRACK: Track = {
  id: "tr-whitebar-1",
  path: "/music/01. Song With White Bars.m4a",
  title: "Song With White Bars",
  artist: "Artist X",
  album: "Album Y",
  albumArtist: "Artist X",
  year: 2022,
  trackNumber: 1,
  genre: "Pop",
  labels: [],
  duration_sec: 190,
  bitrate_kbps: 256,
  codec: "m4a",
  file_size_bytes: 4_000_000,
  has_cover: true,
  coverRef: "udeck://cover/track/tr-whitebar-1",
  fingerprint: null,
  is_live: false,
  status: "present",
  created_at: 1700000000,
};

const COVERLESS_TRACK: Track = {
  ...EXISTING_COVER_TRACK,
  id: "tr-whitebar-2",
  has_cover: false,
  coverRef: null,
};

describe("Mobile Bug #15: CoverImage & TrackCoverSheet letterbox handling", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("CoverImage renders with object-cover object-center and inline objectFit/objectPosition", () => {
    render(
      <CoverImage
        src="https://example.com/cover.jpg"
        alt="Capa"
        fallback={<span>fallback</span>}
      />,
    );

    const img = screen.getByRole("img", { name: "Capa" });
    expect(img.className).toContain("object-cover");
    expect(img.className).toContain("object-center");
    expect(img.style.objectFit).toBe("cover");
    expect(img.style.objectPosition).toMatch(/^center/);
  });

  it("CoverImage detects white letterbox bars when highQuality is true", () => {
    const size = 64;
    const pixels = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const idx = (y * size + x) * 4;
        const isWhiteBar = y < 12 || y >= size - 12;
        pixels[idx] = isWhiteBar ? 255 : 20;
        pixels[idx + 1] = isWhiteBar ? 255 : 140;
        pixels[idx + 2] = isWhiteBar ? 255 : 220;
        pixels[idx + 3] = 255;
      }
    }

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({ data: pixels })),
    } as unknown as CanvasRenderingContext2D);

    render(
      <CoverImage
        src="https://example.com/white-bars-hq.jpg"
        alt="HQ White Bars"
        highQuality
        fallback={<span>fallback</span>}
      />,
    );

    const img = screen.getByRole("img", { name: "HQ White Bars" });
    fireEvent.load(img);

    expect(img.style.transform).toMatch(/^scale\(1\.\d+\)$/);
  });

  it("TrackCoverSheet offers 'Recortar bordas' only for tracks with existing cover and shows preview before applying", async () => {
    const invokeSpy = vi.spyOn(tauriBridge, "tauriInvoke").mockImplementation(async (cmd) => {
      if (cmd === "trim_track_cover") {
        return { album_hash: "trimmed-hash", updated_tracks: 1 };
      }
      return undefined;
    });

    const { rerender } = render(
      <TrackCoverSheet track={COVERLESS_TRACK} onClose={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: /Recortar bordas/i })).toBeNull();

    const onClose = vi.fn();
    const coversUpdatedSpy = vi.fn();
    window.addEventListener("udeck:covers-updated", coversUpdatedSpy);

    rerender(<TrackCoverSheet track={EXISTING_COVER_TRACK} onClose={onClose} />);

    const cropBtn = screen.getByRole("button", { name: /Recortar bordas/i });
    expect(cropBtn).toBeTruthy();

    fireEvent.click(cropBtn);

    expect(await screen.findByTestId("cover-sheet-preview")).toBeTruthy();
    const previewImg = screen.getByTestId("cover-sheet-preview-img");
    expect(previewImg).toBeTruthy();
    expect(invokeSpy).not.toHaveBeenCalledWith("trim_track_cover", expect.anything());

    fireEvent.load(previewImg);
    await act(async () => {
      fireEvent.click(screen.getByTestId("cover-sheet-save-btn"));
    });

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith(
        "trim_track_cover",
        expect.objectContaining({
          trackId: "tr-whitebar-1",
        }),
      );
      expect(coversUpdatedSpy).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });

    window.removeEventListener("udeck:covers-updated", coversUpdatedSpy);
  });
});
