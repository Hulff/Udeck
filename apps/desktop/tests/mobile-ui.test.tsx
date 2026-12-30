import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { App } from "../src/App";
import { ChatMessageList } from "../src/components/ChatMessageList";
import { DownloadQueuePanel } from "../src/components/DownloadQueuePanel";
import { MobileAlbumsView } from "../src/components/mobile/MobileAlbumsView";
import { MobileBottomNav } from "../src/components/mobile/MobileBottomNav";
import { MobileFullPlayer } from "../src/components/mobile/MobileFullPlayer";
import { MobileLibraryControls } from "../src/components/mobile/MobileLibraryControls";
import { MobileQueueSheet } from "../src/components/mobile/MobileQueueSheet";
import { MobileSheet } from "../src/components/mobile/MobileSheet";
import { MobileTrackRow } from "../src/components/mobile/MobileTrackRow";
import { PlayerPod } from "../src/components/mobile/PlayerPod";
import { TrackTagEditorDrawer } from "../src/components/TrackTagEditorDrawer";
import { groupTracksByAlbum } from "../src/lib/libraryViews";
import { formatErrorLog, notify } from "../src/lib/notify";
import { playbackClockStore, resetPlaybackClockStore, usePlaybackMeta } from "../src/lib/playbackClock";
import { partitionDuplicateEnqueueIds } from "../src/lib/queueHelpers";
import { mockEngine } from "../src/mockEngine";

