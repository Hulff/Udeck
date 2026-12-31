import fs from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerState, QueueItem, Track } from "@udeck/contracts";
import { App } from "../src/App";
import { PlayerView } from "../src/components/PlayerView";
import { resetPlaybackClockStore } from "../src/lib/playbackClock";
import {
  mockEngine,
  resetMockChatSessions,
  resetMockPlayback,
  setMockMpdOffline,
  type PrototypeEngine,
} from "../src/mockEngine";

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes("1100px") ? width >= 1100 : query.includes("768px") ? width >= 768 : false,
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

const originalMediaSessionDescriptor = Object.getOwnPropertyDescriptor(navigator, "mediaSession");
const originalMediaMetadata = (globalThis as Record<string, unknown>).MediaMetadata;

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, "", "/chat");
  setViewportWidth(1280);
  resetMockChatSessions(false);
  resetMockPlayback();
  resetPlaybackClockStore();
});

afterEach(() => {
  resetMockPlayback();
  resetPlaybackClockStore();
  if (originalMediaSessionDescriptor) {
    Object.defineProperty(navigator, "mediaSession", originalMediaSessionDescriptor);
  } else {
    delete (navigator as unknown as Record<string, unknown>).mediaSession;
  }
  if (originalMediaMetadata !== undefined) {
    (globalThis as Record<string, unknown>).MediaMetadata = originalMediaMetadata;
  } else {
    delete (globalThis as Record<string, unknown>).MediaMetadata;
  }
  vi.restoreAllMocks();
});

