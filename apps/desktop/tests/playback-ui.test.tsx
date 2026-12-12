import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadJob } from "@udeck/contracts";
import { App, defaultHttpEngine } from "../src/App";
import { HttpEngine } from "../src/engine/httpEngine";
import {
  mockEngine,
  resetMockChatSessions,
  resetMockPlayback,
  setMockMpdOffline,
  type PrototypeEngine,
} from "../src/mockEngine";

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
  window.dispatchEvent(new Event("resize"));
}

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, "", "/chat");
  setViewportWidth(1280);
  resetMockChatSessions(false);
  resetMockPlayback();
});

afterEach(() => {
  resetMockPlayback();
});

describe("Stage 2.3B MPD Playback Desktop UI", () => {
  it("keeps every dock control visible and tabs through the visual order at wide, medium, and mobile widths", async () => {
    for (const { viewportWidth, dockWidth } of [
      { viewportWidth: 1440, dockWidth: 1180 },
      { viewportWidth: 1100, dockWidth: 840 },
      { viewportWidth: 800, dockWidth: 540 },
      { viewportWidth: 420, dockWidth: 420 },
    ]) {
      setViewportWidth(viewportWidth);
      const { unmount } = render(<App initialEngineMode="demo" />);
      if (viewportWidth < 760) fireEvent.click(screen.getByRole("button", { name: "Expandir barra lateral" }));
      fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
      await screen.findByText("Dreams");
      fireEvent.click(screen.getAllByRole("button", { name: "Tocar" })[0]);

      const dock = await screen.findByTestId("now-playing-bar");
      expect(within(dock).getByRole("button", { name: "Abrir Player" })).toBeVisible();
      expect(within(dock).getByRole("button", { name: "Anterior" })).toBeVisible();
      expect(within(dock).getByRole("button", { name: "Pausar" })).toBeVisible();
      expect(within(dock).getByRole("button", { name: "Próxima" })).toBeVisible();
      expect(within(dock).getByRole("button", { name: "Fila de reprodução (1)" })).toBeVisible();
      expect(within(dock).getByRole("slider", { name: "Progresso da faixa" })).toBeVisible();
      expect(within(dock).getByRole("slider", { name: "Volume" })).toBeVisible();
      expect(within(dock).getByRole("button", { name: "Aleatório" })).toBeVisible();
      expect(within(dock).getByRole("button", { name: "Repetir: desativado" })).toBeVisible();
      expect(within(dock).getByRole("button", { name: "Silenciar" })).toBeVisible();
      expect(within(dock).queryByRole("button", { name: /Manter aberto/i })).not.toBeInTheDocument();

      const dockSection = screen.getByTestId("now-playing-bar");
      vi.spyOn(dockSection, "getBoundingClientRect").mockReturnValue({
        width: dockWidth, height: 72, top: 0, left: 0, right: dockWidth, bottom: 72, x: 0, y: 0, toJSON: () => ({}),
      } as DOMRect);
      const horizontalOrder = ["Aleatório", "Repetir: desativado", "Silenciar", "Volume", "Fila de reprodução (1)", "Abrir Player", "Anterior", "Pausar", "Próxima", "Progresso da faixa", "Alternar tempo total e restante"];
      const mobileOrder = ["Abrir Player", "Anterior", "Pausar", "Próxima", "Progresso da faixa", "Alternar tempo total e restante", "Aleatório", "Repetir: desativado", "Silenciar", "Volume", "Fila de reprodução (1)"];
      const expected = dockWidth >= 700 ? horizontalOrder : mobileOrder;

      const entry = within(dock).getByRole("button", { name: expected[0] });
      entry.focus();
      const focused: Array<string | null> = [document.activeElement?.getAttribute("aria-label") ?? null];
      for (let index = 0; index < expected.length - 1; index += 1) {
        fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Tab" });
        focused.push(document.activeElement?.getAttribute("aria-label") ?? null);
      }
      expect(focused).toEqual(expected);
      fireEvent.click(within(dock).getByRole("button", { name: "Fila de reprodução (1)" }));
      expect(await screen.findByRole("dialog", { name: "Fila de reprodução" })).toBeVisible();
      vi.restoreAllMocks();
      unmount();
      resetMockPlayback();
    }
  });

  it("plays and enqueues from LibraryView, controls NowPlayingBar, and manages QueueDrawer", async () => {
    render(<App initialEngineMode="demo" />);

    // Initially NowPlayingBar is hidden when nothing is loaded and no error exists
    expect(screen.queryByTestId("now-playing-bar")).not.toBeInTheDocument();

    // Navigate to Biblioteca
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Dreams");
    expect(screen.getByText("Under Pressure")).toBeInTheDocument();

    // Play first track ("Dreams") via row "Tocar" button
    const playButtons = screen.getAllByRole("button", { name: "Tocar" });
    fireEvent.click(playButtons[0]);

    const bar = await screen.findByTestId("now-playing-bar");
    expect(within(bar).getByText("Dreams")).toBeInTheDocument();
    expect(within(bar).getByText("Fleetwood Mac")).toBeInTheDocument();
    expect(within(bar).getByTestId("now-playing-elapsed")).toHaveTextContent("0:00");
    expect(within(bar).getByRole("button", { name: "Alternar tempo total e restante" })).toHaveTextContent("4:17");

    // Enqueue second track ("Under Pressure") via row "Adicionar à fila"
    const enqueueButtons = screen.getAllByRole("button", { name: "Adicionar à fila" });
    fireEvent.click(enqueueButtons[1]);

    const queueTrigger = await within(bar).findByRole("button", { name: /Fila de reprodução/i });
    await waitFor(() => {
      expect(queueTrigger).toHaveTextContent("2");
    });
    expect(queueTrigger).toHaveClass("now-playing-queue-button");

    // Seek, toggle Repeat & Random, Pause & Resume
    const seekInput = within(bar).getByLabelText("Progresso da faixa");
    fireEvent.change(seekInput, { target: { value: "84" } });
    await waitFor(() => {
      expect(within(bar).getByTestId("now-playing-elapsed")).toHaveTextContent("1:24");
      expect(within(bar).getByRole("button", { name: "Alternar tempo total e restante" })).toHaveTextContent("4:17");
    });

    const repeatBtn = within(bar).getByRole("button", { name: "Repetir: desativado" });
    fireEvent.click(repeatBtn);
    const repeatQueueBtn = await within(bar).findByRole("button", { name: "Repetir: fila" });
    expect(repeatQueueBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(repeatQueueBtn);
    const repeatTrackBtn = await within(bar).findByRole("button", { name: "Repetir: faixa" });
    expect(repeatTrackBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(repeatTrackBtn);
    await within(bar).findByRole("button", { name: "Repetir: desativado" });

    const randomBtn = within(bar).getByRole("button", { name: "Aleatório" });
    fireEvent.click(randomBtn);
    await waitFor(() => expect(randomBtn).toHaveAttribute("aria-pressed", "true"));

    fireEvent.click(within(bar).getByRole("button", { name: "Pausar" }));
    await within(bar).findByRole("button", { name: "Tocar" });
    fireEvent.click(within(bar).getByRole("button", { name: "Tocar" }));
    await within(bar).findByRole("button", { name: "Pausar" });

    // Open QueueDrawer
    fireEvent.click(queueTrigger);
    const drawer = await screen.findByRole("dialog", { name: "Fila de reprodução" });
    expect(within(drawer).getByText("2 faixas na fila")).toBeInTheDocument();

    // Move "Under Pressure" up to index 0
    fireEvent.click(within(drawer).getByRole("button", { name: "Mover Under Pressure para cima" }));
    await waitFor(() => {
      const items = within(drawer).getAllByRole("listitem");
      expect(items[0]).toHaveTextContent("Under Pressure");
      expect(items[1]).toHaveTextContent("Dreams");
    });

    // Click to play "Under Pressure" from queue
    fireEvent.click(within(drawer).getByRole("button", { name: "Tocar Under Pressure" }));
    await waitFor(() => {
      expect(within(bar).getByText("Under Pressure")).toBeInTheDocument();
    });

    // Remove "Dreams" from queue
    fireEvent.click(within(drawer).getByRole("button", { name: "Remover Dreams da fila" }));
    await waitFor(() => {
      expect(within(drawer).getByText("1 faixa na fila")).toBeInTheDocument();
    });

    // Clear queue -> shows empty state and hides NowPlayingBar
    fireEvent.click(within(drawer).getByRole("button", { name: "Limpar fila" }));
    await within(drawer).findByText("Nenhuma faixa na fila.");
    await waitFor(() => {
      expect(screen.queryByTestId("now-playing-bar")).not.toBeInTheDocument();
    });
  });

  it("supports bulk play & enqueue from multi-select bar in LibraryView", async () => {
    render(<App initialEngineMode="demo" />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Dreams");

    fireEvent.click(screen.getByLabelText("Selecionar todas as filtradas"));
    const bulkRegion = await screen.findByRole("region", { name: "Ações em lote" });
    fireEvent.click(within(bulkRegion).getByRole("button", { name: "Tocar" }));

    const bar = await screen.findByTestId("now-playing-bar");
    expect(within(bar).getByText("Dreams")).toBeInTheDocument();
    await waitFor(() => {
      expect(within(bar).getByRole("button", { name: /Fila de reprodução/i })).toHaveTextContent("2");
    });
  });

  it("plays completed batch items from chat and records playback events in timeline", async () => {
    const batchJobs: DownloadJob[] = [
      {
        job_id: "done-batch-1",
        query: "Fleetwood Mac - Dreams",
        source_url: "mock://dreams",
        format: "m4a",
        status: "done",
        stage: "done",
        progress_pct: 100,
        progress: 100,
        album_batch_id: "batch-rumours",
        batchId: "batch-rumours",
        chatId: null,
        attempt: 1,
        album_title: "Rumours",
        album_artist: "Fleetwood Mac",
        track_number: 1,
        disc_number: 1,
        output_path: "Music/Fleetwood Mac/Dreams.m4a",
        error_message: null,
        created_at: new Date().toISOString(),
      },
    ];

    const engine: PrototypeEngine = {
      ...mockEngine,
      subscribeDownloads: (cb) => {
        batchJobs.forEach(cb);
        return () => {};
      },
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    // Also run a chat search & confirm a track already in library ("Under Pressure") so chatId is active
    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Under Pressure" } });
    fireEvent.submit(input.closest("form")!);

    await screen.findByText("Under Pressure (Remastered)");
    const downloadBtns = screen.getAllByRole("button", { name: /Baixar/i });
    fireEvent.click(downloadBtns[0]);
    const dialog = await screen.findByRole("dialog", { name: "Confirmar download" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirmar download" }));

    // Batch card in chat shows Tocar & Adicionar à fila
    const batchCard = await screen.findByTestId("batch-outcome-batch-rumours");
    fireEvent.click(within(batchCard).getByRole("button", { name: "Tocar" }));

    const bar = await screen.findByTestId("now-playing-bar");
    expect(within(bar).getByText("Dreams")).toBeInTheDocument();

    // Enqueue from confirmed turn summary card
    const summaryCard = await screen.findByTestId(/^turn-summary-/);
    fireEvent.click(within(summaryCard).getByRole("button", { name: "Adicionar à fila" }));

    // Timeline should include playback_started and playback_enqueued
    const activityBtn = within(summaryCard).getByRole("button", { name: /Ver atividade/i });
    fireEvent.click(activityBtn);
    await waitFor(() => {
      expect(within(summaryCard).getByText(/Reprodução iniciada/i)).toBeInTheDocument();
      expect(within(summaryCard).getByText(/Adicionada à fila/i)).toBeInTheDocument();
    });
  });

  it("configures MPD in Settings, validates loopback & music_directory, and shows warning banner with Configurar MPD", async () => {
    render(<App initialEngineMode="demo" />);

    fireEvent.click(screen.getByRole("button", { name: "Configurações" }));
    const mpdSection = await screen.findByTestId("settings-mpd-section");

    // Rejects non-loopback host
    const hostInput = within(mpdSection).getByLabelText(/Host/i);
    fireEvent.change(hostInput, { target: { value: "192.168.1.50" } });
    fireEvent.click(within(mpdSection).getByRole("button", { name: "Salvar" }));
    expect(await within(mpdSection).findByText(/Host do MPD deve usar apenas loopback/i)).toBeInTheDocument();

    // Restore valid loopback host and enter incompatible music_directory
    fireEvent.change(hostInput, { target: { value: "127.0.0.1" } });
    const musicDirInput = within(mpdSection).getByLabelText(/music_directory/i);
    fireEvent.change(musicDirInput, { target: { value: "/var/lib/mpd/music" } });
    fireEvent.click(within(mpdSection).getByRole("button", { name: "Salvar" }));

    await waitFor(() => {
      expect(screen.getByText("Configurações do MPD salvas")).toBeInTheDocument();
    });

    // Test connection -> triggers LIBRARY_OUTSIDE_MPD warning in Settings AND NowPlayingBar
    fireEvent.click(within(mpdSection).getByRole("button", { name: "Testar conexão" }));
    expect(await within(mpdSection).findByTestId("mpd-music-dir-warning")).toBeInTheDocument();

    const errorBanner = await screen.findByTestId("now-playing-error-banner");
    expect(errorBanner).toHaveTextContent("Biblioteca fora do music_directory do MPD");

    // Navigate away and click "Configurar MPD" inside NowPlayingBar
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Dreams");
    fireEvent.click(within(errorBanner).getByRole("button", { name: "Configurar MPD" }));
    await screen.findByTestId("settings-mpd-section");

    // Fix music_directory and re-test
    fireEvent.change(within(screen.getByTestId("settings-mpd-section")).getByLabelText(/music_directory/i), {
      target: { value: "/Music/Udeck" },
    });
    fireEvent.click(within(screen.getByTestId("settings-mpd-section")).getByRole("button", { name: "Salvar" }));
    await waitFor(() => {
      expect(screen.getByText("Configurações do MPD salvas")).toBeInTheDocument();
    });
    fireEvent.click(within(screen.getByTestId("settings-mpd-section")).getByRole("button", { name: "Testar conexão" }));
    await waitFor(() => {
      expect(screen.queryByTestId("mpd-music-dir-warning")).not.toBeInTheDocument();
      expect(screen.queryByTestId("now-playing-bar")).not.toBeInTheDocument();
    });

    // Simulate MPD going offline and attempting playback
    act(() => {
      setMockMpdOffline(true);
    });
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Dreams");
    fireEvent.click(screen.getAllByRole("button", { name: "Tocar" })[0]);

    const offlineBanner = await screen.findByTestId("now-playing-error-banner");
    expect(offlineBanner).toHaveTextContent("MPD indisponível");
  });

  it("renders all remaining playback actions and keeps volume available on narrow screens", async () => {
    setViewportWidth(390);
    render(<App initialEngineMode="demo" />);

    fireEvent.click(screen.getByRole("button", { name: "Expandir barra lateral" }));
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Dreams");

    fireEvent.click(screen.getAllByRole("button", { name: "Tocar" })[0]);
    const bar = await screen.findByTestId("now-playing-bar");
    expect(within(bar).getByText("Dreams")).toBeInTheDocument();
    const mobileVolume = within(bar).getByRole("slider", { name: "Volume" });
    expect(mobileVolume).toBeVisible();
    expect(mobileVolume).toHaveAttribute("min", "0");
    expect(mobileVolume).toHaveAttribute("max", "100");
    expect(mobileVolume).toHaveClass("now-playing-volume-slider");
    expect(mobileVolume).toBeVisible();
    expect(within(bar).queryByRole("button", { name: "Curtir" })).not.toBeInTheDocument();
    expect(within(bar).queryByRole("button", { name: /Manter aberto/i })).not.toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Aleatório" })).toBeVisible();
    expect(within(bar).getByRole("button", { name: "Anterior" })).toBeVisible();
    expect(within(bar).getByRole("button", { name: "Próxima" })).toBeVisible();
    expect(within(bar).getByRole("button", { name: "Silenciar" })).toBeVisible();
    expect(within(bar).getByRole("button", { name: /Fila de reprodução/i })).toBeVisible();

    fireEvent.click(within(bar).getByRole("button", { name: /Fila de reprodução/i }));
    const drawer = await screen.findByRole("dialog", { name: "Fila de reprodução" });
    expect(drawer).toHaveAttribute("data-vaul-drawer-direction", "bottom");
  });

  it("gracefully guards when custom engineOverride does not implement PlaybackEngine", async () => {
    const minimalEngine: PrototypeEngine = {
      search: vi.fn(async () => []),
      startDownload: mockEngine.startDownload,
      cancelDownload: mockEngine.cancelDownload,
      retryDownload: mockEngine.retryDownload,
      retryJob: mockEngine.retryJob,
      retryFailed: mockEngine.retryFailed,
      skipJob: mockEngine.skipJob,
      subscribeDownloads: () => () => {},
      listLibrary: async () => [],
      queryLibrary: async () => ({
        items: [],
        filtered_count: 0,
        total_count: 0,
        total_duration_sec: 0,
        next_cursor: null,
        facets: { artists: [], albums: [], genres: [], labels: [], formats: [], statuses: [] },
      }),
      listDuplicates: async () => [],
      listActivity: async () => [],
      undoActivity: mockEngine.undoActivity,
      planDuplicatesApply: mockEngine.planDuplicatesApply,
      applyDuplicatesPlan: mockEngine.applyDuplicatesPlan,
      getModelStatus: mockEngine.getModelStatus,
      startModelDownload: mockEngine.startModelDownload,
      cancelModelDownload: mockEngine.cancelModelDownload,
      deleteModel: mockEngine.deleteModel,
      unloadModel: mockEngine.unloadModel,
      updateYtdlp: mockEngine.updateYtdlp,
      listChats: async () => ({ items: [], nextCursor: null, total: 0 }),
      createChat: mockEngine.createChat,
      getChat: async () => null,
      renameChat: mockEngine.renameChat,
      deleteChat: mockEngine.deleteChat,
      listChatEvents: async () => ({ items: [], nextCursor: null }),
      setChatContext: mockEngine.setChatContext,
      updateTrackTags: mockEngine.updateTrackTags,
      bulkUpdateTags: mockEngine.bulkUpdateTags,
      listLabels: async () => [],
      suggestMetadata: async () => [],
      deleteDownloadJob: async () => {},
      clearDownloadLogs: async () => {},
      refreshLibrary: async () => [],
      removeTrackFromIndex: async () => {},
      parseIntent: mockEngine.parseIntent,
      recordIntentDiagnostic: async () => {},
      searchAlbums: mockEngine.searchAlbums,
      getAlbumTracks: mockEngine.getAlbumTracks,
      searchArtists: mockEngine.searchArtists,
      getArtistLatest: mockEngine.getArtistLatest,
      planAlbum: mockEngine.planAlbum,
      confirmAlbum: mockEngine.confirmAlbum,
      cancelBatch: mockEngine.cancelBatch,
      retryBatch: mockEngine.retryBatch,
      setLlmIntentEnabled: mockEngine.setLlmIntentEnabled,
      getChatState: async () => ({ active: null, archived: [] }),
      saveActiveThread: mockEngine.saveActiveThread,
      archiveActiveThread: async () => null,
      clearActiveThread: async () => {},
    };

    render(<App initialEngineMode="demo" engineOverride={minimalEngine} />);
    expect(screen.getByText("O que vamos ouvir?")).toBeInTheDocument();
    expect(screen.queryByTestId("now-playing-bar")).not.toBeInTheDocument();
  });

  it("implements PlaybackEngine on defaultHttpEngine and HttpEngine for /player/* endpoints", async () => {
    const methods: Array<keyof typeof defaultHttpEngine> = [
      "getPlayerState",
      "subscribePlayer",
      "play",
      "enqueue",
      "pause",
      "resume",
      "next",
      "prev",
      "seek",
      "setVolume",
      "setOptions",
      "getQueue",
      "moveQueueItem",
      "removeQueueItem",
      "clearQueue",
      "getMpdSettings",
      "saveMpdSettings",
      "testMpdConnection",
    ];
    for (const method of methods) {
      expect(typeof defaultHttpEngine[method]).toBe("function");
    }

    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const sampleState = {
      status: "play",
      trackId: "t1",
      elapsedSec: 12,
      durationSec: 200,
      volume: 80,
      repeat: false,
      random: false,
      consume: false,
      queueVersion: 1,
      errorCode: null,
      errorMessage: null,
    };

    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });

      if (url.endsWith("/player/events")) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(`event: state\ndata: ${JSON.stringify(sampleState)}\n\n`));
            controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      if (url.endsWith("/player/queue") || url.endsWith("/player/enqueue") || url.includes("/player/queue/")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.endsWith("/player/settings")) {
        return new Response(
          JSON.stringify({ socketPath: null, host: "127.0.0.1", port: 6600, hasPassword: false, musicDirectoryConfigured: true }),
          { status: 200 },
        );
      }
      if (url.endsWith("/player/test")) {
        return new Response(JSON.stringify({ ok: true, banner: "0.23.15" }), { status: 200 });
      }
      return new Response(JSON.stringify(sampleState), { status: 200 });
    });

    const http = new HttpEngine({ baseUrl: "http://127.0.0.1:8000", token: "tok-123", fetch: fetchMock });
    expect((await http.play(["t1", "t2"], 1)).trackId).toBe("t1");
    expect(await http.enqueue(["t3"], "next")).toEqual([]);
    await http.pause();
    await http.resume();
    await http.next();
    await http.prev();
    await http.seek(45);
    await http.setVolume(65);
    await http.setOptions({ repeat: true });
    await http.getQueue();
    await http.moveQueueItem(1, 0);
    await http.removeQueueItem(0);
    await http.clearQueue();
    await http.getMpdSettings();
    await http.saveMpdSettings({ host: "localhost" });
    expect((await http.testMpdConnection()).ok).toBe(true);

    const events: string[] = [];
    const unsubscribe = http.subscribePlayer((s) => events.push(`${s.status}:${s.trackId}`));
    await waitFor(() => expect(events).toContain("play:t1"));
    unsubscribe();

    expect(calls).toContainEqual({
      url: "http://127.0.0.1:8000/player/play",
      method: "POST",
      body: JSON.stringify({ trackIds: ["t1", "t2"], startIndex: 1 }),
    });
    expect(calls).toContainEqual({
      url: "http://127.0.0.1:8000/player/queue/0",
      method: "DELETE",
      body: undefined,
    });
    expect(calls.some((c) => c.url === "http://127.0.0.1:8000/player/events" && c.method === "GET")).toBe(true);
  });

  it("shows Tocar todas and always-visible per-row Tocar and cover play in LibraryView", async () => {
    render(<App initialEngineMode="demo" />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Dreams");

    // Per-row Tocar uses dedicated visible button class (not opacity-0 edit-icon class)
    const rowPlayButtons = screen.getAllByRole("button", { name: "Tocar" });
    expect(rowPlayButtons.length).toBeGreaterThan(0);
    expect(rowPlayButtons[0]).toHaveClass("library-play-icon-btn");
    expect(rowPlayButtons[0]).not.toHaveClass("library-edit-icon-btn");

    // Clicking "Tocar todas" queues and plays all visible playable tracks
    const playAllBtn = screen.getByRole("button", { name: "Tocar todas" });
    fireEvent.click(playAllBtn);

    const bar = await screen.findByTestId("now-playing-bar");
    expect(within(bar).getByText("Dreams")).toBeInTheDocument();
    await waitFor(() => {
      expect(within(bar).getByRole("button", { name: /Fila de reprodução/i })).toHaveTextContent("2");
    });

    // Clicking the 40px cover plays that individual track
    const coverPlayBtn = screen.getByRole("button", { name: "Tocar Under Pressure" });
    fireEvent.click(coverPlayBtn);
    await waitFor(() => {
      expect(within(bar).getByText("Under Pressure")).toBeInTheDocument();
      expect(within(bar).getByRole("button", { name: /Fila de reprodução/i })).toHaveTextContent("1");
    });
  });

  it("toggles between external and managed MPD modes in Configurações", async () => {
    render(<App initialEngineMode="demo" />);

    fireEvent.click(screen.getByRole("button", { name: "Configurações" }));
    const mpdSection = await screen.findByTestId("settings-mpd-section");

    const externalBtn = within(mpdSection).getByRole("button", { name: "MPD externo (do usuário)" });
    const managedBtn = within(mpdSection).getByRole("button", { name: "MPD interno (gerenciado pelo Udeck)" });

    await waitFor(() => {
      expect(externalBtn).toHaveAttribute("aria-pressed", "true");
      expect(managedBtn).toHaveAttribute("aria-pressed", "false");
    });
    expect(within(mpdSection).getByLabelText("Socket Unix (opcional)")).toBeInTheDocument();
    expect(within(mpdSection).getByLabelText("Host (apenas loopback)")).toBeInTheDocument();

    fireEvent.click(managedBtn);

    await waitFor(() => {
      expect(managedBtn).toHaveAttribute("aria-pressed", "true");
      expect(externalBtn).toHaveAttribute("aria-pressed", "false");
    });
    expect(within(mpdSection).queryByLabelText("Socket Unix (opcional)")).not.toBeInTheDocument();
    expect(within(mpdSection).queryByLabelText("Host (apenas loopback)")).not.toBeInTheDocument();
    expect(within(mpdSection).getByTestId("mpd-managed-status")).toHaveTextContent("Rodando");

    fireEvent.click(externalBtn);

    await waitFor(() => {
      expect(externalBtn).toHaveAttribute("aria-pressed", "true");
      expect(managedBtn).toHaveAttribute("aria-pressed", "false");
    });
    expect(within(mpdSection).getByLabelText("Socket Unix (opcional)")).toBeInTheDocument();
  });

  it("shows unavailable warning when managed MPD binary is missing", async () => {
    const saveSpy = vi.fn(mockEngine.saveMpdSettings);
    const customEngine: PrototypeEngine = {
      ...mockEngine,
      getMpdSettings: async () => ({
        socketPath: "~/.config/mpd/socket",
        host: "127.0.0.1",
        port: 6600,
        hasPassword: false,
        musicDirectoryConfigured: true,
        mode: "external",
        managedAvailable: false,
        managedRunning: false,
      }),
      saveMpdSettings: saveSpy,
    };

    render(<App initialEngineMode="demo" engineOverride={customEngine} />);
    fireEvent.click(screen.getByRole("button", { name: "Configurações" }));
    const mpdSection = await screen.findByTestId("settings-mpd-section");

    const managedBtn = within(mpdSection).getByRole("button", { name: "MPD interno (gerenciado pelo Udeck)" });
    fireEvent.click(managedBtn);

    const statusNote = await within(mpdSection).findByTestId("mpd-managed-status");
    expect(statusNote).toHaveTextContent("Binário mpd não encontrado no sistema");
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it("toggles compact dock expansion on core click and collapses on Escape without a pin button", async () => {
    render(<App initialEngineMode="demo" />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Dreams");
    fireEvent.click(screen.getAllByRole("button", { name: "Tocar" })[0]);

    const bar = await screen.findByTestId("now-playing-bar");
    const dock = bar.querySelector(".now-playing-dock") as HTMLElement;
    const core = bar.querySelector(".now-playing-dock-core") as HTMLElement;
    expect(dock).not.toHaveClass("is-open");
    expect(within(bar).queryByRole("button", { name: /Manter aberto/i })).not.toBeInTheDocument();

    fireEvent.click(core);
    expect(dock).toHaveClass("is-open");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(dock).not.toHaveClass("is-open");
  });
});
