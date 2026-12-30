import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VinylQueueShelf } from "../src/components/mobile/player/VinylQueueShelf";
import type { QueueItemInput } from "../src/lib/playbackClock";
import { mockEngine, resetMockPlayback } from "../src/mockEngine";

function make20Tracks(): QueueItemInput[] {
  return Array.from({ length: 20 }, (_, i) => ({
    trackId: `track-${String(i + 1).padStart(2, "0")}`,
    title: `Song ${i + 1}`,
    artist: `Artist ${i + 1}`,
    durationSec: 180,
  }));
}

describe("Bug #7: Shuffle reorders queue in place, restore order, and 600ms disc animation", () => {
  beforeEach(() => {
    resetMockPlayback();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetMockPlayback();
  });

  it("updates engine queue immediately on shuffle and restores original order via Restaurar ordem", async () => {
    const ids = ["t-1", "t-2", "t-3", "t-4", "t-5", "t-6"];

    await mockEngine.play(ids, 1);
    const initialQueue = await mockEngine.getQueue();
    const initialIds = initialQueue.map((q) => q.trackId);

    // Enable random -> queue reorders immediately in place (0..=1 unchanged, 2.. shuffled)
    const st = await mockEngine.setOptions({ random: true });
    expect(st.random).toBe(true);
    expect(st.trackId).toBe(initialIds[1]);

    const shuffledQueue = await mockEngine.getQueue();
    const shuffledIds = shuffledQueue.map((q) => q.trackId);
    expect(shuffledIds.slice(0, 2)).toEqual(initialIds.slice(0, 2));
    expect([...shuffledIds].sort()).toEqual([...initialIds].sort());

    // Restore order via engine
    const restoredState = await (mockEngine as { restoreQueueOrder?: () => Promise<typeof st> }).restoreQueueOrder!();
    expect(restoredState.trackId).toBe(initialIds[1]);
    expect(restoredState.random).toBe(false);
    const restoredQueue = await mockEngine.getQueue();
    expect(restoredQueue.map((q) => q.trackId)).toEqual(initialIds);
  });

  it("plays all 20 tracks through the end across multiple shuffles without skipping or stopping early", async () => {
    const twentyIds = Array.from({ length: 20 }, (_, i) => `t-${String(i + 1).padStart(2, "0")}`);

    await mockEngine.play(twentyIds, 0);
    const q0 = await mockEngine.getQueue();
    const total = q0.length;
    expect(total).toBe(20);

    const played: string[] = [];
    const firstState = await mockEngine.getPlayerState();
    played.push(firstState.trackId!);

    for (let step = 0; step < total - 1; step += 1) {
      if (step === 0 || step === 5 || step === 12) {
        await mockEngine.setOptions({ random: true });
      }
      const nextState = await mockEngine.next();
      expect(nextState.status).toBe("play");
      played.push(nextState.trackId!);
    }

    expect(played.length).toBe(total);
    expect(new Set(played).size).toBe(total);

    // Next past end stops cleanly when repeat is off
    const endState = await mockEngine.next();
    expect(endState.status).toBe("stop");
    expect(endState.trackId).toBeNull();
  });

  it("runs ~600ms disc shuffle animation (150ms gather -> 250ms split -> 200ms distribute), caps at <= 6 visible covers, restarts on re-tap, and renders Restaurar ordem", () => {
    vi.useFakeTimers();
    const queue = make20Tracks();
    const onRestoreOrder = vi.fn();

    const { container, rerender } = render(
      <VinylQueueShelf
        queue={queue}
        curIdx={2}
        isPlaying={true}
        consume={false}
        canRestoreOrder={true}
        shuffleSeq={1}
        onRestoreOrder={onRestoreOrder}
        onTogglePlayPause={vi.fn()}
        onPlayIndex={vi.fn()}
        onToggleConsume={vi.fn()}
        onClearQueue={vi.fn()}
      />,
    );

    const restoreBtn = screen.getByRole("button", { name: /Restaurar ordem/i });
    expect(restoreBtn).toBeInTheDocument();
    fireEvent.click(restoreBtn);
    expect(onRestoreOrder).toHaveBeenCalledTimes(1);

    // Phase 1: gather (0..150ms)
    const shelf = container.querySelector(".mp-queue-shelf");
    expect(shelf).toHaveAttribute("data-shuffle-phase", "gather");
    const animatedSlots = container.querySelectorAll('[data-shuffle-animated="true"]');
    expect(animatedSlots.length).toBeGreaterThan(0);
    expect(animatedSlots.length).toBeLessThanOrEqual(6);

    // Phase 2: split (150..400ms)
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(shelf).toHaveAttribute("data-shuffle-phase", "split");

    // Re-tap mid-animation restarts from gather
    rerender(
      <VinylQueueShelf
        queue={queue}
        curIdx={2}
        isPlaying={true}
        consume={false}
        canRestoreOrder={true}
        shuffleSeq={2}
        onRestoreOrder={onRestoreOrder}
        onTogglePlayPause={vi.fn()}
        onPlayIndex={vi.fn()}
        onToggleConsume={vi.fn()}
        onClearQueue={vi.fn()}
      />,
    );
    expect(shelf).toHaveAttribute("data-shuffle-phase", "gather");

    // Advance through gather (150ms) -> split (250ms) -> distribute (200ms) -> idle
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(shelf).toHaveAttribute("data-shuffle-phase", "split");

    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(shelf).toHaveAttribute("data-shuffle-phase", "distribute");

    act(() => {
      vi.advanceTimersByTime(210);
    });
    expect(shelf).toHaveAttribute("data-shuffle-phase", "idle");
  });

  it("uses fade-only animation when prefers-reduced-motion: reduce is active", () => {
    vi.useFakeTimers();
    const matchMediaMock = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("prefers-reduced-motion: reduce"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    vi.stubGlobal("matchMedia", matchMediaMock);

    const queue = make20Tracks();
    const { container } = render(
      <VinylQueueShelf
        queue={queue}
        curIdx={0}
        isPlaying={false}
        consume={false}
        canRestoreOrder={true}
        shuffleSeq={1}
        onRestoreOrder={vi.fn()}
        onTogglePlayPause={vi.fn()}
        onPlayIndex={vi.fn()}
        onToggleConsume={vi.fn()}
        onClearQueue={vi.fn()}
      />,
    );

    const shelf = container.querySelector(".mp-queue-shelf");
    expect(shelf).toHaveAttribute("data-shuffle-phase", "fade");
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(shelf).toHaveAttribute("data-shuffle-phase", "idle");
  });
});
