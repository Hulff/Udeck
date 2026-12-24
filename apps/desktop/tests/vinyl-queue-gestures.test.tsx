import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VinylQueueShelf } from "../src/components/mobile/player/VinylQueueShelf";
import type { QueueItemInput } from "../src/lib/playbackClock";

const SAMPLE_QUEUE: QueueItemInput[] = [
  { trackId: "t-1", title: "First Song", artist: "Artist A", durationSec: 180 },
  { trackId: "t-2", title: "Second Song", artist: "Artist B", durationSec: 200 },
  { trackId: "t-3", title: "Third Song", artist: "Artist C", durationSec: 220 },
];

function mockSlotRects() {
  const slots = [
    screen.getByRole("button", { name: "1. First Song — Artist A" }),
    screen.getByRole("button", { name: "2. Second Song — Artist B" }),
    screen.getByRole("button", { name: "3. Third Song — Artist C" }),
  ];
  slots.forEach((slot, idx) => {
    slot.getBoundingClientRect = () =>
      ({
        left: 20 + idx * 68,
        right: 88 + idx * 68,
        top: 160,
        bottom: 224,
        width: 68,
        height: 64,
        x: 20 + idx * 68,
        y: 160,
        toJSON: () => ({}),
      }) as DOMRect;
  });
  return slots;
}

