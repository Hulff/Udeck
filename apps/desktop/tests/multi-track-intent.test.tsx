import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { mockEngine, resetMockDownloads, type PrototypeEngine } from "../src/mockEngine";

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, "", "/chat");
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
  resetMockDownloads();
});

describe("Phase 13: Multi-track intent parsing and selectable batch plan card", () => {
  it("renders selectable Plan Card for multi-track input, starts nothing before Confirmar, and enqueues selected batch on confirm", async () => {
    const planSpy = vi.fn(mockEngine.planTrackBatch!.bind(mockEngine));
    const confirmSpy = vi.fn(mockEngine.confirmTrackBatch!.bind(mockEngine));
    const startDownloadSpy = vi.fn(mockEngine.startDownload.bind(mockEngine));

    const engine: PrototypeEngine = {
      ...mockEngine,
      planTrackBatch: planSpy,
      confirmTrackBatch: confirmSpy,
      startDownload: startDownloadSpy,
    };

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

    const input = screen.getByLabelText("Mensagem") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "near death jbomb and mark of the beast" } });
    fireEvent.submit(input.closest("form")!);

    const planCard = await screen.findByTestId("track-batch-plan-card");
    expect(planSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        queries: ["near death jbomb", "mark of the beast"],
      }),
    );

    expect(within(planCard).getByText("near death jbomb")).toBeInTheDocument();
    expect(within(planCard).getByText("mark of the beast")).toBeInTheDocument();
    const checkboxes = within(planCard).getAllByRole("checkbox") as HTMLInputElement[];
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes.every((cb) => cb.checked)).toBe(true);

    // Nothing downloaded before explicit confirmation
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(startDownloadSpy).not.toHaveBeenCalled();

    // Uncheck first track, verify count updates, then recheck
    fireEvent.click(checkboxes[0]);
    expect(checkboxes[0].checked).toBe(false);
    expect(within(planCard).getByText(/1 de 2 faixas selecionadas/i)).toBeInTheDocument();
    fireEvent.click(checkboxes[0]);
    expect(checkboxes[0].checked).toBe(true);

    // Confirm starts the batch
    fireEvent.click(within(planCard).getByRole("button", { name: "Confirmar" }));

    await waitFor(() => {
      expect(confirmSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          selected_positions: [1, 2],
        }),
      );
    });

    await waitFor(() => {
      expect(screen.queryByTestId("track-batch-plan-card")).not.toBeInTheDocument();
    });

    const rail = await screen.findByTestId("downloads-rail");
    expect(within(rail).getByTestId("downloads-count")).toHaveTextContent("1 item");
  });

  it("does not open a multi-track plan card for protected phrases like 'guns and roses sweet child o mine'", async () => {
    const planSpy = vi.fn(mockEngine.planTrackBatch!.bind(mockEngine));
    const searchSpy = vi.fn(mockEngine.search.bind(mockEngine));

    const engine: PrototypeEngine = {
      ...mockEngine,
      planTrackBatch: planSpy,
      search: searchSpy,
    };

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

    const input = screen.getByLabelText("Mensagem") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "guns and roses sweet child o mine" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalledWith(
        "guns and roses sweet child o mine",
        3,
        expect.anything(),
        undefined,
        expect.anything(),
      );
    });
    expect(planSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId("track-batch-plan-card")).not.toBeInTheDocument();
  });

  it("infers shared artist on Plan Card, shows inference notice, and rewrites all items when applying a different artist", async () => {
    const planSpy = vi.fn(mockEngine.planTrackBatch!.bind(mockEngine));
    const confirmSpy = vi.fn(mockEngine.confirmTrackBatch!.bind(mockEngine));
    const startDownloadSpy = vi.fn(mockEngine.startDownload.bind(mockEngine));

    const engine: PrototypeEngine = {
      ...mockEngine,
      planTrackBatch: planSpy,
      confirmTrackBatch: confirmSpy,
      startDownload: startDownloadSpy,
    };

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

    const input = screen.getByLabelText("Mensagem") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "7 minutoz luffy e zoro e sanji" } });
    fireEvent.submit(input.closest("form")!);

    const planCard = await screen.findByTestId("track-batch-plan-card");
    expect(planSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        queries: ["7 minutoz - luffy", "7 minutoz - zoro", "7 minutoz - sanji"],
      }),
    );

    expect(within(planCard).getAllByText("7 minutoz")).toHaveLength(3);
    expect(within(planCard).getByText("luffy")).toBeInTheDocument();
    expect(within(planCard).getByText("zoro")).toBeInTheDocument();
    expect(within(planCard).getByText("sanji")).toBeInTheDocument();

    const artistField = within(planCard).getByLabelText("Artista para todas") as HTMLInputElement;
    expect(artistField.value).toBe("7 minutoz");
    expect(within(planCard).getByText("Artista inferido · confira antes de confirmar")).toBeInTheDocument();

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(startDownloadSpy).not.toHaveBeenCalled();

    fireEvent.change(artistField, { target: { value: "Tauz" } });
    fireEvent.click(within(planCard).getByRole("button", { name: "Aplicar" }));

    await waitFor(() => {
      expect(planSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          queries: ["Tauz - luffy", "Tauz - zoro", "Tauz - sanji"],
        }),
      );
    });

    await waitFor(() => {
      expect(within(planCard).getAllByText("Tauz")).toHaveLength(3);
    });
    expect(within(planCard).queryByText("7 minutoz")).not.toBeInTheDocument();
    expect(within(planCard).queryByText("Artista inferido · confira antes de confirmar")).not.toBeInTheDocument();

    // Still nothing downloaded before Confirmar
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(startDownloadSpy).not.toHaveBeenCalled();
  });
});
