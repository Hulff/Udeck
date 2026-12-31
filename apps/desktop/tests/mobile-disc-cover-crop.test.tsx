import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { TrackCoverSheet } from "../src/features/covers/TrackCoverSheet";
import { PictureDiscStage } from "../src/components/mobile/player/PictureDiscStage";
import { PlayerPod } from "../src/components/mobile/PlayerPod";
import { MobileTrackRow } from "../src/components/mobile/MobileTrackRow";
import {
  clampDiscCoverAdjustment,
  getDiscCoverAdjustment,
  resetDiscCoverAdjustment,
  setDiscCoverAdjustment,
} from "../src/components/mobile/player/discCoverAdjustment";

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "t-disc-1",
    path: "/music/test.m4a",
    title: "Midnight Groove",
    artist: "The Testers",
    album: "Vinyl Dreams",
    album_artist: "The Testers",
    track_number: 1,
    disc_number: 1,
    year: 2024,
    genre: "Indie",
    labels: [],
    duration_sec: 210,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 4000000,
    has_cover: true,
    coverRef: "https://example.com/cover.jpg",
    is_live: false,
    status: "present",
    created_at: 0,
    ...overrides,
  };
}

describe("Proposal #8: Per-track disc cover crop & zoom adjustment", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("clamps x and y relative to zoom so the disc is never uncovered", () => {
    // At zoom = 1, any pan offset must clamp to 0
    expect(clampDiscCoverAdjustment({ x: 0.4, y: -0.3, zoom: 1 })).toEqual({
      x: 0,
      y: 0,
      zoom: 1,
    });

    // Zoom below 1 clamps to 1 and offsets to 0
    expect(clampDiscCoverAdjustment({ x: 0.2, y: 0.2, zoom: 0.5 })).toEqual({
      x: 0,
      y: 0,
      zoom: 1,
    });

    // At zoom = 2, maxOffset = (2 - 1) / 2 = 0.5
    expect(clampDiscCoverAdjustment({ x: 0.8, y: -0.9, zoom: 2 })).toEqual({
      x: 0.5,
      y: -0.5,
      zoom: 2,
    });

    // Within bounds stays unchanged
    expect(clampDiscCoverAdjustment({ x: -0.15, y: 0.25, zoom: 2 })).toEqual({
      x: -0.15,
      y: 0.25,
      zoom: 2,
    });
  });

  it("persists { x, y, zoom } per track in localStorage and resets cleanly", () => {
    setDiscCoverAdjustment("t-disc-1", { x: 0.2, y: -0.1, zoom: 1.8 });
    expect(getDiscCoverAdjustment("t-disc-1")).toEqual({ x: 0.2, y: -0.1, zoom: 1.8 });
    expect(getDiscCoverAdjustment("t-other")).toEqual({ x: 0, y: 0, zoom: 1 });

    resetDiscCoverAdjustment("t-disc-1");
    expect(getDiscCoverAdjustment("t-disc-1")).toEqual({ x: 0, y: 0, zoom: 1 });
  });

  it("shows 'Ajustar no disco' in TrackCoverSheet with round spindle preview, pan/zoom, Redefinir, and save", () => {
    const track = makeTrack();
    const onClose = vi.fn();
    const onApplied = vi.fn();

    render(<TrackCoverSheet track={track} onClose={onClose} onApplied={onApplied} />);

    const adjustBtn = screen.getByTestId("cover-sheet-adjust-disc-btn");
    expect(adjustBtn).toHaveTextContent("Ajustar no disco");
    fireEvent.click(adjustBtn);

    const preview = screen.getByTestId("disc-crop-preview");
    expect(preview.className).toContain("rounded-full");
    expect(screen.getByTestId("disc-crop-spindle")).toBeInTheDocument();

    // Change zoom via slider
    const zoomSlider = screen.getByTestId("disc-crop-zoom-slider") as HTMLInputElement;
    fireEvent.change(zoomSlider, { target: { value: "2" } });
    expect(zoomSlider.value).toBe("2");

    // Drag to pan
    fireEvent.pointerDown(preview, { pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(preview, { pointerId: 1, clientX: 140, clientY: 80 });
    fireEvent.pointerUp(preview, { pointerId: 1, clientX: 140, clientY: 80 });

    const transformLayer = screen.getByTestId("disc-crop-transform");
    expect(transformLayer.style.transform).toContain("scale(2");
    expect(transformLayer.style.transform).not.toContain("translate(0.000%, 0.000%)");

    // Redefinir resets pan and zoom
    fireEvent.click(screen.getByTestId("disc-crop-reset-btn"));
    expect(zoomSlider.value).toBe("1");
    expect(transformLayer.style.transform).toBe("");

    // Adjust again and save
    fireEvent.change(zoomSlider, { target: { value: "1.6" } });
    fireEvent.click(screen.getByTestId("disc-crop-save-btn"));

    const saved = getDiscCoverAdjustment(track.id);
    expect(saved.zoom).toBeCloseTo(1.6, 2);
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("applies the stored transform ONLY to PictureDiscStage and NOT to list item covers", () => {
    const track = makeTrack();
    setDiscCoverAdjustment(track.id, { x: 0.2, y: -0.15, zoom: 1.8 });

    const { unmount } = render(
      <PictureDiscStage trackId={track.id} coverRef={track.coverRef} isPlaying={false} />,
    );

    const discTransform = screen.getByTestId("mp-disc-cover-transform");
    expect(discTransform.style.transform).toContain("scale(1.8)");
    expect(discTransform.style.transform).toContain("translate(20%, -15%)");

    unmount();

    // List row cover must not receive any disc crop transform
    const { container } = render(
      <MobileTrackRow
        track={track}
        isActive={false}
        isPlaying={false}
        onPlay={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-testid="mp-disc-cover-transform"]')).toBeNull();
    const listImg = container.querySelector("img");
    expect(listImg?.style.transform ?? "").toBe("");
  });

  it("resets disc cover adjustment when udeck:covers-updated fires for that track", () => {
    const track = makeTrack();
    setDiscCoverAdjustment(track.id, { x: 0.25, y: 0.1, zoom: 2 });

    render(<PictureDiscStage trackId={track.id} coverRef={track.coverRef} isPlaying={false} />);
    expect(screen.getByTestId("mp-disc-cover-transform").style.transform).toContain("scale(2)");

    act(() => {
      window.dispatchEvent(
        new CustomEvent("udeck:covers-updated", { detail: { trackIds: [track.id] } }),
      );
    });

    expect(getDiscCoverAdjustment(track.id)).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(screen.getByTestId("mp-disc-cover-transform").style.transform).toBe("");
  });

  it("applies and live-updates stored disc cover adjustment on the overlay PlayerPod disc", () => {
    setDiscCoverAdjustment("track-1", { x: 0.25, y: -0.15, zoom: 1.8 });

    render(
      <PlayerPod
        trackId="track-1"
        title="Midnight Groove"
        artist="The Testers"
        coverRef="https://example.com/cover.jpg"
        durationSec={210}
        isPlaying={false}
        queueCount={1}
        onTogglePlayPause={vi.fn()}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onExpand={vi.fn()}
        onOpenQueue={vi.fn()}
      />,
    );

    const podTransform = screen.getByTestId("pod-disc-cover-transform");
    expect(podTransform.style.transform).toBe("translate(25%, -15%) scale(1.8)");

    act(() => {
      setDiscCoverAdjustment("track-1", { x: -0.1, y: 0.2, zoom: 1.5 });
    });
    expect(screen.getByTestId("pod-disc-cover-transform").style.transform).toBe(
      "translate(-10%, 20%) scale(1.5)",
    );

    act(() => {
      resetDiscCoverAdjustment("track-1");
    });
    expect(screen.getByTestId("pod-disc-cover-transform").style.transform).toBe("");
  });
});