describe("VinylQueueShelf mobile gestures", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows a trash icon indicator while swiping up and marks ready past threshold", () => {
    const onRemoveQueueItem = vi.fn();
    render(
      <VinylQueueShelf
        queue={SAMPLE_QUEUE}
        curIdx={0}
        isPlaying={false}
        consume={false}
        onTogglePlayPause={vi.fn()}
        onPlayIndex={vi.fn()}
        onToggleConsume={vi.fn()}
        onClearQueue={vi.fn()}
        onMoveQueueItem={vi.fn()}
        onRemoveQueueItem={onRemoveQueueItem}
      />,
    );

    const slot2 = screen.getByRole("button", { name: "2. Second Song — Artist B" });

    // Start swipe up (-30px, before -56px threshold)
    fireEvent.pointerDown(slot2, { pointerId: 1, pointerType: "touch", button: 0, clientX: 100, clientY: 200 });
    fireEvent.pointerMove(slot2, { pointerId: 1, pointerType: "touch", clientX: 100, clientY: 170 });

    const indicator = screen.getByTestId("vq-swipe-trash-indicator");
    expect(indicator).toBeInTheDocument();
    expect(indicator.querySelector("svg")).not.toBeNull();
    expect(indicator).toHaveAttribute("data-ready", "false");

    // Continue swipe past -56px threshold (-80px)
    fireEvent.pointerMove(slot2, { pointerId: 1, pointerType: "touch", clientX: 100, clientY: 120 });
    expect(screen.getByTestId("vq-swipe-trash-indicator")).toHaveAttribute("data-ready", "true");

    // Release -> triggers removal and clears indicator
    fireEvent.pointerUp(slot2, { pointerId: 1, pointerType: "touch", clientX: 100, clientY: 120 });
    expect(onRemoveQueueItem).toHaveBeenCalledWith(1);
    expect(screen.queryByTestId("vq-swipe-trash-indicator")).toBeNull();
  });

  it("prevents native touchmove scroll and locks rail overflow while reordering", () => {
    vi.useFakeTimers();
    const { container } = render(
      <VinylQueueShelf
        queue={SAMPLE_QUEUE}
        curIdx={0}
        isPlaying={false}
        consume={false}
        onTogglePlayPause={vi.fn()}
        onPlayIndex={vi.fn()}
        onToggleConsume={vi.fn()}
        onClearQueue={vi.fn()}
        onMoveQueueItem={vi.fn()}
        onRemoveQueueItem={vi.fn()}
      />,
    );

    const slot1 = screen.getByRole("button", { name: "1. First Song — Artist A" });
    fireEvent.pointerDown(slot1, { pointerId: 2, pointerType: "touch", button: 0, clientX: 50, clientY: 200 });
    act(() => {
      vi.advanceTimersByTime(260);
    });

    const touchMoveEvent = new Event("touchmove", { bubbles: true, cancelable: true });
    slot1.dispatchEvent(touchMoveEvent);
    expect(touchMoveEvent.defaultPrevented).toBe(true);

    const rail = container.querySelector(".vq-rail");
    expect(rail?.className).toContain("overflow-x-hidden");
  });

  it("tolerates natural thumb jitter during touch long-press and tracks horizontal drag offset", () => {
    vi.useFakeTimers();
    const onMoveQueueItem = vi.fn();
    render(
      <VinylQueueShelf
        queue={SAMPLE_QUEUE}
        curIdx={0}
        isPlaying={false}
        consume={false}
        onTogglePlayPause={vi.fn()}
        onPlayIndex={vi.fn()}
        onToggleConsume={vi.fn()}
        onClearQueue={vi.fn()}
        onMoveQueueItem={onMoveQueueItem}
        onRemoveQueueItem={vi.fn()}
      />,
    );

    const [slot1] = mockSlotRects();
    fireEvent.pointerDown(slot1, { pointerId: 3, pointerType: "touch", button: 0, clientX: 50, clientY: 200 });
    // 10px thumb tremor before 250ms timer fires
    fireEvent.pointerMove(slot1, { pointerId: 3, pointerType: "touch", clientX: 58, clientY: 206 });
    act(() => {
      vi.advanceTimersByTime(260);
    });

    // Drag horizontally to slot 3 center (x = 190, dx = +140)
    fireEvent.pointerMove(slot1, { pointerId: 3, pointerType: "touch", clientX: 190, clientY: 200 });
    expect(slot1.style.transform).toContain("translate3d(140px");

    fireEvent.pointerUp(slot1, { pointerId: 3, pointerType: "touch", clientX: 190, clientY: 200 });
    expect(onMoveQueueItem).toHaveBeenCalledWith(0, 2);
  });

  it("suppresses long-press contextmenu on queue slots", () => {
    render(
      <VinylQueueShelf
        queue={SAMPLE_QUEUE}
        curIdx={0}
        isPlaying={false}
        consume={false}
        onTogglePlayPause={vi.fn()}
        onPlayIndex={vi.fn()}
        onToggleConsume={vi.fn()}
        onClearQueue={vi.fn()}
        onMoveQueueItem={vi.fn()}
        onRemoveQueueItem={vi.fn()}
      />,
    );

    const slot1 = screen.getByRole("button", { name: "1. First Song — Artist A" });
    const ctxEvent = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    slot1.dispatchEvent(ctxEvent);
    expect(ctxEvent.defaultPrevented).toBe(true);
  });

  it("resolves drop index accurately when slot getBoundingClientRect moves with translate3d and disables transition while dragging", () => {
    vi.useFakeTimers();
    const onMoveQueueItem = vi.fn();
    render(
      <VinylQueueShelf
        queue={SAMPLE_QUEUE}
        curIdx={0}
        isPlaying={false}
        consume={false}
        onTogglePlayPause={vi.fn()}
        onPlayIndex={vi.fn()}
        onToggleConsume={vi.fn()}
        onClearQueue={vi.fn()}
        onMoveQueueItem={onMoveQueueItem}
        onRemoveQueueItem={vi.fn()}
      />,
    );

    const slots = [
      screen.getByRole("button", { name: "1. First Song — Artist A" }),
      screen.getByRole("button", { name: "2. Second Song — Artist B" }),
      screen.getByRole("button", { name: "3. Third Song — Artist C" }),
    ];
    // Simulate real browser layout where getBoundingClientRect reflects CSS translate3d(Xpx, ...)
    slots.forEach((slot, idx) => {
      slot.getBoundingClientRect = () => {
        const match = slot.style.transform.match(/translate3d\((-?\d+(?:\.\d+)?)px/);
        const tx = match ? Number(match[1]) : 0;
        const baseLeft = 20 + idx * 68;
        return {
          left: baseLeft + tx,
          right: baseLeft + 68 + tx,
          top: 160,
          bottom: 224,
          width: 68,
          height: 64,
          x: baseLeft + tx,
          y: 160,
          toJSON: () => ({}),
        } as DOMRect;
      };
    });

    const slot1 = slots[0];
    fireEvent.pointerDown(slot1, { pointerId: 10, pointerType: "touch", button: 0, clientX: 54, clientY: 192 });
    act(() => {
      vi.advanceTimersByTime(260);
    });

    // Move to slot 3 center (baseLeft 156 + 34 = 190, dx = +136)
    fireEvent.pointerMove(slot1, { pointerId: 10, pointerType: "touch", clientX: 190, clientY: 192 });
    expect(slot1.style.transition).toBe("none");

    fireEvent.pointerUp(slot1, { pointerId: 10, pointerType: "touch", clientX: 190, clientY: 192 });
    expect(onMoveQueueItem).toHaveBeenCalledWith(0, 2);
  });

  it("restores 3D slot transforms when reordering is dropped on the same index", () => {
    vi.useFakeTimers();
    const onMoveQueueItem = vi.fn();
    render(
      <VinylQueueShelf
        queue={SAMPLE_QUEUE}
        curIdx={0}
        isPlaying={false}
        consume={false}
        onTogglePlayPause={vi.fn()}
        onPlayIndex={vi.fn()}
        onToggleConsume={vi.fn()}
        onClearQueue={vi.fn()}
        onMoveQueueItem={onMoveQueueItem}
        onRemoveQueueItem={vi.fn()}
      />,
    );

    const [slot1] = mockSlotRects();
    fireEvent.pointerDown(slot1, { pointerId: 11, pointerType: "touch", button: 0, clientX: 54, clientY: 192 });
    act(() => {
      vi.advanceTimersByTime(260);
    });

    // Tiny move, drop back on slot 1 (same index 0)
    fireEvent.pointerMove(slot1, { pointerId: 11, pointerType: "touch", clientX: 60, clientY: 192 });
    fireEvent.pointerUp(slot1, { pointerId: 11, pointerType: "touch", clientX: 60, clientY: 192 });

    expect(onMoveQueueItem).not.toHaveBeenCalled();
    expect(slot1.style.transform).toContain("translate3d(");
  });

  it("cancels rail mouse-drag when long-press enters reorder mode", () => {
    vi.useFakeTimers();
    const { container } = render(
      <VinylQueueShelf
        queue={SAMPLE_QUEUE}
        curIdx={0}
        isPlaying={false}
        consume={false}
        onTogglePlayPause={vi.fn()}
        onPlayIndex={vi.fn()}
        onToggleConsume={vi.fn()}
        onClearQueue={vi.fn()}
        onMoveQueueItem={vi.fn()}
        onRemoveQueueItem={vi.fn()}
      />,
    );

    // Flush initial mount rAF (scrollToIndex(0)) before setting scrollLeft
    act(() => {
      vi.advanceTimersByTime(20);
    });

    const rail = container.querySelector(".vq-rail") as HTMLDivElement;
    rail.scrollLeft = 40;
    const [slot1] = mockSlotRects();

    fireEvent.mouseDown(rail, { button: 0, clientX: 54, clientY: 192 });
    fireEvent.pointerDown(slot1, { pointerId: 12, pointerType: "mouse", button: 0, clientX: 54, clientY: 192 });

    act(() => {
      vi.advanceTimersByTime(260);
    });

    // Mouse move should drag the slot, NOT scroll the rail
    fireEvent.mouseMove(window, { clientX: 154, clientY: 192 });
    expect(rail.scrollLeft).toBe(40);
  });

  it("virtualizes large queues (500 tracks) so only visible window + overscan slots mount in DOM", () => {
    const hugeQueue = Array.from({ length: 500 }, (_, i) => ({
      trackId: `t-${i}`,
      title: `Track ${i}`,
      artist: "Artist",
      durationSec: 180,
      coverRef: `udeck://cover/track/t-${i}/full`,
    }));

    const { container } = render(
      <VinylQueueShelf
        queue={hugeQueue}
        curIdx={0}
        isPlaying={false}
        consume={false}
        resolveCoverRef={(item) => `udeck://cover/track/${item.trackId}/full`}
        onTogglePlayPause={vi.fn()}
        onPlayIndex={vi.fn()}
        onToggleConsume={vi.fn()}
        onClearQueue={vi.fn()}
      />,
    );

    const renderedSlots = container.querySelectorAll(".vq-slot");
    expect(renderedSlots.length).toBeGreaterThan(0);
    expect(renderedSlots.length).toBeLessThan(30);
    expect(screen.getByText("Fila · 1/500")).toBeInTheDocument();
  });

  it("keeps all slots strictly square (68x68), covers object-cover, and caps 3D rotateY tilt at ±14deg", () => {
    vi.useFakeTimers();
    const { container } = render(
      <VinylQueueShelf
        queue={SAMPLE_QUEUE}
        curIdx={0}
        isPlaying={false}
        consume={false}
        resolveCoverRef={(item) => `https://udeck.localhost/cover/track/${item.trackId}`}
        onTogglePlayPause={vi.fn()}
        onPlayIndex={vi.fn()}
        onToggleConsume={vi.fn()}
        onClearQueue={vi.fn()}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(200);
    });

    const slots = Array.from(container.querySelectorAll<HTMLElement>(".vq-slot"));
    expect(slots).toHaveLength(3);
    for (const slot of slots) {
      expect(slot.className).toContain("w-[68px]");
      expect(slot.className).toContain("h-[68px]");
      expect(slot.className).toContain("aspect-square");
      expect(slot.className).toContain("shrink-0");
      const rotMatch = slot.style.transform.match(/rotateY\(([-\d.]+)deg\)/);
      if (rotMatch) {
        expect(Math.abs(Number(rotMatch[1]))).toBeLessThanOrEqual(14);
      }
    }

    // Centered slot 0 has 0deg rotateY
    expect(slots[0].style.transform).toMatch(/rotateY\(0(?:\.0+)?deg\)/);

    // Rendered cover images fill container with object-cover
    const imgs = Array.from(container.querySelectorAll<HTMLImageElement>(".vq-slot img"));
    expect(imgs.length).toBeGreaterThan(0);
    for (const img of imgs) {
      expect(img.className).toContain("w-full");
      expect(img.className).toContain("h-full");
      expect(img.className).toContain("object-cover");
    }
  });
});
