import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "../src/components/ai-elements/reasoning";

describe("Reasoning execution call chip", () => {
  it("shows a measured running timer and only reports failure from the real error state", () => {
    vi.useFakeTimers();
    const view = render(
      <Reasoning isStreaming>
        <ReasoningTrigger />
        <ReasoningContent>Summary</ReasoningContent>
      </Reasoning>,
    );

    expect(screen.getByTestId("call-chip")).toHaveAttribute("data-status", "running");
    expect(screen.getByText("Em andamento")).toBeInTheDocument();
    expect(screen.getByTestId("call-chip").querySelector(".call-chip__fill")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("call-chip").querySelectorAll('[aria-live="polite"]')).toHaveLength(1);
    expect(screen.getByTestId("call-chip").querySelector('[aria-live="polite"]')).toHaveTextContent("Ação em andamento");
    act(() => vi.advanceTimersByTime(1300));
    expect(screen.getByTestId("call-chip")).toHaveTextContent("1,3 s");

    view.rerender(
      <Reasoning isStreaming={false} hasError>
        <ReasoningTrigger />
        <ReasoningContent>Summary</ReasoningContent>
      </Reasoning>,
    );
    expect(screen.getByTestId("call-chip")).toHaveAttribute("data-status", "failed");
    expect(screen.getByText("Falhou")).toBeInTheDocument();
    vi.useRealTimers();
  });

  it("shows completion only after streaming ends without an error", () => {
    const view = render(
      <Reasoning isStreaming>
        <ReasoningTrigger />
        <ReasoningContent>Summary</ReasoningContent>
      </Reasoning>,
    );
    view.rerender(
      <Reasoning isStreaming={false}>
        <ReasoningTrigger />
        <ReasoningContent>Summary</ReasoningContent>
      </Reasoning>,
    );
    expect(screen.getByTestId("call-chip")).toHaveAttribute("data-status", "completed");
    expect(screen.getByText("Concluído")).toBeInTheDocument();
  });
});