function mockMobileMatchMedia() {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("767px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function makeTrack(id = "track-1"): Track {
  return {
    id,
    path: `Music/Artist/${id}.m4a`,
    title: "Test Track",
    artist: "Test Artist",
    album: "Test Album",
    album_artist: "Test Artist",
    albumArtist: "Test Artist",
    track_number: 1,
    trackNumber: 1,
    year: 2024,
    genre: "Rock",
    labels: [],
    tagsComplete: true,
    duration_sec: 210,
    bitrate_kbps: 256,
    codec: "AAC",
    file_size_bytes: 6_000_000,
    has_cover: false,
    fingerprint: "fp-1",
    is_live: false,
    created_at: "2026-12-04T12:00:00Z",
  };
}

describe("Phase 19 Mobile UI & Quick mode", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetPlaybackClockStore();
  });

  it("playbackClockStore.syncSnapshot ignores already-applied stale snapshots so mounting views do not rewind elapsed time", () => {
    const firstSnapshot = {
      status: "play" as const,
      trackId: "track-dreams",
      songId: "song-1",
      elapsedSec: 10,
      durationSec: 200,
      volume: 78,
      repeat: false,
      single: false,
      random: false,
      consume: false,
      queueVersion: 1,
      errorCode: null,
      errorMessage: null,
    };

    act(() => {
      playbackClockStore.applySnapshot(firstSnapshot, 1000);
      playbackClockStore.commitSeekDrag(45, 5000);
    });
    expect(playbackClockStore.getSnapshot().elapsedSec).toBe(45);

    act(() => {
      playbackClockStore.syncSnapshot(firstSnapshot, 6000);
    });
    expect(playbackClockStore.getSnapshot().elapsedSec).toBe(45);
  });

  it("usePlaybackMeta does not re-render when only elapsedSec or nowMs ticks", () => {
    let renders = 0;
    function MetaProbe() {
      renders += 1;
      const meta = usePlaybackMeta();
      return <span data-testid="meta-state">{meta.state}</span>;
    }

    render(<MetaProbe />);
    expect(renders).toBe(1);

    act(() => {
      playbackClockStore.applySnapshot(
        {
          status: "play",
          trackId: "track-dreams",
          songId: "song-1",
          elapsedSec: 10,
          durationSec: 200,
          volume: 78,
          repeat: false,
          single: false,
          random: false,
          consume: false,
          queueVersion: 1,
          errorCode: null,
          errorMessage: null,
        },
        1000,
      );
    });
    expect(renders).toBe(2);

    act(() => {
      playbackClockStore.applySnapshot(
        {
          status: "play",
          trackId: "track-dreams",
          songId: "song-1",
          elapsedSec: 11,
          durationSec: 200,
          volume: 78,
          repeat: false,
          single: false,
          random: false,
          consume: false,
          queueVersion: 1,
          errorCode: null,
          errorMessage: null,
        },
        2000,
      );
    });
    expect(renders).toBe(2);
  });

  it("MobileTrackRow triggers long-press selection after 420ms and cancels on pointerMove > 10px", () => {
    vi.useFakeTimers();
    const onLongPressSelect = vi.fn();
    const onPlay = vi.fn();
    const track = makeTrack();

    const { rerender } = render(
      <MobileTrackRow
        track={track}
        offsetY={0}
        isSelected={false}
        isCurrentTrack={false}
        selectionMode={false}
        durationLabel="3:30"
        onPlay={onPlay}
        onToggleSelect={vi.fn()}
        onLongPressSelect={onLongPressSelect}
        onOpenActions={vi.fn()}
      />,
    );

    const row = screen.getByTestId("mobile-track-row");
    fireEvent.pointerDown(row, { clientX: 20, clientY: 20, button: 0, pointerType: "touch" });
    fireEvent.pointerMove(row, { clientX: 20, clientY: 45 });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(onLongPressSelect).not.toHaveBeenCalled();

    rerender(
      <MobileTrackRow
        track={track}
        offsetY={0}
        isSelected={false}
        isCurrentTrack={false}
        selectionMode={false}
        durationLabel="3:30"
        onPlay={onPlay}
        onToggleSelect={vi.fn()}
        onLongPressSelect={onLongPressSelect}
        onOpenActions={vi.fn()}
      />,
    );

    fireEvent.pointerDown(row, { clientX: 20, clientY: 20, button: 0, pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(430);
    });
    expect(onLongPressSelect).toHaveBeenCalledWith("track-1");
  });

  it("MobileBottomNav renders all 5 tabs", () => {
    render(<MobileBottomNav activeTab="library" onSelect={vi.fn()} />);
    for (const label of ["Chat", "Biblioteca", "Downloads", "Organizar", "Histórico"]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }
  });

  it("Quick mode searches top 5 YouTube tracks directly without calling parseIntent", async () => {
    const searchSpy = vi.fn(mockEngine.search);
    const parseIntentSpy = vi.fn(mockEngine.parseIntent);
    const engine = {
      ...mockEngine,
      search: searchSpy,
      parseIntent: parseIntentSpy,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} enableMediaSession={false} />);

    const input = await screen.findByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Under Pressure Queen" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalled();
    });
    expect(searchSpy).toHaveBeenCalledWith("Under Pressure Queen", 5, expect.anything(), undefined, expect.anything());
    expect(parseIntentSpy).not.toHaveBeenCalled();
  });

  it("Quick mode surfaces backend error message and step when search rejects with raw string", async () => {
    const engine = {
      ...mockEngine,
      search: vi.fn(async () => {
        throw "yt-dlp falhou: network timeout";
      }),
    };

    render(<App initialEngineMode="demo" engineOverride={engine} enableMediaSession={false} />);

    const input = await screen.findByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "Queen" } });
    fireEvent.submit(input.closest("form")!);

    expect((await screen.findAllByText("yt-dlp falhou: network timeout")).length).toBeGreaterThan(0);
  });

  it("Mobile Downloads tab renders .mobile-downloads-page container", async () => {
    mockMobileMatchMedia();
    render(<App initialEngineMode="demo" engineOverride={mockEngine} enableMediaSession={false} />);

    const downloadsBtn = await screen.findByRole("button", { name: "Downloads" });
    fireEvent.click(downloadsBtn);

    await waitFor(() => {
      expect(document.querySelector(".mobile-downloads-page")).not.toBeNull();
    });
  });

  it("MobileTrackRow triggers swipe-right enqueue and swipe-left actions", () => {
    const onSwipeEnqueue = vi.fn();
    const onOpenActions = vi.fn();
    const track = makeTrack();

    render(
      <MobileTrackRow
        track={track}
        offsetY={0}
        isSelected={false}
        isCurrentTrack={false}
        selectionMode={false}
        durationLabel="3:30"
        onPlay={vi.fn()}
        onToggleSelect={vi.fn()}
        onLongPressSelect={vi.fn()}
        onOpenActions={onOpenActions}
        onSwipeEnqueue={onSwipeEnqueue}
      />,
    );

    const row = screen.getByTestId("mobile-track-row");
    fireEvent.pointerDown(row, { clientX: 20, clientY: 20, button: 0, pointerType: "touch" });
    fireEvent.pointerMove(row, { clientX: 120, clientY: 22 });
    fireEvent.pointerUp(row, { clientX: 120, clientY: 22 });
    expect(onSwipeEnqueue).toHaveBeenCalledWith(track);

    fireEvent.pointerDown(row, { clientX: 200, clientY: 20, button: 0, pointerType: "touch" });
    fireEvent.pointerMove(row, { clientX: 90, clientY: 22 });
    fireEvent.pointerUp(row, { clientX: 90, clientY: 22 });
    expect(onOpenActions).toHaveBeenCalledWith(track);
  });

  it("MobileAlbumsView opens an album and starts playback for its tracks", () => {
    const tracks = [makeTrack("c-1"), makeTrack("c-2")];
    const onPlayTracks = vi.fn();

    render(
      <MobileAlbumsView
        tracks={tracks}
        activeTrackId={null}
        onPlayTracks={onPlayTracks}
        onOpenActions={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("mobile-album-card"));
    fireEvent.click(screen.getByRole("button", { name: "Tocar álbum" }));
    expect(onPlayTracks).toHaveBeenCalledWith(["c-1", "c-2"], 0);
  });

  it("PlayerPod opens PodCard on 450ms long-press and expands FullPlayer on tap", () => {
    vi.useFakeTimers();
    const onExpand = vi.fn();
    const onOpenQueue = vi.fn();

    render(
      <PlayerPod
        title="Test Track"
        artist="Test Artist"
        durationSec={210}
        isPlaying={true}
        queueCount={3}
        onTogglePlayPause={vi.fn()}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onExpand={onExpand}
        onOpenQueue={onOpenQueue}
      />,
    );

    const bubble = screen.getByTestId("pod-bubble");
    fireEvent.pointerDown(bubble, { clientX: 350, clientY: 700, button: 0, pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(460);
    });
    expect(screen.getByTestId("pod-card")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Abrir fila (3)" }));
    expect(onOpenQueue).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("pod-card")).toBeNull();

    const bubbleAgain = screen.getByTestId("pod-bubble");
    fireEvent.pointerDown(bubbleAgain, { clientX: 350, clientY: 700, button: 0, pointerType: "touch" });
    fireEvent.pointerUp(bubbleAgain, { clientX: 350, clientY: 700 });
    fireEvent.click(bubbleAgain);
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(onExpand).toHaveBeenCalledTimes(1);
  });

  it("MobileFullPlayer enters Focus Mode via Maximize2 or 5000ms timer and WakeShield absorbs first tap", () => {
    vi.useFakeTimers();
    const onPrev = vi.fn();

    render(
      <MobileFullPlayer
        open={true}
        onClose={vi.fn()}
        title="Test Track"
        artist="Test Artist"
        durationSec={210}
        isPlaying={true}
        status="play"
        random={false}
        repeatMode="off"
        consume={false}
        queue={[{ trackId: "t1", title: "Test Track", artist: "Test Artist", durationSec: 210 }]}
        activeTrackId="t1"
        onTogglePlayPause={vi.fn()}
        onPrev={onPrev}
        onNext={vi.fn()}
        onSeek={vi.fn()}
        onToggleRandom={vi.fn()}
        onToggleRepeat={vi.fn()}
        onToggleConsume={vi.fn()}
        onPlayIndex={vi.fn()}
        onMoveQueueItem={vi.fn()}
        onRemoveQueueItem={vi.fn()}
        onClearQueue={vi.fn()}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(5050);
    });

    const shield = screen.getByTestId("wake-shield");
    expect(screen.getByTestId("mobile-full-player")).toHaveClass("is-idle-focus");

    fireEvent.pointerDown(shield);
    expect(screen.queryByTestId("wake-shield")).toBeNull();
    expect(screen.getByTestId("mobile-full-player")).not.toHaveClass("is-idle-focus");
    expect(onPrev).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Modo foco" }));
    expect(screen.getByTestId("wake-shield")).toBeInTheDocument();
  });

  it("MobileQueueSheet supports consume toggle, reorder, remove, and clear", () => {
    const onToggleConsume = vi.fn();
    const onMoveItem = vi.fn();
    const onRemoveItem = vi.fn();
    const onClearQueue = vi.fn();

    render(
      <MobileQueueSheet
        open={true}
        onClose={vi.fn()}
        queue={[
          { trackId: "t1", title: "One", artist: "A", durationSec: 120 },
          { trackId: "t2", title: "Two", artist: "B", durationSec: 180 },
        ]}
        activeTrackId="t1"
        consume={false}
        onToggleConsume={onToggleConsume}
        onPlayIndex={vi.fn()}
        onMoveItem={onMoveItem}
        onRemoveItem={onRemoveItem}
        onClearQueue={onClearQueue}
      />,
    );

    expect(screen.getByText("Tocando a seguir")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Consumir" }));
    expect(onToggleConsume).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Mover Two para cima" }));
    expect(onMoveItem).toHaveBeenCalledWith(1, 0);

    fireEvent.click(screen.getByRole("button", { name: "Remover Two da fila" }));
    expect(onRemoveItem).toHaveBeenCalledWith(1);

    fireEvent.click(screen.getByRole("button", { name: "Limpar fila" }));
    expect(onClearQueue).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("queue-sheet-clear-confirm-btn"));
    expect(onClearQueue).toHaveBeenCalledTimes(1);
  });

  it("partitionDuplicateEnqueueIds blocks tracks already in queue, currently playing, or repeated in batch", () => {
    const res = partitionDuplicateEnqueueIds(
      ["t1", "t2", "t3", "t3", "t4"],
      [
        { trackId: "t2", title: "Two", artist: "B", durationSec: 180 },
      ],
      "t1",
    );
    expect(res.toAdd).toEqual(["t3", "t4"]);
    expect(res.duplicateCount).toBe(3);
  });

  it("MobileTrackRow swiping right >= 40% triggers onSwipeEnqueue and resets, < 40% does not", () => {
    const onSwipeEnqueue = vi.fn();
    const track = makeTrack("swipe-1");
    render(
      <MobileTrackRow
        track={track}
        offsetY={0}
        isSelected={false}
        isCurrentTrack={false}
        selectionMode={false}
        durationLabel="3:30"
        onPlay={vi.fn()}
        onToggleSelect={vi.fn()}
        onLongPressSelect={vi.fn()}
        onOpenActions={vi.fn()}
        onSwipeEnqueue={onSwipeEnqueue}
      />,
    );

    const row = screen.getByTestId("mobile-track-row");
    Object.defineProperty(row, "clientWidth", { value: 300, configurable: true });

    // Below 40% (120px): 60px should not trigger
    fireEvent.pointerDown(row, { pointerId: 1, button: 0, clientX: 0, clientY: 10 });
    fireEvent.pointerMove(row, { pointerId: 1, clientX: 60, clientY: 10 });
    fireEvent.pointerUp(row, { pointerId: 1, clientX: 60, clientY: 10 });
    expect(onSwipeEnqueue).not.toHaveBeenCalled();

    // Above 40% (120px): 135px should trigger
    fireEvent.pointerDown(row, { pointerId: 2, button: 0, clientX: 0, clientY: 10 });
    fireEvent.pointerMove(row, { pointerId: 2, clientX: 135, clientY: 10 });
    expect(screen.getByText("Adicionar à fila")).toBeInTheDocument();
    fireEvent.pointerUp(row, { pointerId: 2, clientX: 135, clientY: 10 });
    expect(onSwipeEnqueue).toHaveBeenCalledWith(track);
  });

  it("MobileLibraryControls exposes the current view modes and MobileAlbumsView groups by album", () => {
    const onViewModeChange = vi.fn();
    render(
      <MobileLibraryControls
        searchDraft=""
        onSearchChange={vi.fn()}
        activeGroupCount={0}
        onOpenFilters={vi.fn()}
        sortLabel="Mais recentes"
        onOpenSort={vi.fn()}
        viewMode="albums"
        onViewModeChange={onViewModeChange}
        incompleteCount={0}
        onClickIncompleteTags={vi.fn()}
        summaryText="2 faixas"
        loading={false}
        canPlayFiltered={true}
        collapsed={false}
        selectedCount={0}
        onEditSelected={vi.fn()}
        onClearSelected={vi.fn()}
      />,
    );

    for (const [label, mode] of [
      ["Lista", "list"],
      ["Álbuns", "albums"],
      ["Grade", "grid"],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name: label }));
      expect(onViewModeChange).toHaveBeenLastCalledWith(mode);
    }

    const t1 = { ...makeTrack("a1"), title: "Second", track_number: 2, album: "Currents", artist: "Tame Impala" };
    const t2 = { ...makeTrack("a2"), title: "First", track_number: 1, album: "Currents", artist: "Tame Impala" };
    render(
      <MobileAlbumsView
        tracks={[t1, t2]}
        activeTrackId={null}
        onPlayTracks={vi.fn()}
        onEnqueueTracks={vi.fn()}
        onOpenActions={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("mobile-album-card"));
    const sheet = screen.getByTestId("mobile-album-sheet");
    expect(sheet).toBeInTheDocument();
    const text = sheet.textContent ?? "";
    expect(text.indexOf("First")).toBeLessThan(text.indexOf("Second"));
  });

  it("renders notifications page inside .content-scroll on mobile without an empty scroll gap", async () => {
    mockMobileMatchMedia();
    const { container } = render(<App />);

    const bellBtn = await screen.findByRole("button", { name: /^Notificações/i });
    fireEvent.click(bellBtn);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: "Notificações" })).toBeInTheDocument();
    });

    const contentScroll = container.querySelector(".content-scroll");
    expect(contentScroll).not.toBeNull();
    expect(contentScroll?.textContent).toContain("Alertas");
    expect(contentScroll?.textContent).toContain("Notificações");
  });

  it("groupTracksByAlbum strips - Topic and puts artist-as-album tracks into Sem álbum", () => {
    const t1 = { ...makeTrack("top-1"), artist: "Zacch Zacchur - Topic", album: "Zacch Zacchur - Topic" };
    const t2 = {
      ...makeTrack("top-2"),
      artist: "M4rkim",
      album: "M4rkim",
      year: null,
      track_number: undefined,
      trackNumber: undefined,
    };
    const t3 = { ...makeTrack("alb-1"), title: "Let It Happen", artist: "Tame Impala", album: "Currents" };
    const t4 = { ...makeTrack("alb-2"), title: "Nangs", artist: "Tame Impala", album: "Currents" };
    const groups = groupTracksByAlbum([t1, t2, t3, t4]);
    expect(groups.map((g) => g.title)).toEqual(["Currents", "Sem álbum"]);
    expect(groups[1].tracks).toHaveLength(2);
  });

  it("MobileAlbumsView exposes Editar álbum and track multi-select inside album sheet", () => {
    const onEditTracks = vi.fn();
    const t1 = { ...makeTrack("m1"), title: "Track 1", track_number: 1, album: "Currents", artist: "Tame Impala" };
    const t2 = { ...makeTrack("m2"), title: "Track 2", track_number: 2, album: "Currents", artist: "Tame Impala" };
    render(
      <MobileAlbumsView
        tracks={[t1, t2]}
        activeTrackId={null}
        onPlayTracks={vi.fn()}
        onEnqueueTracks={vi.fn()}
        onOpenActions={vi.fn()}
        onEditTracks={onEditTracks}
      />,
    );

    fireEvent.click(screen.getByTestId("mobile-album-card"));
    fireEvent.click(screen.getByRole("button", { name: /^editar$/i }));
    fireEvent.click(screen.getByRole("button", { name: /editar faixas individualmente/i }));
    expect(onEditTracks).toHaveBeenCalledWith([t1, t2]);
  });

  it("TrackTagEditorDrawer formats content:// URI to basename and hides title/trackNumber in bulk mode", () => {
    const t1 = {
      ...makeTrack("b1"),
      path: "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2F01.%20Song.m4a",
    };
    const t2 = { ...makeTrack("b2"), title: "Other" };

    const { unmount } = render(
      <TrackTagEditorDrawer
        tracks={[t1]}
        suggestMetadata={vi.fn().mockResolvedValue([])}
        onClose={vi.fn()}
        onSaveSingle={vi.fn()}
        onRequestBulkConfirm={vi.fn()}
      />,
    );
    expect(screen.getByText("01. Song.m4a")).toBeInTheDocument();
    expect(screen.getByLabelText("Título")).toBeInTheDocument();
    expect(screen.getByLabelText("Faixa")).toBeInTheDocument();
    unmount();

    render(
      <TrackTagEditorDrawer
        tracks={[t1, t2]}
        suggestMetadata={vi.fn().mockResolvedValue([])}
        onClose={vi.fn()}
        onSaveSingle={vi.fn()}
        onRequestBulkConfirm={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText("Título")).toBeNull();
    expect(screen.queryByLabelText("Faixa")).toBeNull();
    expect(screen.getByLabelText("Álbum")).toBeInTheDocument();
  });

  it("PlayerPod places bubble above bottom nav clearance", () => {
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    render(
      <PlayerPod
        title="Track"
        artist="Artist"
        isPlaying={false}
        queueCount={1}
        onTogglePlayPause={vi.fn()}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onExpand={vi.fn()}
        onOpenQueue={vi.fn()}
      />,
    );
    const bubble = screen.getByTestId("pod-bubble");
    const match = bubble.style.transform.match(/translate3d\([^,]+,\s*([\d.]+)px/);
    const y = match ? Number(match[1]) : 999;
    expect(y).toBeLessThanOrEqual(800 - 116 - 52);
  });

  it("captures error logs in Notifications and copies individual or all logs to clipboard", async () => {
    mockMobileMatchMedia();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    notify.clearHistory();
    const log = formatErrorLog("A busca falhou", new Error("NoClassDefFoundError: ko"), { page: "chat" });
    expect(log).toContain("A busca falhou");
    expect(log).toContain("NoClassDefFoundError: ko");
    expect(log).toContain("page: chat");

    render(<App />);
    notify.clearHistory();
    notify.error({
      id: "err:test-log",
      title: "A busca falhou",
      description: "NoClassDefFoundError: ko",
      errorLog: log,
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Notificações/i }));

    const logMatches = await screen.findAllByText("Ver log técnico");
    expect(logMatches.length).toBeGreaterThan(0);
    const targetText = await screen.findByText("NoClassDefFoundError: ko");
    const targetCard = targetText.closest("article");
    expect(targetCard).not.toBeNull();
    const copyBtn = Array.from(targetCard!.querySelectorAll("button")).find(
      (btn) => btn.textContent === "Copiar log",
    );
    expect(copyBtn).toBeDefined();
    fireEvent.click(copyBtn!);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(log);
    });

    fireEvent.click(screen.getByRole("button", { name: "Copiar logs" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(2);
    });
  });

  it("DownloadQueuePanel handles missing job.format without toUpperCase crash", () => {
    render(
      <DownloadQueuePanel
        jobs={[
          {
            job_id: "j-missing-fmt",
            query: "Tame Impala - Let It Happen",
            format: undefined as unknown as "m4a",
            status: "downloading",
            progress: 42,
            created_at: "2026-12-20T09:00:00Z",
          },
        ]}
        onCancel={vi.fn()}
        onRetry={vi.fn()}
        onSkip={vi.fn()}
        onDelete={vi.fn()}
        onClearLogs={vi.fn()}
      />,
    );
    expect(screen.getByText(/M4A · 42%/)).toBeInTheDocument();
  });

  it("groupTracksByAlbum ignores invalid 1904 year and omits year on Sem álbum", () => {
    const t1 = { ...makeTrack("y1"), artist: "Artist", album: "", year: 1904 };
    const t2 = { ...makeTrack("y2"), artist: "Artist", album: "Real Album", year: 1904 };
    const t3 = { ...makeTrack("y3"), artist: "Artist", album: "Old Invalid", year: 1919 };
    const groups = groupTracksByAlbum([t1, t2, t3]);
    expect(groups.every((g) => g.year === null)).toBe(true);
  });

  it("groupTracksByAlbum preserves legitimate self-titled album while moving artist-only fakes to Sem álbum", () => {
    const selfTitled = {
      ...makeTrack("st-1"),
      artist: "Metallica",
      albumArtist: "Metallica",
      album: "Metallica",
      year: 1991,
      track_number: 1,
      trackNumber: 1,
    };
    const selfTitled2 = {
      ...makeTrack("st-2"),
      title: "Sad But True",
      artist: "Metallica",
      albumArtist: "Metallica",
      album: "Metallica",
      year: 1991,
      track_number: 2,
      trackNumber: 2,
    };
    const fakeTopic = {
      ...makeTrack("fk-1"),
      artist: "M4rkim",
      albumArtist: "",
      album: "M4rkim",
      year: null,
      track_number: undefined,
      trackNumber: undefined,
    };
    const groups = groupTracksByAlbum([selfTitled, selfTitled2, fakeTopic]);
    expect(groups.map((g) => g.title)).toEqual(["Metallica", "Sem álbum"]);
  });

  it("PlayerPod hides automatically while MobileSheet is open", () => {
    render(
      <>
        <PlayerPod
          title="Track"
          artist="Artist"
          isPlaying={false}
          queueCount={1}
          onTogglePlayPause={vi.fn()}
          onPrev={vi.fn()}
          onNext={vi.fn()}
          onExpand={vi.fn()}
          onOpenQueue={vi.fn()}
        />
        <MobileSheet open={true} onClose={vi.fn()} title="Álbum">
          <div>Conteúdo</div>
        </MobileSheet>
      </>,
    );
    expect(screen.queryByTestId("pod-bubble")).toBeNull();
  });

  it("MobileSheet renders via portal in document.body with vh sizing", () => {
    const { container } = render(
      <MobileSheet open={true} onClose={vi.fn()} title="Álbum teste">
        <div>Faixa 1</div>
      </MobileSheet>,
    );
    expect(container.querySelector('[data-testid="mobile-sheet"]')).toBeNull();
    const sheet = screen.getByTestId("mobile-sheet");
    expect(sheet.style.height).toBe("78vh");
    expect(sheet.style.maxHeight).toBe("90vh");
  });

  it("ChatMessageList uses touch preview copy on mobile and keeps long result titles horizontally scrollable", () => {
    mockMobileMatchMedia();
    render(
      <ChatMessageList
        messages={[
          {
            id: "m1",
            role: "assistant",
            text: "",
            status: "pending",
            normalizedQuery: "tame impala",
            results: [
              {
                id: "vid1",
                candidate_id: "vid1",
                title: "Tame Impala - The Less I Know The Better (Official Audio Extended)",
                channel: "Tame Impala",
                duration_sec: 216,
                url: "",
                similar_in_library: false,
                similar_track_title: null,
              },
            ],
          },
        ]}
        busy={false}
        activePreviewKey={null}
        setActivePreviewKey={vi.fn()}
        expandedCommands={{}}
        setExpandedCommands={vi.fn()}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        onSelectResult={vi.fn()}
        onRetryMessage={vi.fn()}
        onShowAllResults={vi.fn()}
        onConfirmAlbumPlan={vi.fn()}
        onCancelAlbumPlan={vi.fn()}
        onSelectAlbumCandidate={vi.fn()}
        onSelectArtistCandidate={vi.fn()}
        onSelectClarificationOption={vi.fn()}
        onRejectCandidates={vi.fn()}
        onResolveReview={vi.fn()}
        onRetryBatchJobs={vi.fn()}
        onSkipBatchJobs={vi.fn()}
        onReopenMessage={vi.fn()}
      />,
    );
    expect(screen.getByText(/Toque na capa para ouvir a prévia/)).toBeInTheDocument();
    const titleEl = screen.getByText(/Tame Impala - The Less I Know The Better/);
    expect(titleEl.className).toContain("overflow-x-auto");
    expect(titleEl.className).toContain("whitespace-nowrap");
  });

  it("TrackTagEditorDrawer does not auto-focus title on open, supports Buscar de novo, single button pair, and Aplicar with null activityId", async () => {
    const track: Track = {
      id: "t-mb-1",
      path: "content://track/1",
      title: "Let It Happen",
      artist: "Tame Impala",
      album: "",
      album_artist: "",
      track_number: null,
      disc_number: null,
      year: null,
      genre: "",
      labels: [],
      duration_sec: 467,
      bitrate_kbps: 256,
      codec: "m4a",
      file_size_bytes: 1024,
      has_cover: false,
      fingerprint: null,
      is_live: false,
      status: "present",
      created_at: 1000,
    };

    const suggestMock = vi
      .fn()
      .mockResolvedValueOnce({ matched: false, failure: { reason: "no_track_match" } })
      .mockResolvedValueOnce({
        matched: true,
        before: {
          title: "Let It Happen",
          artist: "Tame Impala",
          album: "",
          albumArtist: "",
          year: null,
          trackNumber: null,
          discNumber: null,
          coverRef: "",
        },
        after: {
          title: "Let It Happen",
          artist: "Tame Impala",
          album: "Currents",
          albumArtist: "Tame Impala",
          year: 2015,
          trackNumber: 1,
          discNumber: 1,
          coverRef: "",
        },
        patch: {
          album: "Currents",
          albumArtist: "Tame Impala",
          year: 2015,
          trackNumber: 1,
          discNumber: 1,
        },
      });
    const onSaveSingle = vi.fn().mockResolvedValue(null);

    render(
      <TrackTagEditorDrawer
        open={true}
        tracks={[track]}
        onClose={vi.fn()}
        onSaveSingle={onSaveSingle}
        onSaveBulk={vi.fn()}
        suggestMetadata={vi.fn(async () => [])}
        suggestMusicBrainzMetadata={suggestMock}
      />,
    );

    const titleInput = screen.getByDisplayValue("Let It Happen");
    expect(document.activeElement).not.toBe(titleInput);

    fireEvent.click(screen.getByRole("button", { name: /Search data|Buscar dados/i }));
    await screen.findByTestId("musicbrainz-no-proposal");
    expect(suggestMock).toHaveBeenNthCalledWith(
      1,
      "t-mb-1",
      expect.objectContaining({ forceRefresh: false }),
    );

    fireEvent.click(screen.getByRole("button", { name: /Try again|Tentar novamente/i }));
    await screen.findByTestId("musicbrainz-proposal-headline");
    expect(suggestMock).toHaveBeenCalledTimes(2);
    expect(suggestMock).toHaveBeenNthCalledWith(
      2,
      "t-mb-1",
      expect.objectContaining({ forceRefresh: true }),
    );

    // Only one Cancel button when MusicBrainz proposal is open (DrawerFooter hidden)
    expect(screen.getAllByRole("button", { name: /^Cancel$|^Cancelar$/i })).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: /Apply|Aplicar/i }));
    await screen.findByTestId("musicbrainz-applied");
    expect(onSaveSingle).toHaveBeenCalledTimes(1);
  });

  it("allows tuning MusicBrainz search params (title, artist, album) without mutating main tag fields and shows 30 s limit", async () => {
    const track = {
      id: "t-mb-tune",
      path: "/music/t.m4a",
      title: "Original Title (Official Video)",
      artist: "Orig Artist",
      album: "Orig Album",
      album_artist: "",
      track_number: null,
      disc_number: null,
      year: null,
      genre: "",
      labels: [],
      duration_sec: 210,
      bitrate_kbps: 256,
      codec: "m4a",
      file_size_bytes: 1024,
      has_cover: false,
      fingerprint: null,
      is_live: false,
      status: "present" as const,
      created_at: 0,
    };

    const suggestMock = vi.fn().mockResolvedValue({
      matched: false,
      failure: {
        reason: "duration_mismatch",
        local_duration_ms: 210000,
        catalog_durations_ms: [250000],
      },
    });

    render(
      <TrackTagEditorDrawer
        open={true}
        tracks={[track]}
        onClose={vi.fn()}
        onSaveSingle={vi.fn()}
        onSaveBulk={vi.fn()}
        suggestMetadata={vi.fn(async () => [])}
        suggestMusicBrainzMetadata={suggestMock}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Tune search|Ajustar busca/i }));
    const tuner = screen.getByTestId("musicbrainz-search-tuner");
    expect(tuner).toBeInTheDocument();

    const tuneTitle = screen.getByLabelText(/^(Title for MusicBrainz search|Título na busca MusicBrainz)$/, { selector: "input" });
    const tuneArtist = screen.getByLabelText(/^(Artist for MusicBrainz search|Artista na busca MusicBrainz)$/, { selector: "input" });
    const tuneAlbum = screen.getByLabelText(/^(Album for MusicBrainz search|Álbum na busca MusicBrainz)$/, { selector: "input" });

    fireEvent.change(tuneTitle, { target: { value: "Clean Title" } });
    fireEvent.change(tuneArtist, { target: { value: "Tuned Artist" } });
    fireEvent.change(tuneAlbum, { target: { value: "Tuned Album" } });

    fireEvent.click(screen.getByRole("button", { name: /Search data|Buscar dados/i }));

    await screen.findByTestId("musicbrainz-no-proposal");
    expect(suggestMock).toHaveBeenCalledWith(
      "t-mb-tune",
      expect.objectContaining({
        title: "Clean Title",
        artist: "Tuned Artist",
        album: "Tuned Album",
        forceRefresh: false,
      }),
    );
    expect(screen.getByTestId("musicbrainz-no-proposal").textContent).toContain("30 s");
  });

  it("MobileLibraryControls keeps top controls expanded even when collapsed=true to avoid Android 10 WebView scroll glitch", () => {
    const { container } = render(
      <MobileLibraryControls
        searchDraft=""
        onSearchChange={vi.fn()}
        activeGroupCount={0}
        onOpenFilters={vi.fn()}
        sortLabel="Título"
        onOpenSort={vi.fn()}
        viewMode="list"
        onViewModeChange={vi.fn()}
        collapsed={true}
        summaryText="10 faixas"
        selectedCount={0}
        onEditSelected={vi.fn()}
        onClearSelected={vi.fn()}
      />,
    );
    expect(container.querySelector(".is-collapsed")).toBeNull();
  });

  it("App ignores ghost null download jobs and removes missing job silently on cancel", async () => {
    mockMobileMatchMedia();
    let emitJob: ((job: any) => void) | null = null;
    const engine = {
      ...mockEngine,
      subscribeDownloads: (cb: (job: any) => void) => {
        emitJob = cb;
        return () => {};
      },
      cancelDownload: vi.fn(async () => {
        throw new Error("Download error: Job não encontrado: ghost-missing");
      }),
    };

    render(<App initialEngineMode="demo" engineOverride={engine} enableMediaSession={false} />);
    const downloadsBtn = await screen.findByRole("button", { name: "Downloads" });
    fireEvent.click(downloadsBtn);

    act(() => {
      emitJob?.({
        job_id: "ghost-missing",
        query: "Musica Fantasma",
        format: "m4a",
        status: "downloading",
        progress: 0,
        output_path: null,
        error: null,
        created_at: 1000,
      });
    });

    await screen.findByText("Musica Fantasma");

    act(() => {
      emitJob?.({
        job_id: "null",
        query: "null",
        format: "m4a",
        status: "downloading",
        progress: 0,
        output_path: null,
        error: null,
      });
      emitJob?.({
        job_id: "unknown-job",
        query: "null",
        format: "m4a",
        status: "downloading",
        progress: 0,
        output_path: null,
        error: null,
      });
    });
    expect(screen.queryByText("null")).toBeNull();

    const cancelBtn = await screen.findByRole("button", { name: /Cancelar/ });
    fireEvent.click(cancelBtn);
    await waitFor(() => {
      expect(screen.queryByText("Musica Fantasma")).toBeNull();
    });
  });

  it("MobileTrackRow renders special-char, empty, quoted, and emoji titles without crashing", () => {
    const specialTracks: Track[] = [
      {
        id: "sp-1",
        path: "content://1",
        title: "",
        artist: 'Artista "Teste"',
        album: "Álbum ♪",
        album_artist: "",
        track_number: null,
        disc_number: null,
        year: null,
        genre: "",
        labels: [],
        duration_sec: 120,
        bitrate_kbps: 192,
        codec: "m4a",
        file_size_bytes: 100,
        has_cover: false,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1,
      },
      {
        id: "sp-2",
        path: "content://2",
        title: "🔥 Música [Live] (Remaster) '2026' ♪",
        artist: "@AniRap",
        album: "",
        album_artist: "",
        track_number: null,
        disc_number: null,
        year: null,
        genre: "",
        labels: [],
        duration_sec: 180,
        bitrate_kbps: 192,
        codec: "m4a",
        file_size_bytes: 100,
        has_cover: false,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 2,
      },
    ];
    for (const track of specialTracks) {
      render(
        <MobileTrackRow
          key={track.id}
          track={track}
          isSelected={false}
          isCurrentTrack={false}
          selectionMode={false}
          durationLabel="2:00"
          onPlay={vi.fn()}
          onToggleSelect={vi.fn()}
          onLongPressSelect={vi.fn()}
          onOpenActions={vi.fn()}
        />,
      );
    }
    expect(screen.getByText(/🔥 Música \[Live\]/)).toBeInTheDocument();
  });

  it("Settings renders Logs de diagnóstico inside .settings-card and warns when picking folder in browser demo mode", async () => {
    mockMobileMatchMedia();
    const { container } = render(
      <App initialEngineMode="demo" engineOverride={mockEngine} enableMediaSession={false} />,
    );
    const openSettingsBtn = await screen.findByRole("button", { name: "Configurações" });
    fireEvent.click(openSettingsBtn);

    const diagHeading = await screen.findByText("Logs de diagnóstico");
    const card = diagHeading.closest(".settings-card");
    expect(card).not.toBeNull();
    expect(container.querySelector(".setting-row")).toBeNull();

    const infoSpy = vi.spyOn(notify, "info");
    const pickBtn = screen.getByRole("button", { name: "Selecionar pasta de músicas" });
    fireEvent.click(pickBtn);
    await waitFor(() => {
      expect(infoSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Seleção de pasta indisponível no navegador",
        }),
      );
    });
    infoSpy.mockRestore();
  });
});
