import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VinylQueueShelf } from "../src/components/mobile/player/VinylQueueShelf";
import type { QueueItemInput } from "../src/lib/playbackClock";

const SLOT_W = 68;
const RAIL_W = 204; // padding-inline: calc(50% - 34px) => 68px left padding

function makeQueue(count: number): QueueItemInput[] {
  return Array.from({ length: count }, (_, i) => ({
    trackId: `t-${i}`,
    title: `Track ${i}`,
    artist: `Artist ${i}`,
    durationSec: 180 + i * 10,
  }));
}

/**
 * Simulates real browser layout for `.vq-rail` (padding-inline: calc(50% - 34px))
 * and its inner `position: relative` track wrapper, where `slot.offsetLeft` is
 * relative to the inner wrapper (`idx * SLOT_W`), NOT `railRect.left`.
 */
function mockBrowserShelfLayout(container: HTMLElement, queueLength: number, scrollLeft = 0) {
  const rail = container.querySelector(".vq-rail") as HTMLDivElement;
  const inner = rail.firstElementChild as HTMLDivElement;
  const paddingLeft = RAIL_W / 2 - SLOT_W / 2; // 68px

  Object.defineProperty(rail, "clientWidth", { configurable: true, value: RAIL_W });
  rail.scrollLeft = scrollLeft;
  rail.getBoundingClientRect = () =>
    ({
      left: 0,
      right: RAIL_W,
      top: 100,
      bottom: 200,
      width: RAIL_W,
      height: 100,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    }) as DOMRect;

  const innerLeft = paddingLeft - scrollLeft;
  inner.getBoundingClientRect = () =>
    ({
      left: innerLeft,
      right: innerLeft + queueLength * SLOT_W,
      top: 134,
      bottom: 202,
      width: queueLength * SLOT_W,
      height: 68,
      x: innerLeft,
      y: 134,
      toJSON: () => ({}),
    }) as DOMRect;

  const slots = Array.from(container.querySelectorAll<HTMLDivElement>(".vq-slot"));
  slots.forEach((slot) => {
    const label = slot.getAttribute("aria-label") ?? "";
    const match = label.match(/^(\d+)\./);
    const idx = match ? Number(match[1]) - 1 : 0;
    Object.defineProperty(slot, "offsetWidth", { configurable: true, value: SLOT_W });
    Object.defineProperty(slot, "offsetLeft", { configurable: true, value: idx * SLOT_W });
    slot.getBoundingClientRect = () =>
      ({
        left: innerLeft + idx * SLOT_W,
        right: innerLeft + (idx + 1) * SLOT_W,
        top: 134,
        bottom: 202,
        width: SLOT_W,
        height: 68,
        x: innerLeft + idx * SLOT_W,
        y: 134,
        toJSON: () => ({}),
      }) as DOMRect;
  });

  const centerOf = (idx: number) => innerLeft + idx * SLOT_W + SLOT_W / 2;
  return { rail, inner, centerOf };
}

function dragSlot(
  slot: HTMLElement,
  fromX: number,
  toX: number,
  pointerId = 1,
) {
  fireEvent.pointerDown(slot, {
    pointerId,
    pointerType: "touch",
    button: 0,
    clientX: fromX,
    clientY: 168,
  });
  act(() => {
    vi.advanceTimersByTime(260);
  });
  fireEvent.pointerMove(slot, {
    pointerId,
    pointerType: "touch",
    clientX: toX,
    clientY: 168,
  });
  fireEvent.pointerUp(slot, {
    pointerId,
    pointerType: "touch",
    clientX: toX,
    clientY: 168,
  });
}

describe("Mobile queue drag-and-drop destination index", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("moves an item UP (index 3 -> index 1) to the exact dropped position", () => {
    vi.useFakeTimers();
    const queue = makeQueue(5);
    const onMoveQueueItem = vi.fn();

    const { container } = render(
      <VinylQueueShelf
        queue={queue}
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

    const { centerOf } = mockBrowserShelfLayout(container, queue.length, 0);
    const slot3 = screen.getByRole("button", { name: "4. Track 3 — Artist 3" });

    dragSlot(slot3, centerOf(3), centerOf(1), 10);

    expect(onMoveQueueItem).toHaveBeenCalledTimes(1);
    expect(onMoveQueueItem).toHaveBeenCalledWith(3, 1);
  });

  it("moves an item DOWN (index 1 -> index 3) to the exact dropped position", () => {
    vi.useFakeTimers();
    const queue = makeQueue(5);
    const onMoveQueueItem = vi.fn();

    const { container } = render(
      <VinylQueueShelf
        queue={queue}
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

    const { centerOf } = mockBrowserShelfLayout(container, queue.length, 0);
    const slot1 = screen.getByRole("button", { name: "2. Track 1 — Artist 1" });

    dragSlot(slot1, centerOf(1), centerOf(3), 11);

    expect(onMoveQueueItem).toHaveBeenCalledTimes(1);
    expect(onMoveQueueItem).toHaveBeenCalledWith(1, 3);
  });

  it("moves an item to the FIRST position (index 2 -> 0)", () => {
    vi.useFakeTimers();
    const queue = makeQueue(5);
    const onMoveQueueItem = vi.fn();

    const { container } = render(
      <VinylQueueShelf
        queue={queue}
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

    const { centerOf } = mockBrowserShelfLayout(container, queue.length, 0);
    const slot2 = screen.getByRole("button", { name: "3. Track 2 — Artist 2" });

    dragSlot(slot2, centerOf(2), centerOf(0), 12);

    expect(onMoveQueueItem).toHaveBeenCalledTimes(1);
    expect(onMoveQueueItem).toHaveBeenCalledWith(2, 0);
  });

  it("moves an item to the LAST position (index 1 -> length - 1)", () => {
    vi.useFakeTimers();
    const queue = makeQueue(5);
    const onMoveQueueItem = vi.fn();

    const { container } = render(
      <VinylQueueShelf
        queue={queue}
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

    const { centerOf } = mockBrowserShelfLayout(container, queue.length, 0);
    const slot1 = screen.getByRole("button", { name: "2. Track 1 — Artist 1" });

    dragSlot(slot1, centerOf(1), centerOf(queue.length - 1), 13);

    expect(onMoveQueueItem).toHaveBeenCalledTimes(1);
    expect(onMoveQueueItem).toHaveBeenCalledWith(1, queue.length - 1);
  });

  it("resolves exact drop index with non-zero curIdx and scrolled rail offset", () => {
    vi.useFakeTimers();
    const queue = makeQueue(6);
    const onMoveQueueItem = vi.fn();

    const { container } = render(
      <VinylQueueShelf
        queue={queue}
        curIdx={2}
        isPlaying={true}
        consume={false}
        onTogglePlayPause={vi.fn()}
        onPlayIndex={vi.fn()}
        onToggleConsume={vi.fn()}
        onClearQueue={vi.fn()}
        onMoveQueueItem={onMoveQueueItem}
        onRemoveQueueItem={vi.fn()}
      />,
    );

    // Scrolled so index 2 is centered in the rail
    const { centerOf } = mockBrowserShelfLayout(container, queue.length, 2 * SLOT_W);
    const slot4 = screen.getByRole("button", { name: "5. Track 4 — Artist 4" });

    // Drag index 4 up to index 2 (currently playing track)
    dragSlot(slot4, centerOf(4), centerOf(2), 14);

    expect(onMoveQueueItem).toHaveBeenCalledTimes(1);
    expect(onMoveQueueItem).toHaveBeenCalledWith(4, 2);
  });
});
