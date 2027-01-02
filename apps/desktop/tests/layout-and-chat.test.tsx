import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AlbumTrackItem, DownloadJob, IntentEngineMode, ModelStatus, SearchResult } from "@udeck/contracts";
import { App } from "../src/App";
import { INTENT_EXPLANATION_LANGUAGE_STORAGE_KEY, intentExplanationLanguage } from "../src/lib/intentSummary";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "../src/components/ai-elements/reasoning";
import { Source, Sources, SourcesContent, SourcesTrigger } from "../src/components/ai-elements/sources";
import { mockEngine, type PrototypeEngine } from "../src/mockEngine";

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes("1100px") ? width >= 1100 : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  window.dispatchEvent(new Event("resize"));
}

function makeTwelveTrackAlbumJobs(batchId = "batch-12", overrides: Partial<DownloadJob>[] = []): DownloadJob[] {
  return Array.from({ length: 12 }, (_, idx) => {
    const num = idx + 1;
    return {
      job_id: `job-${num}`,
      query: `Polyphia - Track ${num}`,
      source_url: `https://yt/${num}`,
      format: "m4a",
      status: num <= 2 ? "done" : num === 3 ? "downloading" : "queued",
      progress_pct: num <= 2 ? 100 : num === 3 ? 45 : 0,
      progress: num <= 2 ? 100 : num === 3 ? 45 : 0,
      album_batch_id: batchId,
      album_title: "BE NOT AFRAID",
      album_artist: "Polyphia",
      track_number: num,
      disc_number: 1,
      year: 2026,
      output_path: "",
      error_message: null,
      created_at: 1_700_000_000 + num,
      ...(overrides[idx] ?? {}),
    };
  });
}

function makeTestEngine(
  initialJobs: DownloadJob[] = [],
  modelStatusOverrides: Partial<ModelStatus> = {},
): {
  engine: PrototypeEngine;
  emitJob: (job: DownloadJob) => void;
  cancelBatchSpy: ReturnType<typeof vi.fn>;
  retryBatchSpy: ReturnType<typeof vi.fn>;
  searchSpy: ReturnType<typeof vi.fn>;
  confirmAlbumSpy: ReturnType<typeof vi.fn>;
  setIntentModeSpy: ReturnType<typeof vi.fn>;
  setLlmIntentEnabledSpy: ReturnType<typeof vi.fn>;
} {
  let listener: ((job: DownloadJob) => void) | null = null;
  let currentJobs = [...initialJobs];
  let currentModelStatus: ModelStatus = {
    installed: false,
    loaded: false,
    model_name: "Qwen3 0.6B",
    gguf_size_mb: 378.3,
    ram_guard_multiplier: 2,
    required_free_ram_mb: 757,
    free_ram_mb: 4096,
    can_load: true,
    target_ctx: 1024,
    download_progress_pct: null,
    intent_llm_enabled: true,
    intent_mode: "hybrid",
    llama_server_available: true,
    server_running: false,
    download_state: "idle",
    download_error: null,
    ...modelStatusOverrides,
  };

  const twelveTracks: AlbumTrackItem[] = Array.from({ length: 12 }, (_, i) => ({
    position: i + 1,
    track_number: i + 1,
    disc: 1,
    title: `Track ${i + 1}`,
    artist: "Polyphia",
    duration_ms: 190_000,
    is_bonus: false,
    is_extra: false,
  }));

  const cancelBatchSpy = vi.fn(async (batchId: string) =>
    currentJobs.map((j) => (j.album_batch_id === batchId ? { ...j, status: "canceled" as const } : j)),
  );
  const retryBatchSpy = vi.fn(async (batchId: string) =>
    currentJobs
      .filter((j) => j.album_batch_id === batchId && j.status === "error")
      .map((j) => ({ ...j, status: "queued" as const, error_message: null })),
  );
  const searchSpy = vi.fn(async (query: string) => [
    {
      id: `res-${query}`,
      title: `${query} Official Audio`,
      channel: "Artist Official",
      duration_sec: 210,
      url: `https://yt/${encodeURIComponent(query)}`,
      thumbnail_url: null,
      similar_in_library: false,
      similar_track_title: null,
    },
  ]);
  const setIntentModeSpy = vi.fn(async (mode: IntentEngineMode) => {
    currentModelStatus = {
      ...currentModelStatus,
      intent_mode: mode,
      intent_llm_enabled: mode !== "quick",
    };
    return { ...currentModelStatus };
  });
  const setLlmIntentEnabledSpy = vi.fn(async (enabled: boolean) => {
    const mode: IntentEngineMode = enabled ? "hybrid" : "quick";
    currentModelStatus = {
      ...currentModelStatus,
      intent_mode: mode,
      intent_llm_enabled: enabled,
    };
    return { ...currentModelStatus };
  });
  const confirmAlbumSpy = vi.fn(async () => {
    const jobs = makeTwelveTrackAlbumJobs("batch-be-not-afraid");
    currentJobs = jobs;
    return {
      album_batch_id: "batch-be-not-afraid",
      album_title: "BE NOT AFRAID",
      artist: "Polyphia",
      total_tracks: 12,
      jobs,
    };
  });

  const engine: PrototypeEngine = {
    ...mockEngine,
    subscribeDownloads(onEvent) {
      listener = onEvent;
      for (const job of currentJobs) onEvent(job);
      return () => {
        listener = null;
      };
    },
    search: searchSpy,
    cancelBatch: cancelBatchSpy,
    retryBatch: retryBatchSpy,
    confirmAlbum: confirmAlbumSpy,
    async getModelStatus() {
      return { ...currentModelStatus };
    },
    setIntentMode: setIntentModeSpy,
    setLlmIntentEnabled: setLlmIntentEnabledSpy,
    async searchAlbums(album, artist) {
      return {
        query: { album, artist: artist ?? null },
        candidates: [
          {
            id: "rg-poly",
            title: "BE NOT AFRAID",
            artist: "Polyphia",
            year: 2026,
            first_release_date: "2026-10-23",
            primary_type: "Album",
            secondary_types: [],
            score: 100,
            title_similarity: 100,
          },
        ],
        other_candidates: [],
        artists: ["Polyphia"],
        can_auto_pick: true,
        cached: false,
      };
    },
    async getAlbumTracks(rgId) {
      return {
        release_group_id: rgId,
        release_id: "rel-poly",
        title: "BE NOT AFRAID",
        artist: "Polyphia",
        year: 2026,
        primary_type: "Album",
        secondary_types: [],
        editions: [
          {
            release_id: "rel-poly",
            title: "BE NOT AFRAID",
            status: "Official",
            date: "2026-10-23",
            year: 2026,
            country: "US",
            disambiguation: "",
            edition_label: "Padrão",
            is_standard: true,
          },
        ],
        tracks: twelveTracks,
        total_duration_ms: 12 * 190_000,
        cached: false,
      };
    },
    async planAlbum(input) {
      return {
        plan_id: "plan-be-not-afraid",
        expires_at: "2099-01-01T00:00:00Z",
        release_group_id: (input.release_group_id as string) ?? "rg-poly",
        release_id: (input.release_id as string) ?? "rel-poly",
        title: "BE NOT AFRAID",
        artist: "Polyphia",
        year: 2026,
        allow_live: false,
        audio_format: "m4a",
        tracks: twelveTracks.map((t) => ({ ...t, in_library: false, selected: true })),
        selected_count: 12,
        total_count: 12,
        selected_duration_ms: 12 * 190_000,
      };
    },
  };

  return {
    engine,
    emitJob: (job) => listener?.(job),
    cancelBatchSpy,
    retryBatchSpy,
    searchSpy,
    confirmAlbumSpy,
    setIntentModeSpy,
    setLlmIntentEnabledSpy,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  setViewportWidth(1280);
});

