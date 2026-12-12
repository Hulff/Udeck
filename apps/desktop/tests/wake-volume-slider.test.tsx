import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WakeSlider, WakeVolumeSlider } from "../src/components/WakeVolumeSlider";

describe("WakeVolumeSlider", () => {
  it("keeps a native accessible range and forwards its controlled value changes", () => {
    const onChange = vi.fn();
    render(<WakeVolumeSlider value={38} onChange={onChange} ariaLabel="Volume" className="w-full" />);

    const slider = screen.getByRole("slider", { name: "Volume" });
    expect(slider).toHaveAttribute("type", "range");
    expect(slider).toHaveAttribute("min", "0");
    expect(slider).toHaveAttribute("max", "100");
    expect(slider).toHaveValue("38");
    expect(slider).toHaveClass("wake-volume__input");
    expect(document.querySelectorAll(".wake-volume__bar")).toHaveLength(32);

    fireEvent.change(slider, { target: { value: "62" } });
    expect(onChange).toHaveBeenCalledWith(62);
  });

  it("supports track-time ranges and denser seek wakes without changing the native range semantics", () => {
    const onRangeChange = vi.fn();
    render(<WakeSlider value={42} min={0} max={240} step={1} kind="seek" onRangeChange={onRangeChange} ariaLabel="Progresso da faixa" className="w-full" />);
    const slider = screen.getByRole("slider", { name: "Progresso da faixa" });
    expect(slider).toHaveAttribute("min", "0");
    expect(slider).toHaveAttribute("max", "240");
    expect(slider).toHaveValue("42");
    expect(document.querySelectorAll(".wake-volume__bar")).toHaveLength(36);
    expect(slider).toHaveClass("wake-volume__input");

    fireEvent.change(slider, { target: { value: "75" } });
    expect(onRangeChange).toHaveBeenCalledOnce();
    expect(onRangeChange.mock.calls[0][0].target).toBe(slider);
    // Native range semantics retain keyboard operation and exact seconds.
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(slider).toHaveAttribute("step", "1");
  });
});
