import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App";

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, "", "/chat");
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
});

describe("Chat event log, marked selections, none_of_these, timeline, and ChatContext", () => {
  it("keeps the 3 options visible with the chosen one marked after confirming a download", async () => {
    render(<App initialEngineMode="demo" />);

    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Under Pressure" } });
    fireEvent.submit(input.closest("form")!);

    await screen.findByText("Under Pressure (Remastered)");
    const downloadBtns = screen.getAllByRole("button", { name: /Baixar/i });
    fireEvent.click(downloadBtns[0]);

    const dialog = await screen.findByRole("dialog", { name: "Confirmar download" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirmar download" }));

    const selectedBox = await screen.findByTestId(/^selected-options-/);
    expect(within(selectedBox).getByText("Escolhida")).toBeInTheDocument();
    expect(within(selectedBox).getAllByText("Não escolhida")).toHaveLength(2);
    expect(within(selectedBox).getByText(/Under Pressure \(Remastered\)/)).toBeInTheDocument();
    expect(within(selectedBox).getByText(/Under Pressure \(Live Aid 1985\)/)).toBeInTheDocument();
  });

  it("excludes rejected items on Nenhum destes and supports Fixar artista context chip + Ver atividade timeline across reload", async () => {
    const { unmount } = render(<App initialEngineMode="demo" />);

    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Under Pressure" } });
    fireEvent.submit(input.closest("form")!);

    await screen.findByText("Under Pressure (Remastered)");

    // Click "Fixar artista" on the first result -> chip appears above input
    const pinButtons = screen.getAllByRole("button", { name: "Fixar artista" });
    fireEvent.click(pinButtons[0]);
    const artistChip = await screen.findByRole("button", { name: /Remover contexto artista/i });
    expect(artistChip).toHaveTextContent("Artista: Queen Official");

    // Click "Nenhum destes · tentar ao vivo" -> rejected IDs excluded from next search
    fireEvent.click(screen.getByRole("button", { name: /Nenhum destes/i }));
    await waitFor(() => {
      expect(screen.getByText(/Acoustic Studio/i)).toBeInTheDocument();
    });
    const resultLists = Array.from(document.querySelectorAll(".result-list"));
    const latestTitles = Array.from(resultLists.at(-1)?.querySelectorAll("h3") ?? []).map((el) => el.textContent);
    const originalTitles = Array.from(resultLists[0]?.querySelectorAll("h3") ?? []).map((el) => el.textContent);
    expect(originalTitles.some((t) => t?.includes("Remastered"))).toBe(true);
    expect(latestTitles.some((t) => t?.includes("Remastered"))).toBe(false);

    // Open "Ver atividade" timeline -> shows recorded events
    const activityBtn = screen.getAllByRole("button", { name: /Ver atividade/i })[0];
    fireEvent.click(activityBtn);
    await waitFor(() => {
      expect(screen.getByText(/Contexto atualizado/i)).toBeInTheDocument();
      expect(screen.getByText(/“Nenhum destes”/i)).toBeInTheDocument();
    });

    // Reload at current /chat/:id -> timeline and context chip are restored
    const currentPath = window.location.pathname;
    expect(currentPath).toMatch(/^\/chat\/.+/);
    unmount();

    window.history.replaceState({}, "", currentPath);
    render(<App initialEngineMode="demo" />);

    const restoredChip = await screen.findByRole("button", { name: /Remover contexto artista/i });
    expect(restoredChip).toHaveTextContent("Artista: Queen Official");

    const restoredActivityBtn = (await screen.findAllByRole("button", { name: /Ver atividade/i }))[0];
    fireEvent.click(restoredActivityBtn);
    expect(screen.getByText(/Contexto atualizado/i)).toBeInTheDocument();
  });
});
