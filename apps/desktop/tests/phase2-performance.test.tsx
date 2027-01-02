import fs from "node:fs";
import path from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DownloadJob, Track } from "@udeck/contracts";
import { App } from "../src/App";
import { clearDecodedCoverCache } from "../src/components/DeferredCover";
import { LibraryAlbumsView } from "../src/components/LibraryAlbumsView";
import { LibraryGridView } from "../src/components/LibraryGridView";
import { LibraryView } from "../src/components/LibraryView";
import { MobileAlbumsView } from "../src/components/mobile/MobileAlbumsView";
import { PlayerView } from "../src/components/PlayerView";
import { resetPlaybackClockStore } from "../src/lib/playbackClock";
import { mockEngine } from "../src/mockEngine";

function makePerfTrack(overrides: Partial<Track> & { id: string; title: string }): Track {
  return {
    id: overrides.id,
    path: `Music/${overrides.id}.m4a`,
    title: overrides.title,
    artist: "Artista Teste",
    album: "Álbum Teste",
    album_artist: "Artista Teste",
    albumArtist: "Artista Teste",
    track_number: 1,
    trackNumber: 1,
    disc_number: 1,
    year: 2025,
    genre: "Rock",
    labels: [],
    duration_sec: 190,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 5_000_000,
    has_cover: true,
    coverRef: `udeck://cover/track/${overrides.id}`,
    fingerprint: null,
    is_live: false,
    status: "present",
    created_at: 1760000000,
    tagsComplete: true,
    ...overrides,
  };
}