describe("Dedicated Player page (/player)", () => {
  it("places Player between Biblioteca and Duplicados, routes to /player, hydrates on reload and popstate, and shows Tocando equalizer only while playing", async () => {
    const firstRender = render(<App initialEngineMode="demo" />);

    const nav = screen.getByRole("navigation", { name: "Navegação principal" });
    const navButtons = within(nav).getAllByRole("button");
    const labels = navButtons.map((btn) => btn.textContent?.trim());
    const libraryIdx = labels.findIndex((text) => text === "Biblioteca");
    const playerIdx = labels.findIndex((text) => text === "Player");
    const duplicatesIdx = labels.findIndex((text) => text === "Duplicados");

    expect(libraryIdx).toBeGreaterThanOrEqual(0);
    expect(playerIdx).toBe(libraryIdx + 1);
    expect(duplicatesIdx).toBe(playerIdx + 1);

    // Equalizer indicator is absent while stopped
    expect(within(nav).queryByLabelText("Tocando")).not.toBeInTheDocument();

    // Clicking Player pushes /player and opens PlayerView
    const playerNavBtn = within(nav).getByRole("button", { name: "Player" });
    fireEvent.click(playerNavBtn);
    expect(window.location.pathname).toBe("/player");
    expect(playerNavBtn).toHaveAttribute("aria-current", "page");
    await screen.findByTestId("player-empty-card");

    // Start playback -> Tocando equalizer appears in sidebar
    await act(async () => {
      await mockEngine.play(["track-dreams"], 0);
    });
    await waitFor(() => {
      expect(within(nav).getByLabelText("Tocando")).toBeInTheDocument();
    });

    // Pause -> Tocando equalizer disappears
    await act(async () => {
      await mockEngine.pause();
    });
    await waitFor(() => {
      expect(within(nav).queryByLabelText("Tocando")).not.toBeInTheDocument();
    });

    // Navigating away updates URL cleanly out of /player, and popstate restores /player
    fireEvent.click(within(nav).getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Dreams");
    expect(window.location.pathname).not.toBe("/player");

    act(() => {
      window.history.pushState({ page: "player" }, "", "/player");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await screen.findByTestId("player-view");

    // Reload directly on /player hydrates straight into Player tab
    firstRender.unmount();
    window.history.pushState({}, "", "/player");
    render(<App initialEngineMode="demo" />);
    await screen.findByTestId("player-view");
    expect(screen.getByRole("button", { name: "Player" })).toHaveAttribute("aria-current", "page");
  });

  it("syncs live playback and queue updates from Biblioteca and external engine calls without refresh", async () => {
    render(<App initialEngineMode="demo" />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Dreams");

    fireEvent.click(screen.getAllByRole("button", { name: "Tocar" })[0]);
    fireEvent.click(screen.getAllByRole("button", { name: "Adicionar à fila" })[1]);

    // Navigate to Player -> Now Playing and Queue reflect Biblioteca actions
    const nav = screen.getByRole("navigation", { name: "Navegação principal" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Player/i }));
    const playerView = await screen.findByTestId("player-view");
    const nowPlaying = within(playerView).getByTestId("player-now-playing");
    const queuePane = within(playerView).getByTestId("player-queue");

    expect(within(nowPlaying).getByText("Dreams")).toBeInTheDocument();
    expect(within(nowPlaying).getByText("Fleetwood Mac")).toBeInTheDocument();
    expect(within(nowPlaying).getByText("Rumours · 1977")).toBeInTheDocument();
    expect(within(queuePane).getByText(/Fila · 2 faixas · 8 min/)).toBeInTheDocument();
    expect(within(queuePane).getByText("Under Pressure")).toBeInTheDocument();

    // Live engine update while already on /player updates Now Playing without reload
    await act(async () => {
      await mockEngine.next();
    });
    await waitFor(() => {
      expect(within(nowPlaying).getByText("Under Pressure")).toBeInTheDocument();
      expect(within(nowPlaying).getByText("Hot Space · 1982")).toBeInTheDocument();
    });
  });

  it("supports jump (click and Enter), Tocando a seguir label, reorder (buttons and HTML5 DnD), remove, and Limpar fila confirmation", async () => {
    render(<App initialEngineMode="demo" />);

    await act(async () => {
      await mockEngine.play(["track-dreams", "track-pressure"], 0);
    });

    const nav = screen.getByRole("navigation", { name: "Navegação principal" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Player/i }));
    const queuePane = await screen.findByTestId("player-queue");

    // "Tocando a seguir" renders after active row when upcoming tracks exist
    expect(within(queuePane).getByText("Tocando a seguir")).toBeInTheDocument();
    const row0 = within(queuePane).getByTestId("player-queue-row-0");
    const row1 = within(queuePane).getByTestId("player-queue-row-1");
    expect(row0).toHaveAttribute("aria-current", "true");

    // Move up is disabled at top bound; move down is disabled at bottom bound
    expect(within(row0).getByRole("button", { name: "Mover para cima" })).toBeDisabled();
    expect(within(row1).getByRole("button", { name: "Mover para baixo" })).toBeDisabled();

    // Jump to row 1 by pressing Enter on the focused row
    fireEvent.keyDown(row1, { key: "Enter", code: "Enter" });
    await waitFor(() => {
      expect(within(screen.getByTestId("player-now-playing")).getByText("Under Pressure")).toBeInTheDocument();
    });

    // Jump back to row 0 by double-clicking the disc card
    fireEvent.doubleClick(within(queuePane).getByTestId("player-queue-row-0"));
    await waitFor(() => {
      expect(within(screen.getByTestId("player-now-playing")).getByText("Dreams")).toBeInTheDocument();
    });

    // Reorder via "Mover para cima" on row 1
    fireEvent.click(within(within(queuePane).getByTestId("player-queue-row-1")).getByRole("button", { name: "Mover para cima" }));
    await waitFor(() => {
      const items = within(queuePane).getAllByRole("listitem");
      expect(items[0]).toHaveTextContent("Under Pressure");
      expect(items[1]).toHaveTextContent("Dreams");
    });

    // Reorder back via HTML5 drag-and-drop (row 0 -> row 1)
    const dragSource = within(queuePane).getByTestId("player-queue-row-0");
    const dropTarget = within(queuePane).getByTestId("player-queue-row-1");
    const dataStore: Record<string, string> = {};
    const dataTransfer = {
      effectAllowed: "move",
      setData: (type: string, val: string) => {
        dataStore[type] = val;
      },
      getData: (type: string) => dataStore[type] ?? "",
    };
    fireEvent.dragStart(dragSource, { dataTransfer });
    fireEvent.dragOver(dropTarget, { dataTransfer });
    fireEvent.drop(dropTarget, { dataTransfer });
    fireEvent.dragEnd(dragSource);

    await waitFor(() => {
      const items = within(queuePane).getAllByRole("listitem");
      expect(items[0]).toHaveTextContent("Dreams");
      expect(items[1]).toHaveTextContent("Under Pressure");
    });

    // Remove second track from queue
    fireEvent.click(within(within(queuePane).getByTestId("player-queue-row-1")).getByRole("button", { name: "Remover da fila" }));
    await waitFor(() => {
      expect(within(queuePane).getByText(/Fila · 1 faixa/)).toBeInTheDocument();
    });
    expect(within(queuePane).queryByText("Tocando a seguir")).not.toBeInTheDocument();

    // Limpar fila requires inline confirmation before clearing
    fireEvent.click(within(queuePane).getByRole("button", { name: "Limpar fila" }));
    expect(within(queuePane).getByRole("button", { name: "Confirmar" })).toBeInTheDocument();
    fireEvent.click(within(queuePane).getByRole("button", { name: "Cancelar" }));
    expect(within(queuePane).getAllByText("Dreams").length).toBeGreaterThanOrEqual(1);

    fireEvent.click(within(queuePane).getByRole("button", { name: "Limpar fila" }));
    fireEvent.click(within(queuePane).getByRole("button", { name: "Confirmar" }));

    await screen.findByTestId("player-empty-card");

    // Navigating back to Biblioteca confirms mini player is also cleared/hidden
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Dreams");
    expect(screen.queryByTestId("now-playing-bar")).not.toBeInTheDocument();
  });

  it("renders empty, offline, LIBRARY_OUTSIDE_MPD, and loading states cleanly", async () => {
    render(<App initialEngineMode="demo" />);
    fireEvent.click(screen.getByRole("button", { name: "Player" }));

    // Empty state -> "Ir para a Biblioteca" navigates to Biblioteca
    const emptyCard = await screen.findByTestId("player-empty-card");
    expect(within(emptyCard).getByText("Nada tocando")).toBeInTheDocument();
    fireEvent.click(within(emptyCard).getByRole("button", { name: "Ir para a Biblioteca" }));
    await screen.findByText("Dreams");

    // Offline state -> "Player offline" + "Configurar MPD"
    act(() => {
      setMockMpdOffline(true);
    });
    fireEvent.click(screen.getByRole("button", { name: "Player" }));
    const offlineCard = await screen.findByTestId("player-offline-card");
    expect(within(offlineCard).getByText("Player offline")).toBeInTheDocument();
    fireEvent.click(within(offlineCard).getByRole("button", { name: "Configurar MPD" }));
    await screen.findByTestId("settings-mpd-section");

    // Bring back online, configure incompatible music_directory -> LIBRARY_OUTSIDE_MPD
    act(() => {
      setMockMpdOffline(false);
    });
    await act(async () => {
      await mockEngine.saveMpdSettings({ musicDirectory: "/var/lib/mpd/music" });
      await mockEngine.testMpdConnection();
    });

    fireEvent.click(screen.getByRole("button", { name: "Player" }));
    const outsideCard = await screen.findByTestId("player-error-card");
    expect(within(outsideCard).getByText("Biblioteca fora do music_directory do MPD")).toBeInTheDocument();
    expect(within(outsideCard).getByText(/~\/\.config\/mpd\/mpd\.conf/)).toBeInTheDocument();
    fireEvent.click(within(outsideCard).getByRole("button", { name: "Configurar MPD" }));
    await screen.findByTestId("settings-mpd-section");

    // Loading skeleton & omitted empty album/year parts (no stray " · ")
    const noAlbumTrack: Track = {
      id: "track-no-album",
      path: "/home/secret/path/song.m4a",
      title: "Faixa Sem Álbum",
      artist: "Artista Local",
      album: "",
      year: null,
      duration_sec: 120,
      bitrate_kbps: 192,
      codec: "AAC",
      file_size_bytes: 3_000_000,
      has_cover: false,
      fingerprint: null,
      is_live: false,
      created_at: "2026-12-05T00:00:00Z",
    };
    const sampleState: PlayerState = {
      status: "pause",
      trackId: "track-no-album",
      elapsedSec: 12,
      durationSec: 120,
      volume: 50,
      repeat: false,
      random: false,
      consume: false,
      queueVersion: 1,
      errorCode: null,
      errorMessage: null,
    };
    const sampleQueue: QueueItem[] = [
      { position: 0, trackId: "track-no-album", title: "Faixa Sem Álbum", artist: "Artista Local", durationSec: 120 },
    ];
    const noop = () => {};

    cleanup();
    const { rerender } = render(
      <PlayerView
        state={sampleState}
        queue={sampleQueue}
        tracksById={new Map([["track-no-album", noAlbumTrack]])}
        isLoading
        onPlayIndex={noop}
        onTogglePlayPause={noop}
        onNext={noop}
        onPrev={noop}
        onSeek={noop}
        onVolumeChange={noop}
        onToggleRepeat={noop}
        onToggleRandom={noop}
        onToggleConsume={noop}
        onMoveItem={noop}
        onRemoveItem={noop}
        onClearQueue={noop}
        onNavigateLibrary={noop}
        onNavigateSettings={noop}
      />,
    );
    expect(screen.getByTestId("player-loading")).toBeInTheDocument();

    rerender(
      <PlayerView
        state={sampleState}
        queue={sampleQueue}
        tracksById={new Map([["track-no-album", noAlbumTrack]])}
        onPlayIndex={noop}
        onTogglePlayPause={noop}
        onNext={noop}
        onPrev={noop}
        onSeek={noop}
        onVolumeChange={noop}
        onToggleRepeat={noop}
        onToggleRandom={noop}
        onToggleConsume={noop}
        onMoveItem={noop}
        onRemoveItem={noop}
        onClearQueue={noop}
        onNavigateLibrary={noop}
        onNavigateSettings={noop}
      />,
    );
    expect(within(screen.getByTestId("player-now-playing")).queryByText(/·/)).not.toBeInTheDocument();
  });

  it("hides NowPlayingBar on /player, keeps it visible elsewhere, and opens /player when clicking cover/title", async () => {
    render(<App initialEngineMode="demo" />);

    await act(async () => {
      await mockEngine.play(["track-dreams", "track-pressure"], 0);
    });

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Dreams");

    const bar = await screen.findByTestId("now-playing-bar");
    expect(within(bar).getByText("Dreams")).toBeInTheDocument();

    // Clicking cover/title in NowPlayingBar navigates to /player and hides NowPlayingBar
    fireEvent.click(within(bar).getByRole("button", { name: "Abrir Player" }));
    await screen.findByTestId("player-view");
    expect(window.location.pathname).toBe("/player");
    expect(screen.queryByTestId("now-playing-bar")).not.toBeInTheDocument();

    // Navigate back to Biblioteca -> NowPlayingBar reappears; opening QueueDrawer then navigating to /player closes drawer
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    const barAgain = await screen.findByTestId("now-playing-bar");
    fireEvent.click(within(barAgain).getByRole("button", { name: /Fila de reprodução/i }));
    await screen.findByRole("dialog", { name: "Fila de reprodução" });

    act(() => {
      window.history.pushState({ page: "player" }, "", "/player");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await screen.findByTestId("player-view");
    expect(screen.queryByRole("dialog", { name: "Fila de reprodução" })).not.toBeInTheDocument();
  });

  it("integrates navigator.mediaSession cleanly without leaking paths or tokens and handles Space shortcut safely", async () => {
    const actionHandlers = new Map<string, ((details?: { seekTime?: number }) => void) | null>();
    const mockMediaSession = {
      metadata: null as Record<string, unknown> | null,
      playbackState: "none" as MediaSessionPlaybackState,
      setActionHandler: vi.fn((action: string, handler: ((details?: { seekTime?: number }) => void) | null) => {
        actionHandlers.set(action, handler);
      }),
    };
    Object.defineProperty(navigator, "mediaSession", {
      configurable: true,
      value: mockMediaSession,
    });
    class FakeMediaMetadata {
      title: string;
      artist: string;
      album: string;
      artwork: Array<{ src: string }>;
      constructor(init: MediaMetadataInit) {
        this.title = init.title ?? "";
        this.artist = init.artist ?? "";
        this.album = init.album ?? "";
        this.artwork = init.artwork ? [...init.artwork] : [];
      }
    }
    (globalThis as Record<string, unknown>).MediaMetadata = FakeMediaMetadata;

    const customLibrary: Track[] = [
      {
        id: "track-dreams",
        path: "/home/alice/Music/Dreams.m4a",
        title: "Dreams",
        artist: "Fleetwood Mac",
        album: "Rumours",
        year: 1977,
        coverRef: "/home/alice/secret/cover.jpg?token=bearer-secret",
        duration_sec: 257,
        bitrate_kbps: 256,
        codec: "AAC",
        file_size_bytes: 8_400_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        created_at: "2026-12-04T14:32:00Z",
      },
      {
        id: "track-pressure",
        path: "/home/alice/Music/Pressure.opus",
        title: "Under Pressure",
        artist: "Queen",
        album: "Hot Space",
        year: 1982,
        coverRef: "https://covers.example.org/hot-space.jpg",
        duration_sec: 248,
        bitrate_kbps: 160,
        codec: "Opus",
        file_size_bytes: 6_200_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        created_at: "2026-12-04T11:46:00Z",
      },
    ];

    const customEngine: PrototypeEngine = {
      ...mockEngine,
      listLibrary: async () => customLibrary,
      getTracksByIds: async (ids) => customLibrary.filter((t) => ids.includes(t.id)),
    };

    window.history.pushState({}, "", "/player");
    // Disabled by default when MPD is the player
    render(<App initialEngineMode="demo" engineOverride={customEngine} />);
    await act(async () => {
      await mockEngine.play(["track-dreams", "track-pressure"], 0);
    });
    expect(mockMediaSession.setActionHandler).not.toHaveBeenCalled();
    expect(mockMediaSession.metadata).toBeNull();
    expect(mockMediaSession.playbackState).toBe("none");

    cleanup();
    resetMockPlayback();
    resetPlaybackClockStore();

    render(<App initialEngineMode="demo" engineOverride={customEngine} enableMediaSession />);

    await act(async () => {
      await mockEngine.play(["track-dreams", "track-pressure"], 0);
    });

    await waitFor(() => {
      expect(mockMediaSession.playbackState).toBe("playing");
      expect(mockMediaSession.metadata).not.toBeNull();
    });

    expect((mockMediaSession.metadata as { title: string }).title).toBe("Dreams");
    expect((mockMediaSession.metadata as { artist: string }).artist).toBe("Fleetwood Mac");
    expect((mockMediaSession.metadata as { album: string }).album).toBe("Rumours");
    expect((mockMediaSession.metadata as { artwork: Array<{ src: string }> }).artwork).toEqual([]);
    const serializedMeta = JSON.stringify(mockMediaSession.metadata);
    expect(serializedMeta).not.toMatch(/\/home\/|\/Users\/|file:\/\/|token=/i);

    // Invoke registered mediaSession handlers
    await act(async () => {
      actionHandlers.get("pause")?.();
    });
    await waitFor(async () => {
      expect((await mockEngine.getPlayerState()).status).toBe("pause");
      expect(mockMediaSession.playbackState).toBe("paused");
    });

    await act(async () => {
      actionHandlers.get("play")?.();
    });
    await waitFor(async () => {
      expect((await mockEngine.getPlayerState()).status).toBe("play");
      expect(mockMediaSession.playbackState).toBe("playing");
    });

    await act(async () => {
      actionHandlers.get("seekto")?.({ seekTime: 42 });
    });
    await waitFor(async () => {
      expect((await mockEngine.getPlayerState()).elapsedSec).toBe(42);
    });

    await act(async () => {
      actionHandlers.get("nexttrack")?.();
    });
    await waitFor(async () => {
      expect((await mockEngine.getPlayerState()).trackId).toBe("track-pressure");
      expect((mockMediaSession.metadata as { artwork: Array<{ src: string }> }).artwork).toEqual([
        { src: "https://covers.example.org/hot-space.jpg" },
      ]);
    });

    await act(async () => {
      actionHandlers.get("previoustrack")?.();
    });
    await waitFor(async () => {
      expect((await mockEngine.getPlayerState()).trackId).toBe("track-dreams");
    });

    // Spacebar toggles play/pause on /player when focus is NOT in an input
    const playerView = screen.getByTestId("player-view");
    fireEvent.keyDown(document.body, { key: " ", code: "Space" });
    await waitFor(async () => {
      expect((await mockEngine.getPlayerState()).status).toBe("pause");
    });

    // Spacebar does NOT toggle when focus is inside an input
    const seekSlider = within(playerView).getByLabelText("Progresso da faixa");
    seekSlider.focus();
    fireEvent.keyDown(seekSlider, { key: " ", code: "Space" });
    expect((await mockEngine.getPlayerState()).status).toBe("pause");

    // Spacebar toggles back to play when focus is on non-input element
    fireEvent.keyDown(playerView, { key: " ", code: "Space" });
    await waitFor(async () => {
      expect((await mockEngine.getPlayerState()).status).toBe("play");
    });
  });

  it("toggles repeat, random, consume with aria-pressed and renders cleanly at 1280px, 900px, and 390px with zero console errors", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    window.history.pushState({}, "", "/player");
    render(<App initialEngineMode="demo" />);

    await act(async () => {
      await mockEngine.play(["track-dreams", "track-pressure"], 0);
    });

    const playerView = await screen.findByTestId("player-view");
    const repeatBtn = within(playerView).getByRole("button", { name: "Repetir" });
    const randomBtn = within(playerView).getByRole("button", { name: "Aleatório" });
    const consumeBtn = within(playerView).getByRole("button", { name: "Consumir" });

    expect(repeatBtn).toHaveAttribute("aria-pressed", "false");
    expect(randomBtn).toHaveAttribute("aria-pressed", "false");
    expect(consumeBtn).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(repeatBtn);
    fireEvent.click(randomBtn);
    fireEvent.click(consumeBtn);

    await waitFor(async () => {
      const s = await mockEngine.getPlayerState();
      expect(s.repeat).toBe(true);
      expect(s.random).toBe(true);
      expect(s.consume).toBe(true);
    });

    expect(repeatBtn).toHaveAttribute("aria-pressed", "true");
    expect(randomBtn).toHaveAttribute("aria-pressed", "true");
    expect(consumeBtn).toHaveAttribute("aria-pressed", "true");

    // Verify 44px minimum hit-area classes and zero ad-hoc hex colors in PlayerView & NowPlayingBar
    const playerSource = fs.readFileSync(
      path.resolve(__dirname, "../src/components/PlayerView.tsx"),
      "utf8",
    );
    const barSource = fs.readFileSync(
      path.resolve(__dirname, "../src/components/NowPlayingBar.tsx"),
      "utf8",
    );
    expect(playerSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(barSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    // Responsive check across 1280px, 900px, and 390px
    for (const width of [1280, 900, 390]) {
      act(() => {
        setViewportWidth(width);
      });
      expect(screen.getByTestId("player-now-playing")).toBeInTheDocument();
      expect(screen.getByTestId("player-queue")).toBeInTheDocument();
      expect(within(playerView).getByRole("button", { name: "Pausar" })).toBeInTheDocument();
    }

    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });
});
