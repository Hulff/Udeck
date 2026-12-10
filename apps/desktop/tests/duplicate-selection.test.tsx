import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DuplicateGroup } from "@udeck/contracts";
import { App } from "../src/App";
import { mockEngine, type PrototypeEngine } from "../src/mockEngine";

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = "#duplicates";
});

describe("Duplicate review selection", () => {
  it("keeps candidate selection independent per group and reviews the selected group plan", async () => {
    const [sample] = await mockEngine.listDuplicates();
    const groups: DuplicateGroup[] = [
      { ...sample, group_id: "group-one" },
      {
        ...sample,
        group_id: "group-two",
        copies: sample.copies.map((copy) => ({ ...copy, title: "Second Group Song" })),
      },
    ];
    const planDuplicatesApply = vi.fn(async (groupId: string) => ({
      plan_id: `plan-${groupId}`,
      kind: "duplicates_apply" as const,
      title: "Mover para .trash",
      items: [groupId],
      expires_at: "2099-01-01T00:00:00Z",
    }));
    const applyDuplicatesPlan = vi.fn(mockEngine.applyDuplicatesPlan.bind(mockEngine));
    const engine: PrototypeEngine = {
      ...mockEngine,
      listDuplicates: vi.fn(async () => groups),
      planDuplicatesApply,
      applyDuplicatesPlan,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);
    await waitFor(() => expect(screen.getAllByText("Second Group Song — Fleetwood Mac")).toHaveLength(2));

    const checkboxes = screen.getAllByRole("checkbox", { name: /Mover a cópia candidata para \.trash/i });
    const reviewButtons = screen.getAllByRole("button", { name: "Revisar plano" });
    expect(checkboxes).toHaveLength(2);
    expect(reviewButtons).toHaveLength(2);
    expect(checkboxes[0]).toBeChecked();
    expect(checkboxes[1]).toBeChecked();

    fireEvent.click(checkboxes[0]);
    expect(checkboxes[0]).not.toBeChecked();
    expect(checkboxes[1]).toBeChecked();
    expect(reviewButtons[0]).toBeDisabled();
    expect(reviewButtons[1]).toBeEnabled();

    fireEvent.click(reviewButtons[1]);
    await waitFor(() => expect(planDuplicatesApply).toHaveBeenCalledWith("group-two", expect.any(Array)));
    expect(screen.getByRole("button", { name: "Confirmar plano" })).toBeInTheDocument();
    expect(applyDuplicatesPlan).not.toHaveBeenCalled();
  });
});