describe("Desktop two-column layout, top-level counts, batch controls, and chat reset", () => {
  it("hides right Downloads column when empty at 1280x800, removes top banner, and shows rail when a download appears", async () => {
    const { engine, emitJob } = makeTestEngine([]);
    const { container } = render(<App initialEngineMode="demo" engineOverride={engine} />);

    // No top connection banner in main area
    expect(container.querySelector(".connection-panel")).not.toBeInTheDocument();
    // Right rail hidden when there are no downloads
    expect(screen.queryByTestId("downloads-rail")).not.toBeInTheDocument();
    expect(screen.getByText("O que vamos ouvir?")).toBeInTheDocument();

    // First download appears -> right rail mounts without showing any top banner
    act(() => {
      emitJob({
        job_id: "single-1",
        query: "Queen - Under Pressure",
        source_url: "https://yt/1",
        format: "m4a",
        status: "downloading",
        progress_pct: 50,
        progress: 50,
        output_path: "",
        error_message: null,
        created_at: 1_700_000_000,
      });
    });

    const rail = await screen.findByTestId("downloads-rail");
    expect(rail).toBeInTheDocument();
    expect(within(rail).getByTestId("downloads-count")).toHaveTextContent("1 item");
    // Independent scroll containers lock outer shell without max-height clipping
    expect(rail.className).toContain("downloads-rail");
    expect(container.querySelector(".workspace-main")).toBeInTheDocument();
  });

  it("collapses Downloads into a drawer under 1100px (900px) with sidebar badge + composer trigger", () => {
    setViewportWidth(900);
    const { engine } = makeTestEngine(makeTwelveTrackAlbumJobs("batch-900"));
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    // Right rail is not rendered below 1100px
    expect(screen.queryByTestId("downloads-rail")).not.toBeInTheDocument();

    const sidebarItem = screen.getByTestId("sidebar-downloads-item");
    expect(sidebarItem).toHaveTextContent("Downloads");
    expect(sidebarItem).toHaveTextContent("1");
    expect(within(sidebarItem).getByLabelText("Downloads em andamento")).toBeInTheDocument();

    const composerTrigger = screen.getByTestId("composer-downloads-trigger");
    expect(composerTrigger).toHaveTextContent("1");
    fireEvent.click(composerTrigger);

    const drawer = screen.getByRole("dialog", { name: "Fila de downloads" });
    expect(drawer).toBeInTheDocument();
    expect(within(drawer).getByTestId("downloads-count")).toHaveTextContent("1 item");

    fireEvent.click(within(drawer).getByLabelText("Fechar downloads"));
    expect(screen.queryByRole("dialog", { name: "Fila de downloads" })).not.toBeInTheDocument();
  });

  it("counts top-level items (batch=1 + single=1 => 2 itens), orders batch tracks 1..12, hides retry without errors, and confirms before Canceling batch", async () => {
    const batchJobs = makeTwelveTrackAlbumJobs("batch-a");
    // Shuffle arrival order in initial list to verify 1..12 sorting
    const shuffled = [...batchJobs].reverse();
    const singleJob: DownloadJob = {
      job_id: "single-2",
      query: "Single Song",
      source_url: "https://yt/single",
      format: "m4a",
      status: "done",
      progress_pct: 100,
      progress: 100,
      output_path: "",
      error_message: null,
      created_at: 1_700_000_500,
    };

    const { engine, emitJob, cancelBatchSpy } = makeTestEngine([...shuffled, singleJob]);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const rail = screen.getByTestId("downloads-rail");
    expect(within(rail).getByTestId("downloads-count")).toHaveTextContent("2 itens");
    expect(within(rail).getByTestId("batch-counters-batch-a")).toHaveTextContent("Concluídas: 2/12");
    expect(within(rail).getByTestId("batch-counters-batch-a")).toHaveTextContent("Em andamento: 1");
    expect(within(rail).getByTestId("batch-counters-batch-a")).toHaveTextContent("Na fila: 9");
    // Repetir falhas MUST NOT render when there are no failures
    expect(within(rail).queryByText(/Repetir falhas/)).not.toBeInTheDocument();

    // Expand batch and verify tracks are ordered 1..12
    fireEvent.click(within(rail).getByRole("button", { name: "Alternar faixas de BE NOT AFRAID" }));
    const titles = within(rail)
      .getAllByText(/^Track \d+$/)
      .map((el) => el.textContent);
    expect(titles).toEqual(Array.from({ length: 12 }, (_, i) => `Track ${i + 1}`));

    // Clicking "Cancelar lote" opens confirmation Plan Card before invoking cancelBatch
    fireEvent.click(within(rail).getByRole("button", { name: "Cancelar lote" }));
    expect(cancelBatchSpy).not.toHaveBeenCalled();
    const confirmDialog = screen.getByRole("dialog", { name: "Confirmar cancelamento do lote" });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Confirmar cancelamento" }));
    await waitFor(() => expect(cancelBatchSpy).toHaveBeenCalledWith("batch-a"));

    // Emitting one failed job shows short error reason in read-only Downloads panel (no Repetir falhas / Apagar)
    emitJob({ ...batchJobs[3], status: "error", error_message: "Falha de rede" });
    await waitFor(() => {
      expect(within(rail).getByText("Falha de rede")).toBeInTheDocument();
    });
    expect(within(rail).queryByRole("button", { name: /Repetir falhas/i })).not.toBeInTheDocument();
    expect(within(rail).queryByRole("button", { name: /^Apagar/i })).not.toBeInTheDocument();
  });

  it("clears draft immediately on send, keeps focus, resets unpinned mode chip, does not mutate previous bubble on draft edit, and collapses previous results in-thread", async () => {
    const { engine, searchSpy } = makeTestEngine([]);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const input = screen.getByLabelText("Mensagem") as HTMLInputElement;
    // Select unpinned "Música" chip, type query, submit
    const musicChip = screen.getByRole("button", { name: "Música" });
    fireEvent.click(musicChip);
    expect(musicChip).toHaveAttribute("aria-pressed", "true");

    fireEvent.change(input, { target: { value: "Under Pressure" } });
    fireEvent.submit(input.closest("form")!);

    // Draft clears immediately, focus remains on input, mode chip resets
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(musicChip).toHaveAttribute("aria-pressed", "false");

    await waitFor(() => expect(screen.getByText("Under Pressure Official Audio")).toBeInTheDocument());
    expect(screen.getByText("Under Pressure", { selector: ".user-bubble" })).toBeInTheDocument();

    // Typing a new draft MUST NOT mutate the submitted .user-bubble
    fireEvent.change(input, { target: { value: "Master of Puppets" } });
    expect(screen.getByText("Under Pressure", { selector: ".user-bubble" })).toBeInTheDocument();
    expect(screen.queryByText("Master of Puppets", { selector: ".user-bubble" })).not.toBeInTheDocument();

    // Pin mode chip, send new prompt -> previous unconfirmed results collapse in-thread & mode stays pinned
    fireEvent.click(musicChip);
    fireEvent.click(screen.getByRole("button", { name: "Fixar modo" }));
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => expect(screen.getByText("Master of Puppets Official Audio")).toBeInTheDocument());
    expect(screen.queryByText("Under Pressure Official Audio")).not.toBeInTheDocument();
    expect(screen.getByText(/1 resultado para “Under Pressure”/)).toBeInTheDocument();
    expect(musicChip).toHaveAttribute("aria-pressed", "true");
    expect(searchSpy).toHaveBeenCalledTimes(2);

    // "Nova conversa" archives thread to Histórico and restores home screen
    fireEvent.click(screen.getByRole("button", { name: "Nova conversa" }));
    expect(screen.getByText("O que vamos ouvir?")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Histórico/ }));
    await waitFor(() => expect(screen.getByTestId("archived-threads-history")).toBeInTheDocument());
    expect(within(screen.getByTestId("archived-threads-history")).getByText(/Under Pressure/)).toBeInTheDocument();
  });

  it("confirms 12-track batch, collapses exchange in-thread while right rail keeps updating, and resets on Nova conversa", async () => {
    const { engine, confirmAlbumSpy } = makeTestEngine([]);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    // Send album request -> opens AlbumPlanCard -> Confirmar
    const input = screen.getByLabelText("Mensagem");
    fireEvent.click(screen.getByRole("button", { name: "Álbum" }));
    fireEvent.change(input, { target: { value: "Be Not Afraid Polyphia" } });
    fireEvent.submit(input.closest("form")!);

    const albumDialog = await screen.findByRole("dialog", { name: "BE NOT AFRAID" });
    fireEvent.click(within(albumDialog).getByRole("button", { name: "Confirmar" }));

    await waitFor(() => expect(confirmAlbumSpy).toHaveBeenCalled());
    // Turn collapses in-thread to one-line summary while right column shows batch (1 item)
    await waitFor(() => expect(screen.getByText("Baixando BE NOT AFRAID · 12 faixas")).toBeInTheDocument());
    expect(screen.queryByText("O que vamos ouvir?")).not.toBeInTheDocument();

    const rail = screen.getByTestId("downloads-rail");
    expect(within(rail).getByTestId("downloads-count")).toHaveTextContent("1 item");
    expect(within(rail).getByText("BE NOT AFRAID")).toBeInTheDocument();

    // Another search runs cleanly without hiding right column, then Cancelar collapses to "Plano cancelado"
    fireEvent.click(await screen.findByRole("button", { name: "Be Not Afraid Polyphia" }));
    const resumedInput = await screen.findByLabelText("Mensagem");
    fireEvent.click(screen.getByRole("button", { name: "Música" }));
    fireEvent.change(resumedInput, { target: { value: "Another Song" } });
    fireEvent.submit(resumedInput.closest("form")!);
    const downloadBtn = await screen.findByRole("button", { name: "Baixar" });
    fireEvent.click(downloadBtn);

    const planDialog = await screen.findByRole("dialog", { name: "Confirmar download" });
    fireEvent.click(within(planDialog).getByText("Cancelar"));
    expect(screen.getByText("Plano cancelado")).toBeInTheDocument();
    expect(screen.getByText("Baixando BE NOT AFRAID · 12 faixas")).toBeInTheDocument();
    expect(screen.getByTestId("downloads-rail")).toBeInTheDocument();

    // "Nova conversa" clears active thread, draft, mode chip and returns to home screen keeping downloads visible
    fireEvent.click(screen.getByRole("button", { name: "Música" }));
    const currentInput = screen.getByLabelText("Mensagem");
    fireEvent.change(currentInput, { target: { value: "rascunho" } });
    fireEvent.click(screen.getByRole("button", { name: "Nova conversa" }));
    expect((currentInput as HTMLInputElement).value).toBe("");
    expect(screen.getByText("O que vamos ouvir?")).toBeInTheDocument();
    expect(screen.queryByText("Baixando BE NOT AFRAID · 12 faixas")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Música" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("downloads-rail")).toBeInTheDocument();
  });

  it("lets the user choose a MusicBrainz release edition before confirming the album download", async () => {
    const { engine, confirmAlbumSpy } = makeTestEngine([]);
    const getAlbumTracks = engine.getAlbumTracks.bind(engine);
    const getAlbumTracksSpy = vi.spyOn(engine, "getAlbumTracks").mockImplementation(async (rgId, releaseId, refresh, signal) => {
      const result = await getAlbumTracks(rgId, releaseId, refresh, signal);
      const standardEdition = result.editions[0];
      return {
        ...result,
        release_id: releaseId ?? result.release_id,
        editions: [
          standardEdition,
          {
            ...standardEdition,
            release_id: "rel-jp",
            date: "2026-10-24",
            country: "JP",
            edition_label: "Edição japonesa",
            is_standard: false,
          },
        ],
      };
    });
    const planAlbumSpy = vi.spyOn(engine, "planAlbum");
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const input = screen.getByLabelText("Mensagem");
    fireEvent.click(screen.getByRole("button", { name: "Álbum" }));
    fireEvent.change(input, { target: { value: "Be Not Afraid Polyphia" } });
    fireEvent.submit(input.closest("form")!);

    const dialog = await screen.findByRole("dialog", { name: "BE NOT AFRAID" });
    const edition = within(dialog).getByLabelText("Edição do álbum") as HTMLSelectElement;
    expect(edition.options).toHaveLength(2);
    fireEvent.change(edition, { target: { value: "rel-jp" } });

    await waitFor(() => {
      expect(getAlbumTracksSpy).toHaveBeenLastCalledWith("rg-poly", "rel-jp", false, undefined);
      expect(planAlbumSpy).toHaveBeenLastCalledWith(expect.objectContaining({ release_id: "rel-jp" }));
    });
    expect(confirmAlbumSpy).not.toHaveBeenCalled();
    expect(within(dialog).getByLabelText("Edição do álbum")).toHaveValue("rel-jp");
  });

  it("switches 3-way intent mode (Quick / Hybrid / LLM) in composer footer in demo mode with 44px hit targets and aria-pressed", async () => {
    const { engine, setIntentModeSpy } = makeTestEngine([], {
      intent_llm_enabled: false,
      intent_mode: "quick",
    });
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const group = await screen.findByTestId("intent-mode-toggle");
    expect(group).toHaveAttribute("role", "group");
    expect(group).toHaveAttribute("aria-label", "Modo de interpretação");

    const quickBtn = screen.getByTestId("intent-mode-quick");
    const hybridBtn = screen.getByTestId("intent-mode-hybrid");
    const llmBtn = screen.getByTestId("intent-mode-llm");

    for (const btn of [quickBtn, hybridBtn, llmBtn]) {
      expect(btn.className).toContain("min-h-[44px]");
    }
    expect(quickBtn).toHaveAttribute("aria-pressed", "true");
    expect(hybridBtn).toHaveAttribute("aria-pressed", "false");
    expect(llmBtn).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(hybridBtn);
    await waitFor(() => expect(setIntentModeSpy).toHaveBeenCalledWith("hybrid"));
    await waitFor(() => expect(hybridBtn).toHaveAttribute("aria-pressed", "true"));
    expect(quickBtn).toHaveAttribute("aria-pressed", "false");
    expect(llmBtn).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(llmBtn);
    await waitFor(() => expect(setIntentModeSpy).toHaveBeenCalledWith("llm"));
    await waitFor(() => expect(llmBtn).toHaveAttribute("aria-pressed", "true"));
    expect(quickBtn).toHaveAttribute("aria-pressed", "false");
    expect(hybridBtn).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(quickBtn);
    await waitFor(() => expect(setIntentModeSpy).toHaveBeenCalledWith("quick"));
    await waitFor(() => expect(quickBtn).toHaveAttribute("aria-pressed", "true"));
    expect(hybridBtn).toHaveAttribute("aria-pressed", "false");
    expect(llmBtn).toHaveAttribute("aria-pressed", "false");
  });

  it("switches 3-way intent mode in Settings 'Modo de conversa' card and updates subtitle and API hint dynamically", async () => {
    const { engine, setIntentModeSpy } = makeTestEngine([], {
      installed: true,
      llama_server_available: true,
      can_load: true,
      intent_llm_enabled: false,
      intent_mode: "quick",
    });
    const { container } = render(<App initialEngineMode="api" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Configurações" }));

    const group = await screen.findByTestId("settings-intent-mode-toggle");
    await screen.findByText("Pronto");
    expect(group).toHaveAttribute("role", "group");
    expect(group).toHaveAttribute("aria-label", "Modo de interpretação");

    const quickBtn = screen.getByTestId("settings-intent-mode-quick");
    const hybridBtn = screen.getByTestId("settings-intent-mode-hybrid");
    const llmBtn = screen.getByTestId("settings-intent-mode-llm");

    for (const btn of [quickBtn, hybridBtn, llmBtn]) {
      expect(btn.className).toContain("min-h-[44px]");
    }
    expect(quickBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Modo Quick ativo (busca direta das 5 primeiras faixas no YouTube).")).toBeInTheDocument();

    fireEvent.click(hybridBtn);
    await waitFor(() => expect(setIntentModeSpy).toHaveBeenCalledWith("hybrid"));
    await waitFor(() => expect(hybridBtn).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByText("Modo Hybrid ativo (regras + modelo local para pedidos complexos).")).toBeInTheDocument();

    fireEvent.click(llmBtn);
    await waitFor(() => expect(setIntentModeSpy).toHaveBeenCalledWith("llm"));
    await waitFor(() => expect(llmBtn).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByText("Modo LLM ativo (interpretação prioritária pelo modelo local).")).toBeInTheDocument();

    fireEvent.click(quickBtn);
    await waitFor(() => expect(setIntentModeSpy).toHaveBeenCalledWith("quick"));
    await waitFor(() => expect(quickBtn).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByText("Modo Quick ativo (busca direta das 5 primeiras faixas no YouTube).")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Nova conversa" }));
    expect(container.querySelector(".mock-hint")?.textContent).toBe("API local · Quick");

    fireEvent.click(await screen.findByTestId("intent-mode-hybrid"));
    await waitFor(() => expect(container.querySelector(".mock-hint")?.textContent).toBe("API local · Hybrid"));

    fireEvent.click(screen.getByTestId("intent-mode-llm"));
    await waitFor(() => expect(container.querySelector(".mock-hint")?.textContent).toBe("API local · LLM"));

    fireEvent.click(screen.getByTestId("intent-mode-quick"));
    await waitFor(() => expect(container.querySelector(".mock-hint")?.textContent).toBe("API local · Quick"));
  });

  it("persists the explicit PT/EN explanation language choice across app reloads", async () => {
    const { engine } = makeTestEngine([]);
    const parseIntentSpy = vi.fn(engine.parseIntent.bind(engine));
    engine.parseIntent = parseIntentSpy;
    const firstMount = render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Configurações" }));

    const languageSelect = await screen.findByRole("combobox", { name: "Idioma das explicações de intenção" });
    expect(languageSelect).toHaveValue(intentExplanationLanguage(navigator.languages?.[0] ?? navigator.language));
    fireEvent.change(languageSelect, { target: { value: "en" } });
    expect(window.localStorage.getItem(INTENT_EXPLANATION_LANGUAGE_STORAGE_KEY)).toBe("en");
    firstMount.unmount();

    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Configurações" }));
    expect(await screen.findByRole("combobox", { name: "Idioma das explicações de intenção" })).toHaveValue("en");
    fireEvent.click(screen.getByRole("button", { name: "Nova conversa" }));
    const composer = screen.getByLabelText("Mensagem");
    fireEvent.change(composer, { target: { value: "Adele Hello" } });
    fireEvent.submit(composer.closest("form")!);
    await waitFor(() =>
      expect(parseIntentSpy).toHaveBeenCalledWith(expect.objectContaining({ language: "en" }), expect.anything()),
    );
  });

  it("keeps Quick pressed and shows a friendly notice when clicking Hybrid or LLM in API mode with model uninstalled", async () => {
    const { engine, setIntentModeSpy } = makeTestEngine([], {
      installed: false,
      intent_llm_enabled: false,
      intent_mode: "quick",
    });
    render(<App initialEngineMode="api" engineOverride={engine} />);

    const quickBtn = await screen.findByTestId("intent-mode-quick");
    const hybridBtn = screen.getByTestId("intent-mode-hybrid");
    const llmBtn = screen.getByTestId("intent-mode-llm");
    await waitFor(() => expect(quickBtn).toHaveAttribute("aria-pressed", "true"));

    fireEvent.click(hybridBtn);
    expect(setIntentModeSpy).not.toHaveBeenCalled();
    expect(quickBtn).toHaveAttribute("aria-pressed", "true");
    expect(hybridBtn).toHaveAttribute("aria-pressed", "false");
    expect(await screen.findByText("Modo Quick ativo (modelo local indisponível)")).toBeInTheDocument();
    expect(
      screen.getByText(/Abra Configurações e clique em "Baixar modelo" para ativar o modo Hybrid/),
    ).toBeInTheDocument();

    fireEvent.click(llmBtn);
    expect(setIntentModeSpy).not.toHaveBeenCalled();
    expect(quickBtn).toHaveAttribute("aria-pressed", "true");
    expect(llmBtn).toHaveAttribute("aria-pressed", "false");
    expect(
      await screen.findByText(/Abra Configurações e clique em "Baixar modelo" para ativar o modo LLM/),
    ).toBeInTheDocument();
  });

  it("renders interactive clarification choice card with 44px option buttons without searching until an option is clicked", async () => {
    const { engine, searchSpy } = makeTestEngine([]);
    const planTrackBatchSpy = vi.fn(async ({ queries }: { queries: string[] }) => ({
      plan_id: "batch-clarify-1",
      title: `${queries.length} músicas`,
      audio_format: "m4a" as const,
      items: queries.map((q, idx) => ({
        position: idx + 1,
        query: q,
        title: q,
        artist: "Linkin Park",
        duration_sec: 200,
        source_url: `https://yt/clarify-${idx + 1}`,
        in_library: false,
        selected: true,
      })),
    }));
    const parseIntentSpy = vi.fn(async () => ({
      intent: "other" as const,
      slots: {
        track: null,
        tracks: null,
        artist: "Linkin Park",
        album: null,
        kind: null,
        count: null,
        include: null,
        exclude: null,
        range: null,
      },
      source: "llm" as const,
      mode: null,
      inferred_slots: [],
      needs_choice: [],
      clarification: "Você quer baixar uma música específica ou duas faixas separadas?",
      clarification_options: [
        {
          id: "single_track",
          label: "Uma música: Numb / Encore",
          intent: "search_track" as const,
          query: "Linkin Park Numb Encore",
          tracks: null,
          artist: "Linkin Park",
          album: null,
        },
        {
          id: "multiple_tracks",
          label: "Duas faixas: Numb e Encore",
          intent: "download_tracks" as const,
          query: null,
          tracks: ["Linkin Park - Numb", "Linkin Park - Encore"],
          artist: "Linkin Park",
          album: null,
        },
      ],
      fallback_notice: null,
    }));

    engine.parseIntent = parseIntentSpy;
    engine.planTrackBatch = planTrackBatchSpy;

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Linkin Park Numb e Encore" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => expect(parseIntentSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Qual opção você quis dizer?")).toBeInTheDocument();
    expect(screen.getByText("Você quer baixar uma música específica ou duas faixas separadas?")).toBeInTheDocument();

    const card = document.querySelector('[data-testid^="clarification-card-"]') as HTMLElement | null;
    expect(card).not.toBeNull();

    const singleBtn = within(card!).getByRole("button", { name: "Uma música: Numb / Encore" });
    const multiBtn = within(card!).getByRole("button", { name: "Duas faixas: Numb e Encore" });
    expect(singleBtn.className).toContain("min-h-[44px]");
    expect(multiBtn.className).toContain("min-h-[44px]");

    expect(searchSpy).not.toHaveBeenCalled();
    expect(planTrackBatchSpy).not.toHaveBeenCalled();

    fireEvent.click(multiBtn);

    await waitFor(() =>
      expect(planTrackBatchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          queries: ["Linkin Park - Numb", "Linkin Park - Encore"],
        }),
      ),
    );
    const batchDialog = await screen.findByTestId("track-batch-plan-card");
    expect(batchDialog).toBeInTheDocument();
    expect(within(batchDialog).getByText("Linkin Park - Numb")).toBeInTheDocument();
    expect(within(batchDialog).getByText("Linkin Park - Encore")).toBeInTheDocument();
  });

  it("ignores single-option clarification proposals and proceeds directly to search", async () => {
    const { engine, searchSpy } = makeTestEngine([]);
    engine.parseIntent = vi.fn(async () => ({
      intent: "search_track" as const,
      slots: {
        track: "xtrano",
        tracks: null,
        artist: null,
        album: null,
        kind: null,
        count: null,
        include: null,
        exclude: null,
        range: null,
      },
      source: "llm" as const,
      mode: null,
      inferred_slots: [],
      needs_choice: ["clarification"],
      clarification: "Isso é uma música só ou duas (xtrano)?",
      clarification_options: [
        {
          id: "single_track",
          label: "Uma música só: xtrano",
          intent: "search_track" as const,
          query: "xtrano",
          tracks: null,
          artist: null,
          album: null,
        },
      ],
      fallback_notice: null,
    }));

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "xtrano" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => expect(searchSpy).toHaveBeenCalledTimes(1));
    expect(searchSpy.mock.calls[0]?.[0]).toBe("xtrano");
    expect(document.querySelector('[data-testid^="clarification-card-"]')).toBeNull();
    expect(screen.queryByText("Qual opção você quis dizer?")).not.toBeInTheDocument();
  });

  it("searches with original Japanese and Korean text when model slots contain translated names", async () => {
    const { engine, searchSpy } = makeTestEngine([]);
    engine.parseIntent = vi.fn(async () => ({
      intent: "search_track" as const,
      slots: {
        track: "Spring Day",
        tracks: null,
        artist: "BTS",
        album: null,
        kind: null,
        count: null,
        include: null,
        exclude: null,
        range: null,
      },
      source: "llm" as const,
      mode: null,
      inferred_slots: [],
      needs_choice: [],
      clarification_options: [],
      fallback_notice: null,
    }));

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);
    const input = screen.getByLabelText("Mensagem");
    const original = "봄날 da 宇多田ヒカル";
    fireEvent.change(input, { target: { value: original } });
    fireEvent.submit(input.closest("form")!);

    expect(await screen.findByText(`${original} Official Audio`)).toBeInTheDocument();
    expect(searchSpy.mock.calls[0]?.[0]).toBe(original);
  });

  it("offers only songs or albums in pendingLatestChoice and opens album review", async () => {
    const { engine } = makeTestEngine([]);
    const getArtistLatestSpy = vi.fn(mockEngine.getArtistLatest.bind(mockEngine));
    engine.getArtistLatest = getArtistLatestSpy;

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

    const input = screen.getByLabelText("Mensagem");
    fireEvent.click(screen.getByRole("button", { name: "Últimas" }));
    fireEvent.change(input, { target: { value: "Polyphia" } });
    fireEvent.submit(input.closest("form")!);

    const latestTurn = await screen.findByTestId(/^app-turn-/);
    const latestAlbumsBtn = within(latestTurn).getByRole("button", { name: "Álbum" });
    expect(within(latestTurn).getByRole("button", { name: "Músicas" })).toBeInTheDocument();
    expect(within(latestTurn).queryByRole("button", { name: /lançamento/i })).not.toBeInTheDocument();
    expect(latestAlbumsBtn.className).toContain("min-h-[44px]");

    fireEvent.click(latestAlbumsBtn);

    await waitFor(() =>
      expect(getArtistLatestSpy).toHaveBeenCalledWith(
        "mock-art-1",
        5,
        "albums",
        false,
        false,
        undefined,
      ),
    );

    expect(await screen.findByText("Qual álbum você quer revisar?")).toBeInTheDocument();
    expect(screen.getByText("BE NOT AFRAID")).toBeInTheDocument();
    expect(screen.getByText("Remember That You Will Die")).toBeInTheDocument();
    const reviewButtons = screen.getAllByRole("button", { name: "Revisar faixas" });
    expect(reviewButtons.length).toBe(3);

    fireEvent.click(reviewButtons[0]);
    expect(await screen.findByRole("dialog", { name: "BE NOT AFRAID" })).toBeInTheDocument();
  });

  it("does not create a latest plan before choosing Músicas or Álbum and keeps the Plan Card confirmation", async () => {
    const { engine, searchSpy } = makeTestEngine([]);
    const planAlbumSpy = vi.fn(mockEngine.planAlbum.bind(mockEngine));
    const startDownloadSpy = vi.fn(mockEngine.startDownload.bind(mockEngine));
    engine.planAlbum = planAlbumSpy;
    engine.startDownload = startDownloadSpy;
    engine.parseIntent = vi.fn(async () => ({
      intent: "download_latest" as const,
      slots: { track: null, tracks: null, artist: "Polyphia", album: null, kind: null, count: 5, include: null, exclude: null, range: null },
      source: "rules" as const,
      mode: "latest" as const,
      inferred_slots: [],
      needs_choice: ["kind"],
      clarification: "Você quer as músicas mais recentes ou os álbuns mais recentes?",
      clarification_type: "latest_kind" as const,
      clarification_options: [
        { id: "latest_tracks", label: "Músicas", intent: "download_latest" as const, query: null, tracks: null, artist: "Polyphia", album: null, kind: "tracks" as const, count: 5 },
        { id: "latest_albums", label: "Álbum", intent: "download_latest" as const, query: null, tracks: null, artist: "Polyphia", album: null, kind: "albums" as const, count: 5 },
      ],
      fallback_notice: null,
    }));

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);
    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "latest releases" } });
    fireEvent.submit(input.closest("form")!);

    const latestTurn = await screen.findByTestId(/^app-turn-/);
    const choice = within(latestTurn).getByRole("button", { name: "Álbum" });
    expect(planAlbumSpy).not.toHaveBeenCalled();
    expect(startDownloadSpy).not.toHaveBeenCalled();
    expect(searchSpy).not.toHaveBeenCalled();

    fireEvent.click(choice);
    expect(await screen.findByText("Qual álbum você quer revisar?")).toBeInTheDocument();
    expect(startDownloadSpy).not.toHaveBeenCalled();
    expect(planAlbumSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button", { name: "Revisar faixas" })[0]!);
    await waitFor(() => expect(planAlbumSpy).toHaveBeenCalled());
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(startDownloadSpy).not.toHaveBeenCalled();
  });

  it("handles direct 'últimos álbuns do Polyphia' rule and renders 'Revisar faixas' cards without pendingLatestChoice", async () => {
    const { engine } = makeTestEngine([]);
    const getArtistLatestSpy = vi.fn(mockEngine.getArtistLatest.bind(mockEngine));
    engine.getArtistLatest = getArtistLatestSpy;

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "últimos 2 álbuns do Polyphia" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() =>
      expect(getArtistLatestSpy).toHaveBeenCalledWith(
        "mock-art-1",
        2,
        "albums",
        false,
        false,
        expect.anything(),
      ),
    );

    expect(await screen.findByText("Qual álbum você quer revisar?")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Revisar faixas" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Últimos álbuns" })).not.toBeInTheDocument();
  });

  it("defaults to audio preview in search results, toggles video/audio, and keeps only one active at a time", async () => {
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    let blobSeq = 0;
    const createObjectUrlSpy = vi.fn(() => `blob:http://localhost/audio-${++blobSeq}`);
    const revokeObjectUrlSpy = vi.fn();
    URL.createObjectURL = createObjectUrlSpy;
    URL.revokeObjectURL = revokeObjectUrlSpy;

    try {
      const { engine } = makeTestEngine([]);
      engine.search = vi.fn(async () => [
        {
          id: "dQw4w9WgXcQ",
          candidate_id: "cand_yt_1",
          title: "Preview Test — First Candidate",
          channel: "Channel One",
          duration_sec: 212,
          url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          thumbnail_url: null,
          similar_in_library: false,
          similar_track_title: null,
        },
        {
          id: "9bZkp7q19f0",
          candidate_id: "cand_yt_2",
          title: "Preview Test — Second Candidate",
          channel: "Channel Two",
          duration_sec: 252,
          url: "https://www.youtube.com/watch?v=9bZkp7q19f0",
          thumbnail_url: null,
          similar_in_library: false,
          similar_track_title: null,
        },
      ]);
      const getCandidateAudioSpy = vi.fn(
        async () => new Blob([new Uint8Array(64)], { type: "audio/mp4" }),
      );
      const getCandidateEmbedSpy = vi.fn(async (candidateId: string) => ({
        embed_url:
          candidateId === "cand_yt_1"
            ? "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0"
            : "https://www.youtube.com/embed/9bZkp7q19f0?rel=0",
      }));
      engine.getCandidateAudioPreview = getCandidateAudioSpy;
      engine.getCandidateEmbed = getCandidateEmbedSpy;

      render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

      const input = screen.getByLabelText("Mensagem");
      fireEvent.change(input, { target: { value: "Preview Test" } });
      fireEvent.submit(input.closest("form")!);

      const previewButtons = await screen.findAllByRole("button", { name: "Prévia" });
      expect(previewButtons).toHaveLength(2);
      for (const btn of previewButtons) {
        expect(btn.className).toContain("secondary-button");
        expect(btn.className).toContain("min-h-[44px]");
      }
      expect(screen.queryByTestId("candidate-audio-preview")).not.toBeInTheDocument();
      expect(screen.queryByTitle("Prévia no YouTube")).not.toBeInTheDocument();

      // Open first preview -> defaults to audio mode without calling embed
      fireEvent.click(previewButtons[0]);
      await waitFor(() =>
        expect(getCandidateAudioSpy).toHaveBeenCalledWith("cand_yt_1", expect.any(AbortSignal)),
      );
      expect(getCandidateEmbedSpy).not.toHaveBeenCalled();
      const firstAudio = await screen.findByTestId("candidate-audio-preview");
      expect(firstAudio).toHaveAttribute("preload", "metadata");
      expect(firstAudio).toHaveAttribute("src", "blob:http://localhost/audio-1");
      expect(screen.getByRole("slider", { name: "Progresso da prévia de áudio" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Tocar prévia" })).toBeInTheDocument();

      // Toggle to video mode -> shows iframe and revokes blob URL
      const videoToggleBtn = screen.getByRole("button", { name: "Ver vídeo no YouTube" });
      expect(videoToggleBtn.className).toContain("secondary-button");
      expect(videoToggleBtn.className).toContain("min-h-[44px]");
      fireEvent.click(videoToggleBtn);
      await waitFor(() =>
        expect(getCandidateEmbedSpy).toHaveBeenCalledWith("cand_yt_1", expect.any(AbortSignal)),
      );
      const firstIframe = await screen.findByTitle("Prévia no YouTube");
      expect(firstIframe).toHaveAttribute(
        "src",
        "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0",
      );
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:http://localhost/audio-1");

      // Toggle back to audio mode
      const audioToggleBtn = screen.getByRole("button", { name: "Voltar para áudio" });
      expect(audioToggleBtn.className).toContain("secondary-button");
      expect(audioToggleBtn.className).toContain("min-h-[44px]");
      fireEvent.click(audioToggleBtn);
      await waitFor(() =>
        expect(screen.getByTestId("candidate-audio-preview")).toHaveAttribute(
          "src",
          "blob:http://localhost/audio-2",
        ),
      );
      expect(screen.queryByTitle("Prévia no YouTube")).not.toBeInTheDocument();

      // Opening second preview closes the first
      fireEvent.click(screen.getByRole("button", { name: "Prévia" }));
      await waitFor(() =>
        expect(getCandidateAudioSpy).toHaveBeenCalledWith("cand_yt_2", expect.any(AbortSignal)),
      );
      await waitFor(() =>
        expect(screen.getByTestId("candidate-audio-preview")).toHaveAttribute(
          "src",
          "blob:http://localhost/audio-3",
        ),
      );
      expect(screen.getAllByTestId("candidate-audio-preview")).toHaveLength(1);
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:http://localhost/audio-2");

      // Clicking "Ocultar prévia" closes the active preview and revokes its blob URL
      fireEvent.click(screen.getByRole("button", { name: "Ocultar prévia" }));
      expect(screen.queryByTestId("candidate-audio-preview")).not.toBeInTheDocument();
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:http://localhost/audio-3");
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
    }
  });

  it("shows audio preview automatically in single-query Plan Card until confirmed or cancelled", async () => {
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    let blobSeq = 0;
    URL.createObjectURL = vi.fn(() => `blob:http://localhost/plan-audio-${++blobSeq}`);
    const revokeObjectUrlSpy = vi.fn();
    URL.revokeObjectURL = revokeObjectUrlSpy;

    try {
      const { engine } = makeTestEngine([]);
      engine.search = vi.fn(async () => [
        {
          id: "dQw4w9WgXcQ",
          candidate_id: "cand_plan_1",
          title: "Plan Track Audio",
          channel: "Official",
          duration_sec: 210,
          url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          thumbnail_url: null,
          similar_in_library: false,
          similar_track_title: null,
        },
      ]);
      engine.getCandidateAudioPreview = vi.fn(
        async () => new Blob([new Uint8Array(64)], { type: "audio/mp4" }),
      );
      engine.getCandidateEmbed = vi.fn(async () => ({
        embed_url: "https://www.youtube.com/embed/dQw4w9WgXcQ?rel=0",
      }));

      render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

      const input = screen.getByLabelText("Mensagem");
      fireEvent.change(input, { target: { value: "Plan Track" } });
      fireEvent.submit(input.closest("form")!);

      const downloadBtn = await screen.findByRole("button", { name: "Baixar" });
      fireEvent.click(downloadBtn);

      const planDialog = await screen.findByRole("dialog", { name: "Confirmar download" });
      const audio = await within(planDialog).findByTestId("candidate-audio-preview");
      expect(audio).toHaveAttribute("src", "blob:http://localhost/plan-audio-1");
      expect(within(planDialog).getByRole("slider", { name: "Progresso da prévia de áudio" })).toBeInTheDocument();
      expect(within(planDialog).getByRole("button", { name: "Tocar prévia" })).toBeInTheDocument();

      // Can switch to YouTube video and back
      fireEvent.click(within(planDialog).getByRole("button", { name: "Ver vídeo no YouTube" }));
      const iframe = await within(planDialog).findByTitle("Prévia no YouTube");
      expect(iframe).toHaveAttribute("src", "https://www.youtube.com/embed/dQw4w9WgXcQ?rel=0");
      fireEvent.click(within(planDialog).getByRole("button", { name: "Voltar para áudio" }));
      expect(await within(planDialog).findByTestId("candidate-audio-preview")).toBeInTheDocument();

      // Toggle hide/show works with 44px hit target
      const hideBtn = within(planDialog).getByRole("button", { name: "Ocultar prévia" });
      expect(hideBtn.className).toContain("min-h-[44px]");
      fireEvent.click(hideBtn);
      expect(within(planDialog).queryByTestId("candidate-audio-preview")).not.toBeInTheDocument();

      const showBtn = within(planDialog).getByRole("button", { name: "Mostrar prévia" });
      fireEvent.click(showBtn);
      expect(await within(planDialog).findByTestId("candidate-audio-preview")).toBeInTheDocument();

      // Cancel unmounts Plan Card and audio preview
      fireEvent.click(within(planDialog).getByText("Cancelar"));
      expect(screen.queryByRole("dialog", { name: "Confirmar download" })).not.toBeInTheDocument();
      expect(screen.queryByTestId("candidate-audio-preview")).not.toBeInTheDocument();
      expect(revokeObjectUrlSpy).toHaveBeenCalled();

      // Re-open Plan Card -> preview is automatically visible again, then Confirmar unmounts it
      fireEvent.change(input, { target: { value: "Plan Track Again" } });
      fireEvent.submit(input.closest("form")!);
      fireEvent.click(await screen.findByRole("button", { name: "Baixar" }));
      const secondDialog = await screen.findByRole("dialog", { name: "Confirmar download" });
      expect(await within(secondDialog).findByTestId("candidate-audio-preview")).toBeInTheDocument();

      fireEvent.click(within(secondDialog).getByRole("button", { name: "Confirmar download" }));
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "Confirmar download" })).not.toBeInTheDocument(),
      );
      expect(screen.queryByTestId("candidate-audio-preview")).not.toBeInTheDocument();
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
    }
  });

  it("shows pt-BR error and YouTube video fallback when candidate audio preview fails", async () => {
    const { engine } = makeTestEngine([]);
    engine.search = vi.fn(async () => [
      {
        id: "dQw4w9WgXcQ",
        candidate_id: "cand_err_1",
        title: "Audio Fail Track",
        channel: "Official",
        duration_sec: 210,
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        thumbnail_url: null,
        similar_in_library: false,
        similar_track_title: null,
      },
    ]);
    engine.getCandidateAudioPreview = vi.fn(async () => {
      throw new Error("Não foi possível carregar a prévia de áudio.");
    });
    engine.getCandidateEmbed = vi.fn(async () => ({
      embed_url: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0",
    }));

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Audio Fail" } });
    fireEvent.submit(input.closest("form")!);

    fireEvent.click(await screen.findByRole("button", { name: "Prévia" }));

    const errBox = await screen.findByTestId("candidate-audio-error");
    expect(errBox).toHaveTextContent("Não foi possível carregar a prévia de áudio.");

    fireEvent.click(screen.getByRole("button", { name: "Ver vídeo no YouTube" }));
    const iframe = await screen.findByTitle("Prévia no YouTube");
    expect(iframe).toHaveAttribute(
      "src",
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0",
    );
  });

  it("aborts pending 1st turn when a 2nd message is submitted, suppresses late rejection/toast, and lets 2nd response win", async () => {
    const { engine } = makeTestEngine([]);
    let rejectFirstSearch!: (err: Error) => void;
    let firstSignal: AbortSignal | undefined;

    const searchSpy = vi.fn((query: string, _limit?: number, signal?: AbortSignal) => {
      if (query === "First Song") {
        firstSignal = signal;
        return new Promise<Awaited<ReturnType<PrototypeEngine["search"]>>>((_resolve, reject) => {
          rejectFirstSearch = reject;
        });
      }
      return Promise.resolve([
        {
          id: `res-${query}`,
          title: `${query} Official Audio`,
          channel: "Artist Official",
          duration_sec: 210,
          url: `https://yt/${encodeURIComponent(query)}`,
          thumbnail_url: null,
          similar_in_library: false,
          similar_track_title: null,
        },
      ]);
    });
    engine.search = searchSpy;

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "First Song" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => expect(searchSpy).toHaveBeenCalledTimes(1));
    expect(firstSignal).toBeInstanceOf(AbortSignal);
    expect(firstSignal?.aborted).toBe(false);

    // Submit 2nd message while 1st search is still pending
    fireEvent.change(input, { target: { value: "Second Song" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => expect(firstSignal?.aborted).toBe(true));
    expect(await screen.findByText("Second Song Official Audio")).toBeInTheDocument();

    // Even if the superseded 1st search rejects later with a non-AbortError, no error toast or failed card appears
    await act(async () => {
      rejectFirstSearch(new Error("Late 1st search failure"));
      await Promise.resolve();
    });

    expect(screen.queryByText("A busca falhou")).not.toBeInTheDocument();
    expect(screen.queryByText("Late 1st search failure")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
    expect(screen.getByText("Second Song Official Audio")).toBeInTheDocument();
  });

  it("aborts any prior in-flight request when selecting a clarification option and uses a fresh AbortController", async () => {
    const { engine } = makeTestEngine([]);
    let priorSignal: AbortSignal | undefined;
    let rejectPriorRetry!: (err: Error) => void;
    let resolveClarifySearch!: (results: Awaited<ReturnType<PrototypeEngine["search"]>>) => void;
    let clarifySignal: AbortSignal | undefined;

    let parseCall = 0;
    const parseIntentSpy = vi.fn((_input: unknown, signal?: AbortSignal) => {
      parseCall += 1;
      if (parseCall === 1) {
        return Promise.reject(new Error("Initial parse error"));
      }
      if (parseCall === 2) {
        return Promise.resolve({
          intent: "other" as const,
          slots: {
            track: null,
            tracks: null,
            artist: "Linkin Park",
            album: null,
            kind: null,
            count: null,
            include: null,
            exclude: null,
            range: null,
          },
          source: "llm" as const,
          mode: null,
          inferred_slots: [],
          needs_choice: [],
          clarification: "Você quer baixar uma música específica ou duas faixas separadas?",
          clarification_options: [
            {
              id: "single_track",
              label: "Uma música: Numb / Encore",
              intent: "search_track" as const,
              query: "Linkin Park Numb Encore",
              tracks: null,
              artist: "Linkin Park",
              album: null,
            },
            {
              id: "multiple_tracks",
              label: "Duas faixas: Numb e Encore",
              intent: "download_tracks" as const,
              query: null,
              tracks: ["Linkin Park - Numb", "Linkin Park - Encore"],
              artist: "Linkin Park",
              album: null,
            },
          ],
          fallback_notice: null,
        });
      }
      priorSignal = signal;
      return new Promise<Awaited<ReturnType<PrototypeEngine["parseIntent"]>>>((_resolve, reject) => {
        rejectPriorRetry = reject;
      });
    });

    const searchSpy = vi.fn((_query: string, _limit?: number, signal?: AbortSignal) => {
      clarifySignal = signal;
      return new Promise<Awaited<ReturnType<PrototypeEngine["search"]>>>((resolve) => {
        resolveClarifySearch = resolve;
      });
    });

    engine.parseIntent = parseIntentSpy;
    engine.search = searchSpy;

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

    // 1. Trigger an initial failed turn so "Tentar de novo" is available
    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Failed First" } });
    fireEvent.submit(input.closest("form")!);

    const retryBtn = await screen.findByRole("button", { name: "Tentar de novo" });
    for (const btn of screen.queryAllByRole("button", { name: "Fechar notificação" })) {
      fireEvent.click(btn);
    }

    // 2. Submit a second prompt that yields a clarification card
    fireEvent.change(input, { target: { value: "Linkin Park Numb e Encore" } });
    fireEvent.submit(input.closest("form")!);

    expect(await screen.findByText("Qual opção você quis dizer?")).toBeInTheDocument();
    const card = document.querySelector('[data-testid^="clarification-card-"]') as HTMLElement | null;
    expect(card).not.toBeNull();

    // 3. Start an in-flight request via the earlier turn's retry button
    fireEvent.click(retryBtn);
    await waitFor(() => expect(parseIntentSpy).toHaveBeenCalledTimes(3));
    expect(priorSignal).toBeInstanceOf(AbortSignal);
    expect(priorSignal?.aborted).toBe(false);

    // 4. Selecting a clarification option aborts the prior in-flight request and passes a fresh AbortSignal
    fireEvent.click(within(card!).getByRole("button", { name: "Uma música: Numb / Encore" }));

    await waitFor(() => expect(priorSignal?.aborted).toBe(true));
    await waitFor(() => expect(searchSpy).toHaveBeenCalledTimes(1));
    expect(clarifySignal).toBeInstanceOf(AbortSignal);
    expect(clarifySignal).not.toBe(priorSignal);
    expect(clarifySignal?.aborted).toBe(false);

    // Late rejection from the aborted prior request does not trigger an error toast
    await act(async () => {
      rejectPriorRetry(new Error("Late retry error"));
      await Promise.resolve();
    });
    expect(screen.queryByText("Late retry error")).not.toBeInTheDocument();

    // Resolve clarification search cleanly
    await act(async () => {
      resolveClarifySearch([
        {
          id: "res-clarify-1",
          title: "Linkin Park Numb Encore Official Audio",
          channel: "Linkin Park",
          duration_sec: 205,
          url: "https://yt/numb-encore",
          thumbnail_url: null,
          similar_in_library: false,
          similar_track_title: null,
        },
      ]);
      await Promise.resolve();
    });

    expect(await screen.findByText("Linkin Park Numb Encore Official Audio")).toBeInTheDocument();
  });

  it("keeps album list interactive after cancelling AlbumPlanCard so user can review another album", async () => {
    const { engine } = makeTestEngine([]);
    const albumTitles: Record<string, string> = {
      "mock-rg-poly": "BE NOT AFRAID",
      "mock-rg-ryd": "Remember That You Will Die",
    };
    engine.getAlbumTracks = vi.fn(async (rgId) => ({
      release_group_id: rgId,
      release_id: `rel-${rgId}`,
      title: albumTitles[rgId] ?? rgId,
      artist: "Polyphia",
      year: 2022,
      primary_type: "Album",
      secondary_types: [],
      editions: [],
      tracks: [
        {
          position: 1,
          track_number: 1,
          disc: 1,
          title: "Faixa 1",
          artist: "Polyphia",
          duration_ms: 180_000,
          is_bonus: false,
          is_extra: false,
        },
      ],
      total_duration_ms: 180_000,
      cached: false,
    }));
    engine.planAlbum = vi.fn(async (input) => {
      const rgId = (input.release_group_id as string) ?? "mock-rg-poly";
      return {
        plan_id: `plan-${rgId}`,
        expires_at: "2099-01-01T00:00:00Z",
        release_group_id: rgId,
        release_id: `rel-${rgId}`,
        title: albumTitles[rgId] ?? rgId,
        artist: "Polyphia",
        year: 2022,
        allow_live: false,
        audio_format: "m4a",
        tracks: [
          {
            position: 1,
            track_number: 1,
            disc: 1,
            title: "Faixa 1",
            artist: "Polyphia",
            duration_ms: 180_000,
            is_bonus: false,
            is_extra: false,
            in_library: false,
            selected: true,
          },
        ],
        selected_count: 1,
        total_count: 1,
        selected_duration_ms: 180_000,
      };
    });

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "últimos 2 álbuns do Polyphia" } });
    fireEvent.submit(input.closest("form")!);

    expect(await screen.findByText("Qual álbum você quer revisar?")).toBeInTheDocument();
    const reviewButtons = screen.getAllByRole("button", { name: "Revisar faixas" });
    expect(reviewButtons).toHaveLength(2);

    // Open album 1 -> click Cancelar
    fireEvent.click(reviewButtons[0]);
    const dialog1 = await screen.findByRole("dialog", { name: "BE NOT AFRAID" });
    fireEvent.click(within(dialog1).getByText("Cancelar"));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByText("Plano cancelado")).not.toBeInTheDocument();
    expect(screen.getByText("Qual álbum você quer revisar?")).toBeInTheDocument();

    // Album list stays interactive -> open album 2
    const reviewButtonsAfterCancel = screen.getAllByRole("button", { name: "Revisar faixas" });
    expect(reviewButtonsAfterCancel).toHaveLength(2);
    expect(reviewButtonsAfterCancel[1]).not.toBeDisabled();
    fireEvent.click(reviewButtonsAfterCancel[1]);

    expect(await screen.findByRole("dialog", { name: "Remember That You Will Die" })).toBeInTheDocument();
  });

  it("never auto-selects fuzzy artist fallback with 1 or 3 candidates and renders confirmation prompt", async () => {
    const { engine } = makeTestEngine([]);
    const getArtistLatestSpy = vi.fn(mockEngine.getArtistLatest.bind(mockEngine));
    engine.getArtistLatest = getArtistLatestSpy;
    engine.searchArtists = vi
      .fn()
      .mockResolvedValueOnce({
        query: "Poliphia",
        artists: [
          { id: "art-poly", name: "Polyphia", country: "US", begin_year: 2010, disambiguation: "math rock", score: 92 },
        ],
        fuzzy_fallback: true,
        cached: false,
      })
      .mockResolvedValueOnce({
        query: "Poliphya",
        artists: [
          { id: "art-poly", name: "Polyphia", country: "US", begin_year: 2010, disambiguation: "math rock", score: 92 },
          { id: "art-2", name: "Poliphonia", country: "IT", begin_year: 1998, disambiguation: null, score: 71 },
          { id: "art-3", name: "Poliphea", country: "BR", begin_year: null, disambiguation: null, score: 65 },
        ],
        fuzzy_fallback: true,
        cached: false,
      });

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

    // Case 1: fuzzy_fallback=true with 1 artist must NOT auto-select
    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "últimas do Poliphia" } });
    fireEvent.submit(input.closest("form")!);

    expect(
      await screen.findByText("Não encontrei “Poliphia” exato. Algum destes artistas corresponde?"),
    ).toBeInTheDocument();
    expect(getArtistLatestSpy).not.toHaveBeenCalled();
    const singleFuzzyBtn = screen.getByRole("button", { name: /Polyphia/ });
    expect(singleFuzzyBtn.className).toContain("min-h-[44px]");

    // Case 2: fuzzy_fallback=true with 3 artists shows confirmation prompt and 3 buttons
    fireEvent.change(input, { target: { value: "últimas do Poliphya" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => expect(engine.searchArtists).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByText("Não encontrei “Poliphya” exato. Algum destes artistas corresponde?"),
    ).toBeInTheDocument();
    expect(getArtistLatestSpy).not.toHaveBeenCalled();
    for (const name of ["Polyphia", "Poliphonia", "Poliphea"]) {
      const btn = screen.getByRole("button", { name: new RegExp(name) });
      expect(btn.className).toContain("min-h-[44px]");
    }
  });

  it("routes clarification_options for download_latest and download_album to the right flows", async () => {
    const { engine } = makeTestEngine([]);
    const searchArtistsSpy = vi.fn(async (query: string) => ({
      query,
      artists: [
        { id: "art-djavan", name: "Djavan", country: "BR", begin_year: 1973, disambiguation: null, score: 100 },
      ],
      fuzzy_fallback: false,
      cached: false,
    }));
    const getArtistLatestSpy = vi.fn(mockEngine.getArtistLatest.bind(mockEngine));
    const searchAlbumsSpy = vi.fn(engine.searchAlbums.bind(engine));

    engine.searchArtists = searchArtistsSpy;
    engine.getArtistLatest = getArtistLatestSpy;
    engine.searchAlbums = searchAlbumsSpy;

    engine.parseIntent = vi
      .fn()
      .mockResolvedValueOnce({
        intent: "search_track" as const,
        slots: {
          track: "Djavan",
          tracks: null,
          artist: null,
          album: null,
          kind: null,
          count: null,
          include: null,
          exclude: null,
          range: null,
        },
        source: "default" as const,
        mode: null,
        inferred_slots: [],
        needs_choice: ["clarification"],
        clarification: "Você quer ver lançamentos de Djavan ou buscar como música?",
        clarification_options: [
          {
            id: "artist_latest",
            label: "Ver últimos 3 álbuns de Djavan",
            intent: "download_latest" as const,
            query: null,
            tracks: null,
            artist: "Djavan",
            album: null,
            kind: "albums" as const,
            count: 3,
          },
          {
            id: "search_track",
            label: "Buscar música: Djavan",
            intent: "search_track" as const,
            query: "Djavan",
            tracks: null,
            artist: null,
            album: null,
            kind: null,
            count: null,
          },
        ],
        fallback_notice: null,
      })
      .mockResolvedValueOnce({
        intent: "search_track" as const,
        slots: {
          track: "BE NOT AFRAID Polyphia",
          tracks: null,
          artist: null,
          album: null,
          kind: null,
          count: null,
          include: null,
          exclude: null,
          range: null,
        },
        source: "default" as const,
        mode: null,
        inferred_slots: [],
        needs_choice: ["clarification"],
        clarification: "Encontrei duas interpretações possíveis. Qual você prefere?",
        clarification_options: [
          {
            id: "rules_option",
            label: "Buscar música: BE NOT AFRAID Polyphia",
            intent: "search_track" as const,
            query: "BE NOT AFRAID Polyphia",
            tracks: null,
            artist: null,
            album: null,
            kind: null,
            count: null,
          },
          {
            id: "llm_option",
            label: "Baixar álbum: BE NOT AFRAID — Polyphia",
            intent: "download_album" as const,
            query: null,
            tracks: null,
            artist: "Polyphia",
            album: "BE NOT AFRAID",
            kind: null,
            count: null,
          },
        ],
        fallback_notice: null,
      });

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

    // 1. Choose download_latest (with kind="albums", count=3) from clarification_options
    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Djavan" } });
    fireEvent.submit(input.closest("form")!);

    const latestBtn = await screen.findByRole("button", { name: "Ver últimos 3 álbuns de Djavan" });
    expect(latestBtn.className).toContain("min-h-[44px]");
    fireEvent.click(latestBtn);

    await waitFor(() => expect(searchArtistsSpy).toHaveBeenCalledWith("Djavan", false, expect.any(AbortSignal)));
    await waitFor(() =>
      expect(getArtistLatestSpy).toHaveBeenCalledWith("art-djavan", 3, "albums", false, false, expect.anything()),
    );
    expect(await screen.findByText("Qual álbum você quer revisar?")).toBeInTheDocument();

    // 2. Choose download_album from clarification_options
    fireEvent.change(input, { target: { value: "BE NOT AFRAID Polyphia" } });
    fireEvent.submit(input.closest("form")!);

    const albumBtn = await screen.findByRole("button", { name: "Baixar álbum: BE NOT AFRAID — Polyphia" });
    expect(albumBtn.className).toContain("min-h-[44px]");
    fireEvent.click(albumBtn);

    await waitFor(() =>
      expect(searchAlbumsSpy).toHaveBeenCalledWith(
        "BE NOT AFRAID",
        "Polyphia",
        false,
        false,
        5,
        expect.any(AbortSignal),
      ),
    );
    expect(await screen.findByRole("dialog", { name: "BE NOT AFRAID" })).toBeInTheDocument();
  });

  it("renders collapsible Reasoning (open while streaming, auto-collapsed when done, manual toggle) and Sources discriminating YouTube vs MusicBrainz", async () => {
    // 1. Standalone Reasoning lifecycle: streaming -> open ("Pensando…"), done -> auto-collapsed with measured time, manual toggle
    const { rerender } = render(
      <Reasoning isStreaming={true} durationMs={2400}>
        <ReasoningTrigger />
        <ReasoningContent>Analisando intenção de álbum sem caminhos locais.</ReasoningContent>
      </Reasoning>,
    );

    const trigger = screen.getByTestId("ai-reasoning-trigger");
    expect(trigger.className).toContain("min-h-[44px]");
    expect(trigger).toHaveTextContent("Pensando…");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger.querySelector('[data-slot="trace-line"]')).toHaveAttribute("data-status", "running");
    expect(trigger.querySelector("svg")).toHaveClass("animate-spin");
    expect(screen.getByText("Analisando intenção de álbum sem caminhos locais.")).toBeInTheDocument();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    rerender(
      <Reasoning isStreaming={false} durationMs={2400}>
        <ReasoningTrigger />
        <ReasoningContent>Analisando intenção de álbum sem caminhos locais.</ReasoningContent>
      </Reasoning>,
    );

    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(within(trigger).getByText("Pensou")).toBeInTheDocument();
    expect(within(trigger).getByText("2,4 s")).toBeInTheDocument();
    expect(trigger.querySelector("svg")).not.toHaveClass("motion-safe:animate-spin");
    expect(screen.queryByText("Analisando intenção de álbum sem caminhos locais.")).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Analisando intenção de álbum sem caminhos locais.")).toBeInTheDocument();

    // 2. Standalone Sources: count label ("2 fontes") + YouTube vs MusicBrainz discrimination without YouTube URLs/IDs
    render(
      <Sources>
        <SourcesTrigger count={2} />
        <SourcesContent>
          <Source provider="youtube" label="Busca de faixas para “Under Pressure”" detail="3 opções" />
          <Source provider="musicbrainz" label="Catálogo de álbuns para “Fear of the Dark”" detail="1 álbum" />
        </SourcesContent>
      </Sources>,
    );

    const sourcesTrigger = screen.getByTestId("ai-sources-trigger");
    expect(sourcesTrigger.className).toContain("min-h-[44px]");
    expect(sourcesTrigger).toHaveTextContent("2 fontes");
    expect(sourcesTrigger).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(sourcesTrigger);
    expect(sourcesTrigger).toHaveAttribute("aria-expanded", "true");
    const ytSource = screen.getByTestId("ai-source-youtube");
    const mbSource = screen.getByTestId("ai-source-musicbrainz");
    expect(within(ytSource).getByText("YouTube")).toBeInTheDocument();
    expect(within(ytSource).getByText(/Busca de faixas para/)).toBeInTheDocument();
    expect(within(mbSource).getByText("MusicBrainz")).toBeInTheDocument();
    expect(within(mbSource).getByText(/Catálogo de álbuns para/)).toBeInTheDocument();
    expect(screen.queryByText(/youtube\.com|youtu\.be|watch\?v=/)).not.toBeInTheDocument();
  });

  it("treats defaultOpen as an initial preference and still collapses after a run", () => {
    const { rerender } = render(
      <Reasoning isStreaming defaultOpen>
        <ReasoningTrigger />
        <ReasoningContent>Evento de teste.</ReasoningContent>
      </Reasoning>,
    );
    const trigger = screen.getByTestId("ai-reasoning-trigger");
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    rerender(
      <Reasoning isStreaming={false} defaultOpen>
        <ReasoningTrigger />
        <ReasoningContent>Evento de teste.</ReasoningContent>
      </Reasoning>,
    );

    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps model reasoning hidden and shows discriminated Sources for YouTube search, MusicBrainz album, and fallback cascade", async () => {
    const { engine, searchSpy } = makeTestEngine([]);
    const parseIntentSpy = vi
      .fn()
      .mockResolvedValueOnce({
        intent: "search_track" as const,
        slots: { track: "Under Pressure" },
        source: "llm" as const,
        mode: null,
        inferred_slots: [],
        needs_choice: [],
        clarification: null,
        clarification_options: [],
        fallback_notice: null,
        explanation_event: {
          type: "intent_explained" as const,
          payload: { source: "local_model" as const, sentences: ["Você pediu para buscar uma música. Entendi música “Under Pressure”."] },
        },
        reasoning: "Consulta direta de faixa única para Queen.",
        reasoning_duration_ms: 1800,
      })
      .mockResolvedValueOnce({
        intent: "download_album" as const,
        slots: { album: "BE NOT AFRAID", artist: "Polyphia" },
        source: "llm" as const,
        mode: null,
        inferred_slots: [],
        needs_choice: [],
        clarification: null,
        clarification_options: [],
        fallback_notice: null,
        explanation_event: {
          type: "intent_explained" as const,
          payload: { source: "local_model" as const, sentences: ["Tipo de pedido: baixar um álbum.", "Artista: “Polyphia”.", "Álbum: “BE NOT AFRAID”."] },
        },
        reasoning: "Pedido explícito de álbum completo.",
        reasoning_duration_ms: 3100,
      })
      .mockResolvedValueOnce({
        intent: "search_track" as const,
        slots: { track: "aquela musica eletrônica" },
        source: "default" as const,
        mode: null,
        inferred_slots: [],
        needs_choice: [],
        clarification: null,
        clarification_options: [],
        fallback_notice: "O modelo demorou — usando busca direta.",
        fallback_source: "youtube_top3" as const,
        fallback_candidates: [
          {
            id: "dQw4w9WgXcQ",
            title: "Música Eletrônica Mix",
            channel: "Canal Oficial",
            duration_sec: 215,
            url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            thumbnail_url: null,
            similar_in_library: false,
            similar_track_title: null,
          },
        ],
        reasoning: "Raciocínio parcial antes do fallback.",
        reasoning_duration_ms: 950,
      });
    engine.parseIntent = parseIntentSpy;

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);
    const input = screen.getByLabelText("Mensagem");

    // Turn 1: YouTube search. Model reasoning is never shown in the chat UI.
    fireEvent.change(input, { target: { value: "Under Pressure" } });
    fireEvent.submit(input.closest("form")!);

    expect(await screen.findByText("Under Pressure Official Audio")).toBeInTheDocument();
    expect(screen.queryByText("Consulta direta de faixa única para Queen.")).not.toBeInTheDocument();
    const firstSummary = screen.getByTestId("action-summary");
    const firstReasoningTrigger = within(firstSummary).getByTestId("ai-reasoning-trigger");
    await waitFor(() => {
      expect(firstReasoningTrigger).toHaveTextContent("Pensou");
      expect(within(firstSummary).getByTestId("call-chip")).toHaveAttribute("data-status", "completed");
      expect(firstReasoningTrigger).toHaveAttribute("aria-expanded", "false");
    });
    fireEvent.click(firstReasoningTrigger);
    expect(firstSummary.className).not.toMatch(/border|bg-surface/);
    expect(within(firstSummary).getByText("Fonte: modelo local")).toBeInTheDocument();
    expect(within(firstSummary).getByText("Você pediu para buscar uma música. Entendi música “Under Pressure”.")).toBeInTheDocument();
    expect(within(firstSummary).getByText(/Consultei o catálogo de faixas/)).toBeInTheDocument();
    expect(within(firstSummary).getByText(/Comparei com a biblioteca/)).toBeInTheDocument();
    expect(within(firstSummary).getByText(/0 resultados têm correspondência parecida/)).toBeInTheDocument();

    const intentCallsBeforeCorrection = parseIntentSpy.mock.calls.length;
    const correctionChip = within(firstSummary).getByTestId("intent-summary-edit-toggle");
    expect(correctionChip.className).toContain("min-h-[44px]");
    fireEvent.click(correctionChip);
    fireEvent.change(within(firstSummary).getByRole("textbox", { name: "Novo valor para Faixa" }), {
      target: { value: "Under Pressure remasterizada" },
    });
    fireEvent.click(within(firstSummary).getByRole("button", { name: "Aplicar" }));
    expect(await screen.findByText("Under Pressure remasterizada Official Audio")).toBeInTheDocument();
    expect(parseIntentSpy).toHaveBeenCalledTimes(intentCallsBeforeCorrection);
    expect(searchSpy.mock.calls.some(([query]) => query === "Under Pressure remasterizada")).toBe(true);

    const latestTurn1Summary = screen.getAllByTestId("action-summary").at(-1)!;
    const latestTurn1Trigger = within(latestTurn1Summary).getByTestId("ai-reasoning-trigger");
    if (latestTurn1Trigger.getAttribute("aria-expanded") !== "true") {
      fireEvent.click(latestTurn1Trigger);
    }
    expect(within(latestTurn1Summary).getByText("YouTube")).toBeInTheDocument();
    expect(within(latestTurn1Summary).getByTestId("ai-source-youtube")).toBeInTheDocument();

    // Turn 2: MusicBrainz album turn (auto-opens AlbumPlanCard)
    fireEvent.change(input, { target: { value: "álbum BE NOT AFRAID do Polyphia" } });
    fireEvent.submit(input.closest("form")!);

    const albumDialog = await screen.findByRole("dialog", { name: "BE NOT AFRAID" });
    const albumSummary = screen.getAllByTestId("action-summary").at(-1)!;
    const albumReasoningTrigger = within(albumSummary).getByTestId("ai-reasoning-trigger");
    await waitFor(() => expect(albumReasoningTrigger).toHaveAttribute("aria-expanded", "false"));
    fireEvent.click(albumReasoningTrigger);
    expect(await within(albumSummary).findByText(/Consultei o catálogo de álbuns/)).toBeInTheDocument();
    expect(within(albumSummary).getByText(/Montei um plano/)).toBeInTheDocument();
    fireEvent.click(within(albumDialog).getByText("Cancelar"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    expect(within(albumSummary).getByTestId("call-chip")).toHaveTextContent("2 fontes");
    expect(within(albumSummary).getAllByTestId("ai-source-musicbrainz").length).toBeGreaterThanOrEqual(1);

    // Turn 3: Fallback cascade turn (youtube_top3) without leaking YouTube URLs/IDs into Sources
    fireEvent.change(input, { target: { value: "aquela musica eletrônica" } });
    fireEvent.submit(input.closest("form")!);

    expect(await screen.findByText("Música Eletrônica Mix")).toBeInTheDocument();
    expect(screen.queryByText("Raciocínio parcial antes do fallback.")).not.toBeInTheDocument();
    const turn3Summary = screen.getAllByTestId("action-summary").at(-1)!;
    const turn3ReasoningTrigger = within(turn3Summary).getByTestId("ai-reasoning-trigger");
    expect(within(turn3Summary).getByTestId("call-chip")).toHaveTextContent("1 fonte");
    fireEvent.click(turn3ReasoningTrigger);
    const sourcesContent = within(turn3Summary).getByTestId("ai-sources-content");
    expect(within(sourcesContent).getByText("YouTube")).toBeInTheDocument();
    expect(sourcesContent.textContent).not.toContain("dQw4w9WgXcQ");
    expect(sourcesContent.textContent).not.toContain("youtube.com");
  });

  it("builds the activity summary from rules when the model is turned off", async () => {
    const { engine, searchSpy } = makeTestEngine([], {
      installed: false,
      intent_llm_enabled: false,
      intent_mode: "hybrid",
    });
    const parseIntentSpy = vi.fn().mockResolvedValue({
      intent: "search_track",
      slots: {
        artist: "Adele",
        track: "Hello",
        tracks: null,
        album: null,
        kind: null,
        count: null,
        include: null,
        exclude: null,
        range: null,
      },
      source: "rules",
      mode: null,
      inferred_slots: [],
      needs_choice: [],
      clarification: null,
      clarification_options: [],
      fallback_notice: null,
      explanation_event: {
        type: "intent_explained",
        payload: { source: "rules", sentences: ["Você pediu para buscar uma música. Entendi artista “Adele” e música “Hello”."] },
      },
    });
    engine.parseIntent = parseIntentSpy;

    window.localStorage.setItem(INTENT_EXPLANATION_LANGUAGE_STORAGE_KEY, "en");
    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);
    const hybridButton = await screen.findByTestId("intent-mode-hybrid");
    expect(hybridButton).toHaveAttribute("aria-pressed", "true");

    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Adele Hello" } });
    fireEvent.submit(input.closest("form")!);

    expect(await screen.findByText("Adele Hello Official Audio")).toBeInTheDocument();
    const summary = screen.getByTestId("action-summary");
    const trigger = within(summary).getByTestId("ai-reasoning-trigger");
    expect(trigger).toHaveTextContent("Pensou");
    expect(within(summary).getByTestId("call-chip")).toHaveAttribute("data-status", "completed");
    await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "false"));
    fireEvent.click(trigger);
    expect(await within(summary).findByText("Interpretei com regras locais")).toBeInTheDocument();
    expect(within(summary).getByText("Você pediu para buscar uma música. Entendi artista “Adele” e música “Hello”.")).toBeInTheDocument();
    expect(within(summary).getByText(/Consultei o catálogo de faixas/)).toBeInTheDocument();
    expect(parseIntentSpy).toHaveBeenCalledTimes(1);
    expect(parseIntentSpy).toHaveBeenCalledWith(
      expect.objectContaining({ language: "en" }),
      expect.anything(),
    );
    expect(searchSpy).toHaveBeenCalledWith("Adele Hello", 3, expect.anything(), undefined, expect.anything());
  });

  it("reveals real activity events while processing with the model off, then collapses with measured elapsed time", async () => {
    const { engine } = makeTestEngine([], {
      installed: false,
      intent_llm_enabled: false,
      intent_mode: "hybrid",
    });
    engine.parseIntent = vi.fn().mockResolvedValue({
      intent: "search_track",
      slots: { artist: "Adele", track: "Hello" },
      source: "rules",
      mode: null,
      inferred_slots: [],
      needs_choice: [],
      clarification: null,
      clarification_options: [],
      fallback_notice: null,
      explanation_event: {
        type: "intent_explained",
        payload: { source: "rules", sentences: ["Você pediu para buscar uma música. Entendi artista “Adele” e música “Hello”."] },
      },
    });
    let resolveSearch!: (rows: SearchResult[]) => void;
    engine.search = vi.fn(() => new Promise<SearchResult[]>((resolve) => { resolveSearch = resolve; }));

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);
    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Adele Hello" } });
    fireEvent.submit(input.closest("form")!);

    const summary = await screen.findByTestId("action-summary");
    const trigger = within(summary).getByTestId("ai-reasoning-trigger");
    await waitFor(() => expect(trigger).toHaveTextContent("Pensando…"));
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(within(summary).getByText("Interpretei com regras locais")).toBeInTheDocument();
    expect(within(summary).getByText("Fonte: regras")).toBeInTheDocument();
    expect(within(summary).getByText("Você pediu para buscar uma música. Entendi artista “Adele” e música “Hello”.")).toBeInTheDocument();
    expect(within(summary).queryByText(/Consultei o catálogo de faixas/)).not.toBeInTheDocument();

    await act(async () => {
      resolveSearch([{
        id: "adele-hello",
        title: "Adele Hello Official Audio",
        channel: "Adele",
        duration_sec: 295,
        url: "https://example.test/adele-hello",
        thumbnail_url: null,
        similar_in_library: true,
        similar_track_title: "Hello",
      }]);
    });

    expect(await screen.findByText("Adele Hello Official Audio")).toBeInTheDocument();
    const doneSummary = screen.getByTestId("action-summary");
    const doneTrigger = within(doneSummary).getByTestId("ai-reasoning-trigger");
    await waitFor(() => {
      expect(doneTrigger).toHaveTextContent("Pensou");
      expect(within(doneTrigger).getByTestId("call-chip")).toHaveAttribute("data-status", "completed");
      expect(doneTrigger).toHaveAttribute("aria-expanded", "false");
    });
    fireEvent.click(doneTrigger);
    expect(within(doneSummary).getByText(/Consultei o catálogo de faixas/)).toBeInTheDocument();
    expect(within(doneSummary).getByText(/Comparei com a biblioteca/)).toBeInTheDocument();
    const stepsList = doneSummary.querySelector("ol")!;
    const steps = within(stepsList).getAllByRole("listitem");
    expect(steps.length).toBeGreaterThanOrEqual(3);
    steps.forEach((step) => expect(step).toHaveTextContent(/\d+ ms|\d+,\d{2} s/));
  });

  it("shows only a successful rules intent when the catalog search fails", async () => {
    const { engine } = makeTestEngine([]);
    engine.parseIntent = vi.fn().mockResolvedValue({
      intent: "search_track",
      slots: { track: "<img src=x onerror=alert(1)>" },
      source: "rules",
      mode: null,
      inferred_slots: [],
      needs_choice: [],
      clarification: null,
      clarification_options: [],
      fallback_notice: null,
      explanation_event: {
        type: "intent_explained",
        payload: { source: "rules", sentences: ["Você pediu para buscar uma música. Não encontrei um artista separado, então vou buscar só pelo título “<img src=x onerror=alert(1)>”."] },
      },
      reasoning: "Esse raciocínio nunca deve aparecer.",
    });
    engine.search = vi.fn().mockRejectedValue(new Error("falha no catálogo"));

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);
    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Faixa inexistente" } });
    fireEvent.submit(input.closest("form")!);

    expect(await screen.findAllByText("falha no catálogo")).toHaveLength(2);
    const summary = screen.getByTestId("action-summary");
    const trigger = within(summary).getByTestId("ai-reasoning-trigger");
    await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "false"));
    fireEvent.click(trigger);
    expect(within(summary).getByText("Fonte: regras")).toBeInTheDocument();
    expect(within(summary).getByText("Você pediu para buscar uma música. Não encontrei um artista separado, então vou buscar só pelo título “<img src=x onerror=alert(1)>”.")).toBeInTheDocument();
    expect(summary.querySelector("img")).toBeNull();
    expect(within(summary).queryByText(/Consultei o catálogo/)).not.toBeInTheDocument();
    expect(within(summary).queryByText(/Comparei com a biblioteca/)).not.toBeInTheDocument();
    expect(screen.queryByText("Esse raciocínio nunca deve aparecer.")).not.toBeInTheDocument();
  });

  it("SUB-02: exposes Substituir only on completed DownloadQueuePanel items with trackId and runs substitution flow", async () => {
    setViewportWidth(1280);
    const { engine, searchSpy } = makeTestEngine([
      {
        job_id: "job-done-with-track",
        query: "Queen - Under Pressure",
        source_url: "https://yt/1",
        format: "m4a",
        status: "done",
        progress_pct: 100,
        progress: 100,
        trackId: "track-pressure",
        output_path: "Music/Queen/Under Pressure.m4a",
        error_message: null,
        created_at: 1_700_000_010,
      },
      {
        job_id: "job-done-no-track",
        query: "Artist - No Track Id",
        source_url: "https://yt/2",
        format: "m4a",
        status: "done",
        progress_pct: 100,
        progress: 100,
        trackId: null,
        output_path: "Music/Artist/No Track.m4a",
        error_message: null,
        created_at: 1_700_000_009,
      },
    ]);
    const startDownloadSpy = vi.fn(mockEngine.startDownload.bind(mockEngine));
    engine.startDownload = startDownloadSpy;

    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);
    const rail = await screen.findByTestId("downloads-rail");
    const completedGroup = within(rail).getByTestId("completed-album-group-avulsas");
    fireEvent.click(within(completedGroup).getByRole("button", { name: /Avulsas/i }));
    const doneWithTrackCard = within(rail).getByTestId("download-job-job-done-with-track");
    const doneNoTrackCard = within(rail).getByTestId("download-job-job-done-no-track");

    const replaceBtn = within(doneWithTrackCard).getByRole("button", { name: "Substituir" });
    expect(replaceBtn.className).toContain("min-h-[44px]");
    expect(within(doneNoTrackCard).queryByRole("button", { name: "Substituir" })).not.toBeInTheDocument();

    fireEvent.click(replaceBtn);

    const banner = await screen.findByTestId("replace-target-banner");
    expect(banner).toHaveTextContent("Substituindo:");
    expect(banner).toHaveTextContent("Under Pressure");

    await waitFor(() =>
      expect(searchSpy).toHaveBeenCalledWith(
        expect.stringContaining("Under Pressure"),
        3,
        expect.anything(),
        true,
        expect.anything(),
      ),
    );

    const chatLog = await screen.findByTestId("chat-message-list");
    const pickBtn = await within(chatLog).findByRole("button", { name: "Substituir" });
    fireEvent.click(pickBtn);

    const planDialog = await screen.findByRole("dialog", { name: "Confirmar substituição" });
    expect(planDialog).toHaveTextContent(".trash");
    fireEvent.click(within(planDialog).getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(startDownloadSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          replaceTrackId: "track-pressure",
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId("replace-target-banner")).not.toBeInTheDocument());
  });

  it("replaces tentar ao vivo with buscar outros + refinement tag chips without stacking tags", async () => {
    const { engine, searchSpy } = makeTestEngine([]);
    render(<App initialEngineMode="demo" initialIntentMode="hybrid" engineOverride={engine} />);

    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Under Pressure" } });
    fireEvent.submit(input.closest("form")!);

    await screen.findByText("Under Pressure Official Audio");

    expect(screen.queryByRole("button", { name: /tentar ao vivo/i })).not.toBeInTheDocument();

    const retryOtherBtn = screen.getByRole("button", { name: "Nenhum destes · buscar outros" });
    expect(retryOtherBtn.className).toContain("min-h-[44px]");

    const expectedTags = ["audio", "official audio", "visualizer", "lyrics"] as const;
    for (const tag of expectedTags) {
      const chip = screen.getByRole("button", { name: tag });
      expect(chip.className).toContain("quick-chip");
      expect(chip.className).toContain("min-h-[44px]");
    }

    fireEvent.click(screen.getByRole("button", { name: "visualizer" }));
    await waitFor(() =>
      expect(searchSpy).toHaveBeenCalledWith(
        "Under Pressure visualizer",
        3,
        expect.anything(),
        true,
        expect.anything(),
      ),
    );
    await screen.findByText("Under Pressure visualizer Official Audio");

    fireEvent.click(screen.getAllByRole("button", { name: "lyrics" }).at(-1)!);
    await waitFor(() =>
      expect(searchSpy).toHaveBeenCalledWith(
        "Under Pressure lyrics",
        3,
        expect.anything(),
        true,
        expect.anything(),
      ),
    );
    expect(searchSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("visualizer lyrics"),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    await screen.findByText("Under Pressure lyrics Official Audio");

    fireEvent.click(screen.getAllByRole("button", { name: "Nenhum destes · buscar outros" }).at(-1)!);
    await waitFor(() =>
      expect(searchSpy).toHaveBeenLastCalledWith(
        "Under Pressure",
        3,
        expect.anything(),
        true,
        expect.anything(),
      ),
    );
  });
});
