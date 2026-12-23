import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { normalizeScorePercent, formatScorePercent } from "../src/lib/score";
import { ClearableInput } from "../src/components/ui/ClearableInput";
import { PlayerPod } from "../src/components/mobile/PlayerPod";

describe("normalizeScorePercent & formatScorePercent", () => {
  it("normalizes 0-100 and 0-1 scores without multiplying 100 twice", () => {
    expect(normalizeScorePercent(100)).toBe(100);
    expect(normalizeScorePercent(1429)).toBe(100);
    expect(normalizeScorePercent(0.85)).toBe(85);
    expect(normalizeScorePercent(1)).toBe(100);
    expect(normalizeScorePercent(0)).toBe(0);
    expect(normalizeScorePercent(-5)).toBe(0);
    expect(normalizeScorePercent(null)).toBeNull();
    expect(normalizeScorePercent(undefined)).toBeNull();
    expect(normalizeScorePercent(Number.NaN)).toBeNull();

    expect(formatScorePercent(100)).toBe("100%");
    expect(formatScorePercent(0.72)).toBe("72%");
    expect(formatScorePercent(null)).toBeNull();
  });
});

describe("ClearableInput", () => {
  it("hides clear button when empty, clears in 1 tap when non-empty, and refocuses input", () => {
    const onChange = vi.fn();
    const onClear = vi.fn();
    const { rerender } = render(
      <ClearableInput
        value=""
        onChange={onChange}
        onClear={onClear}
        placeholder="Filtrar artistas"
        ariaLabel="Filtrar artistas"
      />,
    );

    expect(screen.queryByRole("button", { name: /limpar/i })).toBeNull();

    rerender(
      <ClearableInput
        value="Polyphia"
        onChange={onChange}
        onClear={onClear}
        placeholder="Filtrar artistas"
        ariaLabel="Filtrar artistas"
      />,
    );

    const clearBtn = screen.getByRole("button", { name: /limpar/i });
    const input = screen.getByLabelText("Filtrar artistas") as HTMLInputElement;
    fireEvent.click(clearBtn);
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(input);
  });

  it("supports number and search types", () => {
    const onChange = vi.fn();
    render(
      <ClearableInput
        type="number"
        value="2018"
        onChange={onChange}
        ariaLabel="Ano mínimo"
      />,
    );
    const input = screen.getByLabelText("Ano mínimo") as HTMLInputElement;
    expect(input.type).toBe("number");
    fireEvent.click(screen.getByRole("button", { name: /limpar/i }));
    expect(onChange).toHaveBeenCalledWith("");
  });
});

describe("PlayerPod disc overlay click-through prevention", () => {
  it("absorbs synthetic click on tap without leaking to underlying elements, and ignores pointercancel", () => {
    const onExpand = vi.fn();
    const underSpy = vi.fn();

    render(
      <div onClick={underSpy}>
        <PlayerPod
          title="Track A"
          artist="Artist A"
          isPlaying={true}
          queueCount={3}
          onTogglePlayPause={vi.fn()}
          onPrev={vi.fn()}
          onNext={vi.fn()}
          onExpand={onExpand}
          onOpenQueue={vi.fn()}
        />
      </div>,
    );

    const bubble = screen.getByTestId("pod-bubble");

    // Cancelled pointer gesture must NOT trigger onExpand
    fireEvent.pointerDown(bubble, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerCancel(bubble);
    expect(onExpand).not.toHaveBeenCalled();

    // Real tap: pointerdown -> pointerup -> click must expand ONCE and NOT bubble to parent
    fireEvent.pointerDown(bubble, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(bubble, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.click(bubble);
    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(underSpy).not.toHaveBeenCalled();
  });
});
