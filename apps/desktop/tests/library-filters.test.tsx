import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { filterAndSortLibraryTracks, type LibraryFilters, type LibraryQueryResult, type Track } from "@udeck/contracts";
import { App } from "../src/App";
import { mockEngine, type PrototypeEngine } from "../src/mockEngine";

const SAMPLE_TRACKS: Track[] = [
  {
    id: "lib-1",
    path: "Music/Caetano/Cafe.opus",
    title: "Café da Manhã",
    artist: "Caetano Veloso",
    album: "Transa",
    track_number: 2,
    disc_number: 1,
    duration_sec: 210,
    bitrate_kbps: 160,
    codec: "opus",
    file_size_bytes: 4_200_000,
    has_cover: true,
    fingerprint: "fp-1",
    is_live: false,
    status: "present",
    created_at: Math.floor(Date.now() / 1000) - 3600,
  },
  {
    id: "lib-2",
    path: "Music/Tom/Agua.m4a",
    title: "Água de Beber",
    artist: "Tom Jobim",
    album: "Wave",
    track_number: 1,
    disc_number: 1,
    duration_sec: 150,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 5_000_000,
    has_cover: true,
    fingerprint: "fp-2",
    is_live: false,
    status: "present",
    created_at: Math.floor(Date.now() / 1000) - 20 * 86400,
  },
  {
    id: "lib-3",
    path: "Music/Tom/Missing.m4a",
    title: "Faixa Ausente",
    artist: "Tom Jobim",
    album: "Wave",
    track_number: 3,
    disc_number: 1,
    duration_sec: 180,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 5_500_000,
    has_cover: true,
    fingerprint: "fp-3",
    is_live: false,
    status: "missing",
    created_at: Math.floor(Date.now() / 1000) - 2 * 86400,
  },
];

