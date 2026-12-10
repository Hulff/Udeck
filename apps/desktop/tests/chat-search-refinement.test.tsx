import fs from "node:fs";
import path from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchResult } from "@udeck/contracts";
import { App } from "../src/App";
import { mockEngine, type PrototypeEngine } from "../src/mockEngine";

function resultFor(query: string, channel = "Artist Channel"): SearchResult {
  return {
    id: query,
    title: `${query} Official Audio`,
    channel,
    duration_sec: 210,
    url: "https://youtube.com/watch?v=dQw4w9WgXcQ",
    thumbnail_url: "",
    similar_in_library: false,
    similar_track_title: null,
  };
}

function makeSearchEngine() {
  const search = vi.fn(
    async (
      query: string,
      _limit?: number,
      _signal?: AbortSignal,
      _refresh?: boolean,
      _chatId?: string | null,
    ): Promise<SearchResult[]> => [resultFor(query)],
  );
  const engine: PrototypeEngine = { ...mockEngine, search };
  return { engine, search };
}

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, "", "/chat");
});

describe("chat search context and refinement", () => {
  it("passes the pinned artist to engine.search without duplicating an artist typed by the user", async () => {
    const { engine, search } = makeSearchEngine();
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const composer = screen.getByLabelText("Mensagem");
    fireEvent.change(composer, { target: { value: "First Song" } });
    fireEvent.submit(composer.closest("form")!);
    await screen.findByText("First Song Official Audio");

    fireEvent.click(screen.getByRole("button", { name: "Fixar artista" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Remover contexto artista Artist Channel" })).toBeInTheDocument());

    fireEvent.change(composer, { target: { value: "Second Song" } });
    fireEvent.submit(composer.closest("form")!);
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(
      "Second Song Artist Channel",
      3,
      expect.anything(),
      undefined,
      expect.anything(),
    ));

    fireEvent.change(composer, { target: { value: "Artist Channel Third Song" } });
    fireEvent.submit(composer.closest("form")!);
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(
      "Artist Channel Third Song",
      3,
      expect.anything(),
      undefined,
      expect.anything(),
    ));
    expect(search).not.toHaveBeenLastCalledWith(
      "Artist Channel Third Song Artist Channel",
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it("submits a custom suffix and replaces it with later preset or custom refinements", async () => {
    const { engine, search } = makeSearchEngine();
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const composer = screen.getByLabelText("Mensagem");
    fireEvent.change(composer, { target: { value: "Under Pressure" } });
    fireEvent.submit(composer.closest("form")!);
    await screen.findByText("Under Pressure Official Audio");

    const customInput = () => screen.getAllByLabelText("Outro refinamento de busca").at(-1)!;
    fireEvent.change(customInput(), { target: { value: "acústico" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Aplicar refinamento" }).at(-1)!);
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(
      "Under Pressure acústico",
      3,
      expect.anything(),
      true,
      expect.anything(),
    ));
    await screen.findByText("Under Pressure acústico Official Audio");

    fireEvent.click(screen.getAllByRole("button", { name: "lyrics" }).at(-1)!);
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(
      "Under Pressure lyrics",
      3,
      expect.anything(),
      true,
      expect.anything(),
    ));
    await screen.findByText("Under Pressure lyrics Official Audio");

    fireEvent.change(customInput(), { target: { value: "remasterizada" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Aplicar refinamento" }).at(-1)!);
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(
      "Under Pressure remasterizada",
      3,
      expect.anything(),
      true,
      expect.anything(),
    ));
    await screen.findByText("Under Pressure remasterizada Official Audio");

    expect(search.mock.calls.map(([query]) => query)).not.toContain("Under Pressure acústico lyrics");
    expect(search.mock.calls.map(([query]) => query)).not.toContain("Under Pressure lyrics remasterizada");
    expect(screen.getAllByText(/Busca usada:/).at(-1)).toHaveTextContent("Under Pressure remasterizada");
    expect(screen.queryByRole("button", { name: /Confirmar download/i })).not.toBeInTheDocument();
    expect(document.querySelectorAll(".user-bubble")).toHaveLength(4);
  });

  it("keeps extra message padding and a reserved scrollbar gutter with a smaller mobile inset", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../src/styles.css"), "utf8");
    const conversationRule = css.match(/\.conversation\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(conversationRule).toContain("scrollbar-gutter: stable;");
    expect(conversationRule).toContain("padding: 24px 12px;");

    const mobileConversationRule = css.match(/\.conversation\s*\{[^}]*width: calc\(100% - 32px\);[^}]*\}/)?.[0] ?? "";
    expect(mobileConversationRule).toContain("padding: 20px 8px;");
  });
});
