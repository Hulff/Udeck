import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppEntranceSplash } from "../src/components/AppEntranceSplash";
import { useAppEntrance } from "../src/hooks/useAppEntrance";

describe("App Entrance Motion (U-Wave Pulse -> Handoff)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    window.sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it("completes fast boot (booting -> handoff -> done) and unmounts splash from DOM", () => {
    const { result } = renderHook(({ ready }) => useAppEntrance(ready, { forceAnimate: true }), {
      initialProps: { ready: true },
    });

    expect(result.current.phase).toBe("booting");
    expect(result.current.isReadyClass).toBe(false);
    expect(result.current.staggerActive).toBe(true);

    const { rerender } = render(
      <AppEntranceSplash phase={result.current.phase} statusLabel={result.current.statusLabel} />,
    );
    expect(screen.getByTestId("app-entrance-splash")).toHaveAttribute("data-phase", "booting");

    // Advance 800ms -> still booting (artificial delay keeps animation visible)
    act(() => {
      vi.advanceTimersByTime(800);
    });
    expect(result.current.phase).toBe("booting");
    expect(result.current.isReadyClass).toBe(false);
    expect(result.current.staggerActive).toBe(true);

    // Advance past MIN_BOOT_MS (1450ms total) -> enters handoff
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(result.current.phase).toBe("handoff");
    expect(result.current.isReadyClass).toBe(true);

    rerender(
      <AppEntranceSplash phase={result.current.phase} statusLabel={result.current.statusLabel} />,
    );
    expect(screen.getByTestId("app-entrance-splash")).toHaveAttribute("data-phase", "handoff");

    // Advance past HANDOFF_DURATION_MS (420ms) -> done and unmounted, but staggerActive stays true until STAGGER_SETTLE_MS (850ms)
    act(() => {
      vi.advanceTimersByTime(440);
    });
    expect(result.current.phase).toBe("done");
    expect(result.current.staggerActive).toBe(true);

    // Advance past STAGGER_SETTLE_MS (850ms) -> staggerActive clears
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(result.current.staggerActive).toBe(false);

    rerender(
      <AppEntranceSplash phase={result.current.phase} statusLabel={result.current.statusLabel} />,
    );
    expect(screen.queryByTestId("app-entrance-splash")).not.toBeInTheDocument();
  });

  it("enters waiting pulse when app is not ready after 1480ms and hands off as soon as ready", () => {
    const { result, rerender: rerenderHook } = renderHook(
      ({ ready }) => useAppEntrance(ready, { forceAnimate: true }),
      { initialProps: { ready: false } },
    );

    expect(result.current.phase).toBe("booting");

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current.phase).toBe("waiting");
    expect(result.current.statusLabel).toContain("Sincronizando");

    rerenderHook({ ready: true });
    expect(result.current.phase).toBe("handoff");
    expect(result.current.isReadyClass).toBe(true);

    act(() => {
      vi.advanceTimersByTime(440);
    });
    expect(result.current.phase).toBe("done");
  });

  it("skips booting/waiting and list stagger on warm start via sessionStorage", () => {
    window.sessionStorage.setItem("udeck:booted", "1");
    const { result } = renderHook(() => useAppEntrance(true, { forceAnimate: true }));

    expect(result.current.phase).toBe("handoff");
    expect(result.current.isReadyClass).toBe(true);
    expect(result.current.staggerActive).toBe(false);

    act(() => {
      vi.advanceTimersByTime(440);
    });
    expect(result.current.phase).toBe("done");
    expect(result.current.staggerActive).toBe(false);
  });

  it("uses short reduced-motion handoff when prefers-reduced-motion is active", () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const { result } = renderHook(() => useAppEntrance(true, { forceAnimate: true }));
    expect(result.current.phase).toBe("handoff");

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(result.current.phase).toBe("done");
  });
});
