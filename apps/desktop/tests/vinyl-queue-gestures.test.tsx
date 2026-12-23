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
});
