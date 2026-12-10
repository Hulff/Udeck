import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IntentMode, IntentProposal, SearchResult } from "@udeck/contracts";
import { App } from "../src/App";
import { mockEngine, type PrototypeEngine } from "../src/mockEngine";

function makeSearchResult(id: string, title: string, channel = "Band"): SearchResult {
  return {
    id,
    title,
    channel,
    duration_sec: 210,
    url: `https://youtube.com/watch?v=${id}`,
    thumbnail_url: "",
    similar_in_library: false,
    similar_track_title: null,
  };
}

function makeChatTestEngine(overrides: Partial<PrototypeEngine> = {}) {
  const searchSpy = vi.fn(
    async (query: string, _limit?: number, _signal?: AbortSignal, _refresh?: boolean): Promise<SearchResult[]> => [
      makeSearchResult(query, `${query} Official Audio`, query),
    ],
  );
  const parseIntentSpy = vi.fn(
    async (
      input: { text: string; mode?: IntentMode | null; has_active_plan?: boolean },
      signal?: AbortSignal,
    ): Promise<IntentProposal> => mockEngine.parseIntent(input, signal),
  );

  const engine: PrototypeEngine = {
    ...mockEngine,
    search: searchSpy,
    parseIntent: parseIntentSpy,
    ...overrides,
  };

  return { engine, searchSpy, parseIntentSpy };
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("Scrollable multi-turn chat history, concurrency safety, persistence, and modes", () => {
  it("keeps rejected candidate cards intact and appends the refined search turn", async () => {
    const { engine, searchSpy } = makeChatTestEngine();
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    const input = screen.getByLabelText("Mensagem") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Original Song" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByText("Original Song Official Audio")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /Nenhum destes/i }));
    await waitFor(() => expect(searchSpy).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getAllByText("Original Song Official Audio")).toHaveLength(2));
    expect(screen.getAllByText("Original Song Official Audio")).toHaveLength(2);
    expect(Array.from(document.querySelectorAll(".user-bubble")).map((node) => node.textContent)).toEqual([
      "Original Song",
      "Original Song",
    ]);
    expect(document.querySelectorAll(".user-bubble")).toHaveLength(2);
  });

  it("appends 3 messages in order, separates draft from history, keeps home screen only at length 0, and enforces IME + double submit", async () => {
    let resolveDelayed!: (items: SearchResult[]) => void;
    const delayedSearch = vi.fn(
      (query: string): Promise<SearchResult[]> => {
        if (query === "Second Song") {
          return new Promise<SearchResult[]>((resolve) => {
            resolveDelayed = resolve;
          });
        }
        return Promise.resolve([makeSearchResult(query, `${query} Live`)]);
      },
    );

    const { engine } = makeChatTestEngine({ search: delayedSearch });
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    // Home screen visible initially (messages.length === 0)
    expect(screen.getByText("O que vamos ouvir?")).toBeInTheDocument();

    const input = screen.getByLabelText("Mensagem") as HTMLInputElement;

    // Empty / whitespace-only submit ignored
    fireEvent.change(input, { target: { value: "    " } });
    fireEvent.submit(input.closest("form")!);
    expect(screen.getByText("O que vamos ouvir?")).toBeInTheDocument();
    expect(delayedSearch).not.toHaveBeenCalled();

    // IME composition Enter is ignored
    fireEvent.change(input, { target: { value: "First Song" } });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 229 });
    expect(delayedSearch).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);

    // Send turn 1
    fireEvent.submit(input.closest("form")!);
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(screen.queryByText("O que vamos ouvir?")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("First Song Live")).toBeInTheDocument());

    // Send turn 2 and immediately double-submit the same prompt within 250ms -> duplicate blocked
    fireEvent.change(input, { target: { value: "Second Song" } });
    fireEvent.submit(input.closest("form")!);
    expect(input.value).toBe("");
    fireEvent.change(input, { target: { value: "Second Song" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => expect(delayedSearch).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveDelayed([makeSearchResult("sec", "Second Song Live")]);
    });
    await waitFor(() => expect(screen.getByText("Second Song Live")).toBeInTheDocument());

    // Send turn 3
    fireEvent.change(input, { target: { value: "Third Song" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByText("Third Song Live")).toBeInTheDocument());

    // Editing draft never mutates sent bubbles or brings back home screen
    fireEvent.change(input, { target: { value: "" } });
    expect(screen.queryByText("O que vamos ouvir?")).not.toBeInTheDocument();

    const log = screen.getByTestId("chat-message-list");
    const bubbles = Array.from(log.querySelectorAll(".user-bubble")).map((b) => b.textContent);
    expect(bubbles).toEqual(["First Song", "Second Song", "Third Song"]);
  });

  it("binds query results strictly by requestId, drops late out-of-order responses, and shows gibberish empty state with override", async () => {
    let resolveSlow!: (items: SearchResult[]) => void;
    const raceSearch = vi.fn((query: string): Promise<SearchResult[]> => {
      if (query === "Slow Song") {
        return new Promise((resolve) => {
          resolveSlow = resolve;
        });
      }
      if (query === "afokaos") {
        return Promise.resolve([
          makeSearchResult("unrelated-1", "Random Meditation Rain 10h", "Ambient"),
          makeSearchResult("unrelated-2", "Unrelated Chill Beat", "Beats"),
        ]);
      }
      return Promise.resolve([makeSearchResult(query, `${query} Track`, query)]);
    });

    const { engine } = makeChatTestEngine({ search: raceSearch });
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    const input = screen.getByLabelText("Mensagem") as HTMLInputElement;

    // 1. Gibberish relevance filter ("afokaos")
    fireEvent.change(input, { target: { value: "afokaos" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() =>
      expect(
        screen.getByText("Não encontrei nada para “afokaos”. Confira a grafia ou tente outro termo."),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByText("Random Meditation Rain 10h")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();

    // "Mostrar mesmo assim" reveals filtered-out results
    fireEvent.click(screen.getByRole("button", { name: "Mostrar mesmo assim" }));
    expect(screen.getByText("Random Meditation Rain 10h")).toBeInTheDocument();

    // 2. Distinct query -> bound only to that turn
    fireEvent.change(input, { target: { value: "Under Pressure" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByText("Under Pressure Track")).toBeInTheDocument());

    // 3. Out-of-order late response: Slow Song starts, then Fast Song supersedes it
    fireEvent.change(input, { target: { value: "Slow Song" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByText(/Buscando “Slow Song”/)).toBeInTheDocument());

    fireEvent.change(input, { target: { value: "Fast Song" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByText("Fast Song Track")).toBeInTheDocument());

    // Resolve Slow Song late -> dropped because Slow Song was aborted/superseded by Fast Song
    await act(async () => {
      resolveSlow([makeSearchResult("slow", "Slow Song Studio", "Slow Band")]);
    });
    expect(screen.getByText("Fast Song Track")).toBeInTheDocument();
    expect(screen.getByText("Busca anterior · “Slow Song”")).toBeInTheDocument();
    expect(screen.queryByText("Slow Song Studio")).not.toBeInTheDocument();
  });

  it("drops late search response if turn was aborted/superseded and normalizes command words", async () => {
    let resolveFirst!: (items: SearchResult[]) => void;
    let firstSignal: AbortSignal | undefined;
    const controlledSearch = vi.fn(
      (query: string, _limit?: number, signal?: AbortSignal): Promise<SearchResult[]> => {
        if (query === "First Track") {
          firstSignal = signal;
          return new Promise((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve([makeSearchResult("second", "Second Track Audio", "Second")]);
      },
    );

    const { engine } = makeChatTestEngine({ search: controlledSearch });
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    const input = screen.getByLabelText("Mensagem") as HTMLInputElement;

    fireEvent.change(input, { target: { value: "First Track" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(controlledSearch).toHaveBeenCalledTimes(1));

    // Reset via Nova conversa while turn 1 is still pending -> aborts First Track's requestId
    fireEvent.click(screen.getByRole("button", { name: "Nova conversa" }));
    expect(firstSignal?.aborted).toBe(true);

    // Late resolution of aborted First Track must NEVER inject results into the new conversation
    await act(async () => {
      resolveFirst([makeSearchResult("late", "First Track Late Ghost", "Ghost")]);
    });
    expect(screen.getByText("O que vamos ouvir?")).toBeInTheDocument();
    expect(screen.queryByText("First Track Late Ghost")).not.toBeInTheDocument();

    // Command prefix stripped cleanly in normalized query
    fireEvent.change(input, { target: { value: "quero baixar Second Track" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByText("Second Track Audio")).toBeInTheDocument());
    expect(screen.getByText(/1 resultado para “Second Track”/)).toBeInTheDocument();

    // Command words only -> asks what to search without invoking search
    const callsBefore = controlledSearch.mock.calls.length;
    fireEvent.change(input, { target: { value: "quero baixar" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() =>
      expect(screen.getByText("O que você quer buscar? Digite o nome da música, álbum ou artista.")).toBeInTheDocument(),
    );
    expect(controlledSearch).toHaveBeenCalledTimes(callsBefore);
  });

  it("collapses older turns with 'Abrir de novo', tracks smart auto-scroll <= 80px, and shows 'Ir para o fim'", async () => {
    const { engine } = makeChatTestEngine();
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    const input = screen.getByLabelText("Mensagem") as HTMLInputElement;

    fireEvent.change(input, { target: { value: "Alpha" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByText("Alpha Official Audio")).toBeInTheDocument());

    const log = screen.getByTestId("chat-message-list");
    let currentScrollTop = 1000;
    Object.defineProperty(log, "scrollHeight", { configurable: true, get: () => 1400 });
    Object.defineProperty(log, "clientHeight", { configurable: true, get: () => 400 });
    Object.defineProperty(log, "scrollTop", {
      configurable: true,
      get: () => currentScrollTop,
      set: (v: number) => {
        currentScrollTop = v;
      },
    });

    // User scrolls far up (> 80px from bottom)
    currentScrollTop = 200;
    fireEvent.scroll(log);
    expect(screen.getByTestId("scroll-to-bottom")).toBeInTheDocument();

    // Send Beta -> Beta arrives while user is scrolled up -> preserve scrollTop and show unread dot
    fireEvent.change(input, { target: { value: "Beta" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByText("Beta Official Audio")).toBeInTheDocument());

    expect(currentScrollTop).toBe(200);
    expect(screen.getByTestId("unread-dot")).toBeInTheDocument();

    // Click "Ir para o fim" -> jumps to bottom
    fireEvent.click(screen.getByTestId("scroll-to-bottom"));
    expect(currentScrollTop).toBe(1400);

    // Alpha was collapsed with "Abrir de novo" -> clicking restores Alpha results and collapses Beta
    fireEvent.click(screen.getByRole("button", { name: "Abrir de novo" }));
    await waitFor(() => expect(screen.getByText("Alpha Official Audio")).toBeInTheDocument());
    expect(screen.queryByText("Beta Official Audio")).not.toBeInTheDocument();
  });

  it("propagates mode to parseIntent, shows user-bubble mode label, handles unimplemented modes, and restores/clears persisted threads", async () => {
    let resolveStuck!: (items: SearchResult[]) => void;
    const stuckSearch = vi.fn(
      (query: string): Promise<SearchResult[]> => {
        if (query === "Interrupted") {
          return new Promise((resolve) => {
            resolveStuck = resolve;
          });
        }
        return Promise.resolve([makeSearchResult("k", `${query} Track`, query)]);
      },
    );

    const { engine, parseIntentSpy, searchSpy } = makeChatTestEngine({ search: stuckSearch });

    // Mount with Últimas disabled in implementedModes to verify explicit unavailable message
    const firstRender = render(
      <App initialEngineMode="demo" engineOverride={engine} implementedModes={["track", "album"]} />,
    );

    const input = screen.getByLabelText("Mensagem") as HTMLInputElement;

    // 1. Mode Últimas unavailable -> explicit error, does NOT run track search
    fireEvent.click(screen.getByRole("button", { name: "Últimas" }));
    fireEvent.change(input, { target: { value: "Polyphia" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => expect(screen.getByText("Modo Últimas ainda não está disponível")).toBeInTheDocument());
    expect(searchSpy).not.toHaveBeenCalled();

    // User bubble displays mode badge
    expect(screen.getAllByText("Últimas", { selector: ".user-bubble-mode" }).length).toBeGreaterThan(0);

    // 2. Mode Álbum reaches parseIntent with mode === "album"
    fireEvent.click(screen.getByRole("button", { name: "Álbum" }));
    fireEvent.change(input, { target: { value: "BE NOT AFRAID" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() =>
      expect(parseIntentSpy).toHaveBeenCalledWith(
        expect.objectContaining({ text: "BE NOT AFRAID", mode: "album" }),
        expect.any(AbortSignal),
      ),
    );

    // 3. Send Interrupted track query that stays pending across reload
    fireEvent.click(screen.getByRole("button", { name: "Música" }));
    fireEvent.change(input, { target: { value: "Interrupted" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() =>
      expect(stuckSearch).toHaveBeenCalledWith("Interrupted", 3, expect.any(AbortSignal), undefined, expect.anything()),
    );

    // Simulate reload (unmount + remount) -> pending turn becomes expired with "Buscar de novo"
    firstRender.unmount();
    resolveStuck([]);

    render(<App initialEngineMode="demo" engineOverride={engine} />);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Buscar de novo" }).length).toBeGreaterThanOrEqual(1));
    expect(screen.queryByText("O que vamos ouvir?")).not.toBeInTheDocument();

    // Clean up with Settings -> "Limpar conversa" confirmation Plan Card
    fireEvent.click(screen.getByRole("button", { name: /Configurações/ }));
    const clearBtn = await screen.findByRole("button", { name: "Limpar conversa" });
    await waitFor(() => expect(clearBtn).toBeEnabled());
    fireEvent.click(clearBtn);

    const confirmClearDialog = await screen.findByRole("dialog", { name: "Confirmar limpeza da conversa" });
    fireEvent.click(within(confirmClearDialog).getByRole("button", { name: "Limpar conversa" }));

    await waitFor(() => expect(screen.getByText("O que vamos ouvir?")).toBeInTheDocument());
  });
});