function makeLibraryTestEngine(initialTracks: Track[] = SAMPLE_TRACKS) {
  let tracks = [...initialTracks];
  const queryLibrarySpy = vi.fn(
    async (
      filters: Partial<LibraryFilters> = {},
      options: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {}
    ): Promise<LibraryQueryResult> => {
      if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      return filterAndSortLibraryTracks(tracks, filters, {
        cursor: options.cursor,
        limit: options.limit,
      });
    },
  );
  const removeTrackFromIndexSpy = vi.fn(async (trackId: string) => {
    tracks = tracks.filter((t) => t.id !== trackId);
  });

  const engine: PrototypeEngine = {
    ...mockEngine,
    listLibrary: async () => tracks,
    refreshLibrary: async () => tracks,
    queryLibrary: queryLibrarySpy,
    removeTrackFromIndex: removeTrackFromIndexSpy,
  };
  return { engine, queryLibrarySpy, removeTrackFromIndexSpy };
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("Biblioteca filters, sorting, persistence, and stale-request protection", () => {
  it("filters by artist, format, and date, shows removable chips, supports Esc focus return, and resets on Limpar filtros", async () => {
    const { engine } = makeLibraryTestEngine();
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));

    // Missing track excluded by default -> "2 de 2 faixas"
    await screen.findByText("2 de 2 faixas · 6 min");
    expect(screen.getByText("Café da Manhã")).toBeInTheDocument();
    expect(screen.getByText("Água de Beber")).toBeInTheDocument();
    expect(screen.queryByText("Faixa Ausente")).not.toBeInTheDocument();

    // Open filter popover, close with Esc -> returns focus to Filtros button
    const filterBtn = screen.getByRole("button", { name: /Filtros/i });
    fireEvent.click(filterBtn);
    expect(screen.getByRole("dialog", { name: "Filtros da biblioteca" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Filtros da biblioteca" })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(filterBtn);

    // Reopen popover and apply format=opus + artist=Caetano Veloso + added=7 dias
    fireEvent.click(filterBtn);
    const dialog = screen.getByRole("dialog", { name: "Filtros da biblioteca" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Opus/i }));
    fireEvent.click(within(dialog).getByRole("button", { name: "7 dias" }));
    fireEvent.click(within(dialog).getByLabelText(/Caetano Veloso/i));
    fireEvent.click(within(dialog).getByRole("button", { name: "Aplicar" }));

    await screen.findByText("1 de 2 faixas · 3 min");
    expect(filterBtn).toHaveTextContent("Filtros· 3");
    expect(screen.getByText("Café da Manhã")).toBeInTheDocument();
    expect(screen.queryByText("Água de Beber")).not.toBeInTheDocument();

    // Removable active chips
    expect(screen.getByRole("button", { name: "Remover filtro artista Caetano Veloso" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remover filtro formato Opus" })).toBeInTheDocument();

    // Combine with incompatible format -> empty result state with Limpar filtros
    fireEvent.click(filterBtn);
    const dialog2 = screen.getByRole("dialog", { name: "Filtros da biblioteca" });
    fireEvent.click(within(dialog2).getByRole("button", { name: /Opus/i }));
    fireEvent.click(within(dialog2).getByRole("button", { name: /MP3/i }));
    fireEvent.click(within(dialog2).getByRole("button", { name: "Aplicar" }));

    await screen.findByText("Nenhuma faixa com esses filtros.");
    fireEvent.click(screen.getAllByRole("button", { name: "Limpar filtros" })[0]);

    await screen.findByText("2 de 2 faixas · 6 min");
    expect(filterBtn).toHaveTextContent("Filtros");
    expect(filterBtn).not.toHaveTextContent("·");
  });

  it("renders a single sort dropdown (3 toolbar controls) and reorders across all sort options", async () => {
    const { engine } = makeLibraryTestEngine();
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("2 de 2 faixas · 6 min");

    // Standalone sort-direction arrow button must not exist
    expect(screen.queryByRole("button", { name: /Ordem (crescente|decrescente)/i })).not.toBeInTheDocument();

    const sortSelect = screen.getByRole("combobox", { name: "Ordenar por" }) as HTMLSelectElement;
    expect(sortSelect.value).toBe("recent:desc");

    const orderedTitles = () =>
      Array.from(document.querySelectorAll(".library-dense-row strong")).map((el) => el.textContent);

    const cases: Array<[string, string[]]> = [
      ["recent:desc", ["Café da Manhã", "Água de Beber"]],
      ["recent:asc", ["Água de Beber", "Café da Manhã"]],
      ["title:asc", ["Água de Beber", "Café da Manhã"]],
      ["title:desc", ["Café da Manhã", "Água de Beber"]],
      ["artist:asc", ["Café da Manhã", "Água de Beber"]],
      ["artist:desc", ["Água de Beber", "Café da Manhã"]],
      ["duration:desc", ["Café da Manhã", "Água de Beber"]],
      ["duration:asc", ["Água de Beber", "Café da Manhã"]],
    ];

    for (const [value, expected] of cases) {
      fireEvent.change(sortSelect, { target: { value } });
      await waitFor(() => {
        expect(orderedTitles()).toEqual(expected);
      });
    }
  });

  it("ignores stale responses when a newer filter query resolves first", async () => {
    let resolveSlow: ((value: LibraryQueryResult) => void) | undefined;
    let callCount = 0;

    const { engine } = makeLibraryTestEngine();
    engine.queryLibrary = vi.fn(async (filters = {}) => {
      callCount += 1;
      if (callCount === 1) {
        return filterAndSortLibraryTracks(SAMPLE_TRACKS, filters);
      }
      if (callCount === 2) {
        return new Promise<LibraryQueryResult>((resolve) => {
          resolveSlow = resolve;
        });
      }
      return filterAndSortLibraryTracks(SAMPLE_TRACKS, filters);
    });

    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("2 de 2 faixas · 6 min");

    const searchInput = screen.getByRole("searchbox", { name: "Buscar na biblioteca" });
    fireEvent.change(searchInput, { target: { value: "agua" } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 250));
    });
    // Now fire a second query before the slow one resolves
    fireEvent.change(searchInput, { target: { value: "cafe" } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 250));
    });

    await screen.findByText("1 de 2 faixas · 3 min");
    expect(screen.getByText("Café da Manhã")).toBeInTheDocument();

    // Resolve the stale first search ("agua") late -> must be ignored
    await act(async () => {
      resolveSlow?.(filterAndSortLibraryTracks(SAMPLE_TRACKS, { q: "agua" }));
    });

    expect(screen.getByText("Café da Manhã")).toBeInTheDocument();
    expect(screen.queryByText("Água de Beber")).not.toBeInTheDocument();
  });

  it("persists filters across reloads and updates counts after removing a missing track", async () => {
    const { engine, removeTrackFromIndexSpy } = makeLibraryTestEngine();
    const { unmount } = render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("2 de 2 faixas · 6 min");

    // Select status = missing ("Arquivo não encontrado")
    fireEvent.click(screen.getByRole("button", { name: /Filtros/i }));
    const dialog = screen.getByRole("dialog", { name: "Filtros da biblioteca" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Arquivo não encontrado/i }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Aplicar" }));

    await screen.findByText("Faixa Ausente");
    unmount();

    // Remount App (simulating reload) -> persisted filter stays active
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Faixa Ausente");
    expect(screen.getByRole("button", { name: "Remover filtro estado Arquivo não encontrado" })).toBeInTheDocument();

    // Remove missing track via Plan Card -> refetches keeping active filter and updates count
    fireEvent.click(screen.getByRole("button", { name: "Remover do índice" }));
    const planDialog = await screen.findByRole("dialog", { name: "Remover do índice" });
    fireEvent.click(within(planDialog).getByRole("button", { name: "Remover do índice" }));

    await screen.findByText("Nenhuma faixa com esses filtros.");
    await screen.findByText("0 de 2 faixas");
    expect(removeTrackFromIndexSpy).toHaveBeenCalledWith("lib-3");
  });
});