describe("Phase 2 — Performance optimizations", () => {
  afterEach(() => {
    vi.useRealTimers();
    clearDecodedCoverCache();
    resetPlaybackClockStore();
  });

  it("Priority 1: LibraryGridView, LibraryAlbumsView, and MobileAlbumsView request size=thumb cover URLs", () => {
    const trackA = makePerfTrack({ id: "t-grid", title: "Track Grid", album: "Album Grid" });
    const trackB = makePerfTrack({ id: "t-album", title: "Track Album", album: "Album Desktop" });
    const trackC = makePerfTrack({ id: "t-mob", title: "Track Mobile", album: "Album Mobile" });

    const grid = render(
      <LibraryGridView
        tracks={[trackA]}
        totalCount={1}
        columns={4}
        visibleCount={1}
        selectedIds={[]}
        activeTrackId={null}
        onToggleSelectTrack={vi.fn()}
        onEditTracks={vi.fn()}
      />,
    );
    const gridImgs = Array.from(grid.container.querySelectorAll("img"));
    expect(gridImgs).toHaveLength(1);
    expect(gridImgs[0].getAttribute("src")).toContain("size=thumb");
    expect(gridImgs[0].getAttribute("src")).not.toContain("size=full");

    const albums = render(
      <LibraryAlbumsView
        tracks={[trackB]}
        selectedIds={[]}
        activeTrackId={null}
        onToggleSelectTrack={vi.fn()}
        onEditTracks={vi.fn()}
      />,
    );
    const albumImgs = Array.from(albums.container.querySelectorAll("img"));
    expect(albumImgs).toHaveLength(1);
    expect(albumImgs[0].getAttribute("src")).toContain("size=thumb");
    expect(albumImgs[0].getAttribute("src")).not.toContain("size=full");

    const mobAlbums = render(
      <MobileAlbumsView
        tracks={[trackC]}
        onOpenActions={vi.fn()}
      />,
    );
    const mobImgs = Array.from(mobAlbums.container.querySelectorAll("img"));
    expect(mobImgs).toHaveLength(1);
    expect(mobImgs[0].getAttribute("src")).toContain("size=thumb");
    expect(mobImgs[0].getAttribute("src")).not.toContain("size=full");
  });

  it("Priority 2: desktop list rows in LibraryView use DeferredCover to defer cold covers past dwell delay", async () => {
    clearDecodedCoverCache();
    window.localStorage.setItem("udeck.library.viewMode", "list");
    const track = makePerfTrack({ id: "t-defer", title: "Deferred Desktop Track" });

    render(
      <LibraryView
        engineMode="local"
        refreshSignal={0}
        viewMode="list"
        queryLibrary={async () => ({
          items: [track],
          total_count: 1,
          filtered_count: 1,
          incomplete_count: 0,
          missing_count: 0,
          total_duration_sec: 190,
          facets: { artists: [], albums: [], genres: [], labels: [], formats: [], statuses: [], years: [] },
        })}
        suggestMetadata={async () => []}
        onSaveTrackTags={async () => null}
        onRequestBulkEditPlan={vi.fn()}
        onPlayTracks={vi.fn()}
      />,
    );

    const row = (await screen.findByText("Deferred Desktop Track")).closest(".library-dense-row")!;
    expect(row).toBeTruthy();

    // Immediately after mount (before DeferredCover dwellMs=140ms), cold cover <img> is deferred.
    expect(row.querySelector("img")).toBeNull();

    await act(async () => {
      await new Promise((r) => setTimeout(r, 180));
    });

    const img = row.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toContain("size=thumb");
  });

  it("Priority 3: App passes zero inline arrow callbacks to memoized LibraryView and ignores download progress churn", async () => {
    const appSource = fs.readFileSync(path.resolve(__dirname, "../src/App.tsx"), "utf8");
    const jsxMatch = appSource.match(/<LibraryView\b([\s\S]*?)\/>/);
    expect(jsxMatch).not.toBeNull();
    expect(jsxMatch?.[1]).not.toContain("=>");

    let downloadListener: ((job: DownloadJob) => void) | null = null;
    const querySpy = vi.fn(mockEngine.queryLibrary);
    render(
      <App
        initialEngineMode="demo"
        engineOverride={{
          ...mockEngine,
          queryLibrary: querySpy,
          subscribeDownloads(cb) {
            downloadListener = cb;
            return () => {
              downloadListener = null;
            };
          },
        }}
      />,
    );

    const sidebar = document.querySelector(".sidebar") as HTMLElement;
    const libButton = sidebar
      ? (sidebar.querySelector('button.nav-item') &&
          Array.from(sidebar.querySelectorAll("button")).find((b) => /Biblioteca/i.test(b.textContent ?? "")))
      : screen.getAllByRole("button", { name: /Biblioteca/i })[0];
    expect(libButton).toBeTruthy();
    fireEvent.click(libButton!);
    await waitFor(() => expect(querySpy).toHaveBeenCalled());
    const callsAfterMount = querySpy.mock.calls.length;

    act(() => {
      downloadListener?.({
        job_id: "dl-churn-1",
        query: "Test Song",
        source_url: "https://yt/churn",
        format: "m4a",
        status: "downloading",
        progress_pct: 42,
        progress: 42,
        output_path: "",
        error_message: null,
        created_at: 1_700_000_000,
      });
    });

    expect(querySpy.mock.calls.length).toBe(callsAfterMount);
  });

  it("Priority 4: PlayerView subscribes via usePlaybackMeta and isolates usePlaybackClock inside the progress bar", () => {
    const playerSource = fs.readFileSync(
      path.resolve(__dirname, "../src/components/PlayerView.tsx"),
      "utf8",
    );
    expect(playerSource).toContain("usePlaybackMeta()");
    expect(playerSource).toContain("PlayerSeekProgressBar");

    const topLevelSection = playerSource.slice(
      playerSource.indexOf("export const PlayerView"),
      playerSource.indexOf("const isPlaying ="),
    );
    expect(topLevelSection).toContain("usePlaybackMeta()");
    expect(topLevelSection).not.toContain("usePlaybackClock()");

    vi.useFakeTimers();
    vi.setSystemTime(1_760_000_000_000);
    const track = makePerfTrack({ id: "t-pv", title: "Clock Track", duration_sec: 180 });
    const tracksById = new Map([[track.id, track]]);

    render(
      <PlayerView
        state={{
          status: "play",
          trackId: track.id,
          songId: "song-pv",
          elapsedSec: 10,
          durationSec: 180,
          volume: 80,
          repeat: false,
          single: false,
          random: false,
          consume: false,
          queueVersion: 1,
          errorCode: null,
          errorMessage: null,
        }}
        queue={[{ position: 0, trackId: track.id, title: track.title, artist: track.artist, durationSec: 180 }]}
        tracksById={tracksById}
        onPlayIndex={vi.fn()}
        onTogglePlayPause={vi.fn()}
        onNext={vi.fn()}
        onPrev={vi.fn()}
        onSeek={vi.fn()}
        onVolumeChange={vi.fn()}
        onToggleRepeat={vi.fn()}
        onToggleRandom={vi.fn()}
        onToggleConsume={vi.fn()}
        onMoveItem={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearQueue={vi.fn()}
        onNavigateLibrary={vi.fn()}
        onNavigateSettings={vi.fn()}
      />,
    );

    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("0:10");
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(screen.getByTestId("player-elapsed")).toHaveTextContent("0:12");
  });

  it("Priority 5: replaces heavy 36-95px CSS blur filters in player with zero-blur radial gradients", () => {
    const playerCss = fs.readFileSync(
      path.resolve(__dirname, "../src/player-view.css"),
      "utf8",
    );
    const stylesCss = fs.readFileSync(
      path.resolve(__dirname, "../src/styles.css"),
      "utf8",
    );

    expect(playerCss).not.toMatch(/(?:^|[\s;])filter:\s*blur\(/);
    expect(playerCss).toContain("radial-gradient(");

    const dockBackdropMatch = stylesCss.match(/\.now-playing-dock-backdrop\s*\{([^}]*)\}/);
    expect(dockBackdropMatch).not.toBeNull();
    expect(dockBackdropMatch?.[1]).not.toMatch(/(?:^|[\s;])filter:\s*blur\(/);
    expect(dockBackdropMatch?.[1]).toContain("radial-gradient(");
  });

  it("Priority 6: LibraryAlbumsView virtualizes tracks inside large expanded albums", () => {
    const bigTracks = Array.from({ length: 60 }, (_, idx) =>
      makePerfTrack({
        id: `big-${idx + 1}`,
        title: `Faixa ${idx + 1}`,
        album: "Box Completo",
        trackNumber: idx + 1,
        track_number: idx + 1,
      }),
    );
    const onToggleSelect = vi.fn();
    const onPlay = vi.fn();

    const { container } = render(
      <LibraryAlbumsView
        tracks={bigTracks}
        selectedIds={[]}
        activeTrackId={null}
        onToggleSelectTrack={onToggleSelect}
        onEditTracks={vi.fn()}
        onPlayTracks={onPlay}
      />,
    );

    expect(container.querySelectorAll(".library-album-track-row")).toHaveLength(4);

    fireEvent.click(screen.getByRole("button", { name: "Mostrar mais 56 faixas" }));

    const virtualList = screen.getByTestId("album-tracks-virtual-list");
    expect(virtualList).toBeInTheDocument();

    const renderedRows = container.querySelectorAll(".library-album-track-row");
    expect(renderedRows.length).toBeGreaterThan(4);
    expect(renderedRows.length).toBeLessThan(30);

    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar Faixa 1" }));
    expect(onToggleSelect).toHaveBeenCalledWith("big-1");

    fireEvent.click(screen.getByRole("button", { name: "Tocar Faixa 1" }));
    expect(onPlay).toHaveBeenCalledWith(bigTracks.map((t) => t.id), 0);

    fireEvent.click(screen.getByRole("button", { name: "Mostrar menos" }));
    expect(container.querySelectorAll(".library-album-track-row")).toHaveLength(4);
  });
});
