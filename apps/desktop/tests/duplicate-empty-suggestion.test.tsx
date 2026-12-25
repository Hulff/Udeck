import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DuplicateGroup } from "@udeck/contracts";
import { App } from "../src/App";
import { mockEngine, type PrototypeEngine } from "../src/mockEngine";

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = "#duplicates";
});

describe("Duplicate empty suggested_trash_indices (F-08)", () => {
  it("honors empty suggested_trash_indices without falling back to non-winner copies", async () => {
    const [sample] = await mockEngine.listDuplicates();
    const groups: DuplicateGroup[] = [
      {
        ...sample,
        group_id: "group-empty-suggestion",
        suggested_trash_indices: [],
      },
    ];
    const planDuplicatesApply = vi.fn(async (groupId: string) => ({
      plan_id: `plan-${groupId}`,
      kind: "duplicates_apply" as const,
      title: "Mover para .trash",
      items: [groupId],
      expires_at: "2099-01-01T00:00:00Z",
    }));
    const engine: PrototypeEngine = {
      ...mockEngine,
      listDuplicates: vi.fn(async () => groups),
      planDuplicatesApply,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);
    await waitFor(
      () => expect(screen.getByText(/Nenhuma ação segura recomendada/i)).toBeInTheDocument(),
      { timeout: 5000 },
    );

    const reviewButton = screen.getByRole("button", { name: "Revisar plano" });
    expect(reviewButton).toBeDisabled();
    fireEvent.click(reviewButton);
    expect(planDuplicatesApply).not.toHaveBeenCalled();
  });
});
