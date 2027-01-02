import fs from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filterAndSortLibraryTracks, type LibraryFilters, type Track } from "@udeck/contracts";
import { App } from "../src/App";
import { MobileFullPlayer } from "../src/components/mobile/player/MobileFullPlayer";
import { PlayerPod } from "../src/components/mobile/PlayerPod";
import { mockEngine, type PrototypePlaybackEngine } from "../src/mockEngine";

function setMobileViewport(width = 360, height = 800) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: height });
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes("767") || query.includes("max-width: 768") || query.includes("max-width"),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

function makeTrack(id: number, overrides: Partial<Track> = {}): Track {
  return {
    id: `t-${id}`,
    path: `Music/Artist/${id}.m4a`,
    title: `Faixa ${id}`,
    artist: "Artist A",
    album: "Album A",
    track_number: id,
    disc_number: 1,
    duration_sec: 180,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 4_000_000,
    has_cover: false,
    fingerprint: null,
    is_live: false,
    status: "present",
    created_at: 1760000000 + id,
    ...overrides,
  };
}

beforeEach(() => {
  setMobileViewport(360, 800);
});

afterEach(() => {
  cleanup();
});

describe("Item 2.4: Mobile player viewport containment & empty library filter spacing", () => {
  it("prevents overscroll and horizontal overflow on MobileFullPlayer and keeps transport gestures active at 360px", () => {
    const cssPath = path.resolve(import.meta.dirname, "../src/mobile-ui.css");
    const css = fs.readFileSync(cssPath, "utf-8");

    const fullPlayerBlock = css.match(/\.mobile-full-player\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(fullPlayerBlock).toMatch(/overflow:\s*hidden/);
    expect(fullPlayerBlock).toMatch(/overscroll-behavior:\s*none/);
    expect(fullPlayerBlock).toMatch(/max-width:\s*100vw/);

    const bodyBlock = css.match(/\.mobile-full-player-body\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(bodyBlock).toMatch(/overflow-x:\s*hidden/);
    expect(bodyBlock).toMatch(/overscroll-behavior:\s*contain/);

    const onTogglePlayPause = vi.fn();
    const onNext = vi.fn();
    const onPrev = vi.fn();

    render(
      <MobileFullPlayer
        open
        onClose={vi.fn()}
        track={makeTrack(1)}
        title="Faixa 1"
        artist="Artist A"
        isPlaying
        status="playing"
        random={false}
        repeatMode="off"
        consume={false}
        queue={[
          { trackId: "t-1", title: "Faixa 1", artist: "Artist A" },
          { trackId: "t-2", title: "Faixa 2", artist: "Artist A" },
        ]}
        activeTrackId="t-1"
        onTogglePlayPause={onTogglePlayPause}
        onPrev={onPrev}
        onNext={onNext}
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

    const dialog = screen.getByTestId("mobile-full-player");
    expect(dialog.className).toContain("overscroll-none");
    expect(dialog.className).toContain("max-w-full");
    expect(document.documentElement.style.overscrollBehavior).toBe("none");

    fireEvent.click(screen.getByRole("button", { name: /Pausar/i }));
    fireEvent.click(screen.getByRole("button", { name: /Próxima/i }));
    expect(onTogglePlayPause).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("clamps PlayerPod bubble within 360px screen edges during drag", () => {
    render(
      <PlayerPod
        trackId="t-1"
        title="Faixa 1"
        artist="Artist A"
        isPlaying
        queueCount={2}
        onTogglePlayPause={vi.fn()}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onExpand={vi.fn()}
        onOpenQueue={vi.fn()}
      />,
    );

    const bubble = screen.getByTestId("pod-bubble");
    fireEvent.pointerDown(bubble, { button: 0, pointerType: "touch", pointerId: 1, clientX: 300, clientY: 300 });
    fireEvent.pointerMove(bubble, { pointerId: 1, clientX: 900, clientY: 1200 });
    fireEvent.pointerUp(bubble, { pointerId: 1, clientX: 900, clientY: 1200 });

    const transform = bubble.style.transform;
    const match = transform.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/);
    expect(match).not.toBeNull();
    const x = Number(match![1]);
    const y = Number(match![2]);
    // 360px viewport minus 52px bubble minus 12px margin = 296 max x
    expect(x).toBeGreaterThanOrEqual(12);
    expect(x).toBeLessThanOrEqual(296);
    expect(y).toBeGreaterThanOrEqual(72);
    expect(y).toBeLessThan(800);
  });

  it("centers empty filtered library state with margins and shows removable active filter chip", async () => {
    const cssPath = path.resolve(import.meta.dirname, "../src/mobile-ui.css");
    const css = fs.readFileSync(cssPath, "utf-8");
    expect(css).toMatch(/\.library-scroll-region\s+\.empty-panel[\s\S]*margin:\s*16px/);
    expect(css).toMatch(/\.library-scroll-region\s+\.empty-panel[\s\S]*text-align:\s*center/);

    const tracks = Array.from({ length: 10 }, (_, idx) => makeTrack(idx + 1));
    const customEngine: PrototypePlaybackEngine = {
      ...mockEngine,
      queryLibrary: vi.fn(async (filters?: Partial<LibraryFilters>) => {
        const res = filterAndSortLibraryTracks(tracks, filters);
        return {
          ...res,
          total_count: 740,
        };
      }),
    };

    render(<App initialEngineMode="demo" engineOverride={customEngine} />);
    await act(async () => {});

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    const searchInput = await screen.findByPlaceholderText(/Buscar título/i);
    fireEvent.change(searchInput, { target: { value: "filtro-sem-match" } });

    const emptyPanel = await screen.findByTestId("library-empty-filter-panel");
    expect(emptyPanel.className).toContain("items-center");
    expect(emptyPanel.className).toContain("text-center");

    const chipBtn = within(emptyPanel).getByRole("button", {
      name: /Remover filtro busca filtro-sem-match/i,
    });
    fireEvent.click(chipBtn);

    await waitFor(() => {
      expect(screen.queryByTestId("library-empty-filter-panel")).toBeNull();
    });
  });
});
