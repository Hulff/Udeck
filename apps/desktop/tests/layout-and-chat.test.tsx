import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AlbumTrackItem, DownloadJob, IntentEngineMode, ModelStatus } from "@udeck/contracts";
import { App } from "../src/App";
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
    target_ctx: 768,
    download_progress_pct: null,
    intent_llm_enabled: false,
    intent_mode: "quick",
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
    expect(within(rail).getByTestId("batch-counters-batch-a")).toHaveTextContent("Em andamento: 10");
    // Repetir falhas MUST NOT render when there are no failures
    expect(within(rail).queryByText(/Repetir falhas/)).not.toBeInTheDocument();

    // Expand batch and verify tracks are ordered 1..12
    fireEvent.click(within(rail).getByRole("button", { name: "Alternar faixas de BE NOT AFRAID" }));
    const titles = within(rail)
      .getAllByText(/^Polyphia - Track \d+$/)
      .map((el) => el.textContent);
    expect(titles).toEqual(Array.from({ length: 12 }, (_, i) => `Polyphia - Track ${i + 1}`));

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
    fireEvent.change(input, { target: { value: "Another Song" } });
    fireEvent.submit(input.closest("form")!);
    const downloadBtn = await screen.findByRole("button", { name: "Baixar" });
    fireEvent.click(downloadBtn);

    const planDialog = await screen.findByRole("dialog", { name: "Confirmar download" });
    fireEvent.click(within(planDialog).getByText("Cancelar"));
    expect(screen.getByText("Plano cancelado")).toBeInTheDocument();
    expect(screen.getByText("Baixando BE NOT AFRAID · 12 faixas")).toBeInTheDocument();
    expect(screen.getByTestId("downloads-rail")).toBeInTheDocument();

    // "Nova conversa" clears active thread, draft, mode chip and returns to home screen keeping downloads visible
    fireEvent.click(screen.getByRole("button", { name: "Música" }));
    fireEvent.change(input, { target: { value: "rascunho" } });
    fireEvent.click(screen.getByRole("button", { name: "Nova conversa" }));
    expect((input as HTMLInputElement).value).toBe("");
    expect(screen.getByText("O que vamos ouvir?")).toBeInTheDocument();
    expect(screen.queryByText("Baixando BE NOT AFRAID · 12 faixas")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Música" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("downloads-rail")).toBeInTheDocument();
  });

  it("switches 3-way intent mode (Quick / Hybrid / LLM) in composer footer in demo mode with 44px hit targets and aria-pressed", async () => {
    const { engine, setIntentModeSpy } = makeTestEngine([]);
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
    expect(screen.getByText("Modo Quick ativo (somente regras e MusicBrainz).")).toBeInTheDocument();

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
    expect(screen.getByText("Modo Quick ativo (somente regras e MusicBrainz).")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Nova conversa" }));
    expect(container.querySelector(".mock-hint")?.textContent).toBe("API local · Quick");

    fireEvent.click(await screen.findByTestId("intent-mode-hybrid"));
    await waitFor(() => expect(container.querySelector(".mock-hint")?.textContent).toBe("API local · Hybrid"));

    fireEvent.click(screen.getByTestId("intent-mode-llm"));
    await waitFor(() => expect(container.querySelector(".mock-hint")?.textContent).toBe("API local · LLM"));

    fireEvent.click(screen.getByTestId("intent-mode-quick"));
    await waitFor(() => expect(container.querySelector(".mock-hint")?.textContent).toBe("API local · Quick"));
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

    render(<App initialEngineMode="demo" engineOverride={engine} />);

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
});
