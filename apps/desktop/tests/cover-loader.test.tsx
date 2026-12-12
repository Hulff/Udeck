import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { CoverImage } from "../src/components/CoverImage";
import { LibraryAlbumsView } from "../src/components/LibraryAlbumsView";
import { LibraryGridView } from "../src/components/LibraryGridView";
import { NowPlayingBar } from "../src/components/NowPlayingBar";
import { HttpEngine } from "../src/engine/httpEngine";
import {
  clearCoverAuthProviders,
  clearCoverCache,
  loadCoverObjectUrl,
  needsAuthenticatedCoverFetch,
  registerCoverAuthProvider,
} from "../src/lib/coverLoader";
import { resolveSafeCoverUrl } from "../src/lib/media";

function makeTrack(overrides: Partial<Track> & { id: string; title: string }): Track {
  return {
    id: overrides.id,
    path: `Music/${overrides.id}.m4a`,
    title: overrides.title,
    artist: "Artista Loopback",
    album: "Álbum Loopback",
    album_artist: "Artista Loopback",
    albumArtist: "Artista Loopback",
    track_number: 1,
    trackNumber: 1,
    disc_number: 1,
    year: 2024,
    genre: "Indie",
    labels: [],
    duration_sec: 185,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 5_000_000,
    has_cover: true,
    coverRef: null,
    fingerprint: null,
    is_live: false,
    status: "present",
    created_at: 1760000000,
    tagsComplete: true,
    ...overrides,
  };
}

describe("Authenticated loopback cover art loading (UI-FIX-02)", () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  let objectUrlSeq = 0;

  beforeEach(() => {
    clearCoverCache();
    clearCoverAuthProviders();
    objectUrlSeq = 0;
    URL.createObjectURL = vi.fn(() => `blob:http://localhost/cover-${++objectUrlSeq}`);
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    cleanup();
    clearCoverCache();
    clearCoverAuthProviders();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.restoreAllMocks();
  });

  it("HttpEngine resolves loopback coverRef to http://127.0.0.1:<port>/api/.../cover and registers cover auth", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("http://127.0.0.1:45123/api/library?")) {
        expect((init?.headers as Record<string, string>)?.Authorization).toBe("Bearer tauri-secret-token");
        return new Response(
          JSON.stringify({
            items: [
              makeTrack({ id: "t1", title: "Faixa Um", has_cover: true, coverRef: "/api/tracks/t1/cover" }),
              makeTrack({ id: "t2", title: "Faixa Dois", has_cover: true, coverRef: null }),
            ],
            filtered_count: 2,
            total_count: 2,
            total_duration_sec: 370,
            next_cursor: null,
            facets: { artists: [], albums: [], genres: [], labels: [], formats: [], statuses: [] },
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    });

    const engine = new HttpEngine({
      baseUrl: "http://127.0.0.1:45123",
      token: "tauri-secret-token",
      fetch: fetchMock as unknown as typeof fetch,
    });

    const result = await engine.queryLibrary();
    expect(result.items[0].coverRef).toBe("http://127.0.0.1:45123/api/tracks/t1/cover");
    expect(result.items[1].coverRef).toBe("http://127.0.0.1:45123/api/tracks/t2/cover");
    expect(needsAuthenticatedCoverFetch("http://127.0.0.1:45123/api/tracks/t1/cover")).toBe(true);
    expect(needsAuthenticatedCoverFetch("/local-api/api/tracks/t1/cover")).toBe(false);
    expect(needsAuthenticatedCoverFetch("http://127.0.0.1:49999/api/tracks/t1/cover")).toBe(false);
  });

  it("fetches loopback cover with Authorization Bearer header, renders blob: URL, and never leaks token to DOM", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const authHeader = (init?.headers as Record<string, string>)?.Authorization;
      expect(authHeader).toBe("Bearer top-secret-123");
      return new Response(new Blob(["fake-png"], { type: "image/png" }), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      });
    });

    registerCoverAuthProvider({
      baseUrl: "http://127.0.0.1:45123",
      token: "top-secret-123",
      fetch: fetchMock as unknown as typeof fetch,
    });

    const { container } = render(
      <CoverImage
        src="http://127.0.0.1:45123/api/tracks/t1/cover"
        alt="Capa T1"
        className="cover-art"
        fallback={<span data-testid="cover-fallback">Sem capa</span>}
      />,
    );

    // Before async blob resolves, fallback is rendered (no unauthenticated <img> request)
    expect(screen.getByTestId("cover-fallback")).toBeInTheDocument();

    const img = (await screen.findByAltText("Capa T1")) as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("blob:http://localhost/cover-1");
    expect(container.innerHTML).not.toContain("top-secret-123");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:45123/api/tracks/t1/cover",
      expect.objectContaining({
        headers: { Authorization: "Bearer top-secret-123" },
      }),
    );
  });

  it("deduplicates concurrent fetches and caches blob: URLs across Grid, Albums, and NowPlayingBar", async () => {
    const coverUrl = "http://127.0.0.1:45123/api/tracks/shared-1/cover";
    const fetchMock = vi.fn(async () => {
      return new Response(new Blob(["img-bytes"], { type: "image/jpeg" }), {
        status: 200,
        headers: { "Content-Type": "image/jpeg" },
      });
    });

    registerCoverAuthProvider({
      baseUrl: "http://127.0.0.1:45123",
      token: "cache-token",
      fetch: fetchMock as unknown as typeof fetch,
    });

    const sharedTrack = makeTrack({
      id: "shared-1",
      title: "Faixa Compartilhada",
      coverRef: coverUrl,
    });

    render(
      <div>
        <LibraryGridView
          tracks={[sharedTrack]}
          totalCount={1}
          columns={4}
          visibleCount={1}
          selectedIds={[]}
          activeTrackId={null}
          onToggleSelectTrack={() => undefined}
          onEditTracks={() => undefined}
        />
        <LibraryAlbumsView
          tracks={[sharedTrack]}
          selectedIds={[]}
          activeTrackId={null}
          onToggleSelectTrack={() => undefined}
          onEditTracks={() => undefined}
        />
        <NowPlayingBar
          state={{
            status: "play",
            trackId: "shared-1",
            elapsedSec: 10,
            durationSec: 185,
            volume: 80,
            repeat: false,
            random: false,
            consume: false,
            queueVersion: 1,
            errorCode: null,
            errorMessage: null,
          }}
          queue={[{ position: 0, trackId: "shared-1", title: "Faixa Compartilhada", artist: "Artista Loopback" }]}
          currentTrack={{ title: "Faixa Compartilhada", artist: "Artista Loopback", coverRef: coverUrl, durationSec: 185 }}
          onTogglePlayPause={() => undefined}
          onPrev={() => undefined}
          onNext={() => undefined}
          onSeek={() => undefined}
          onSetVolume={() => undefined}
          onToggleRepeat={() => undefined}
          onToggleRandom={() => undefined}
          onOpenQueue={() => undefined}
          onOpenSettings={() => undefined}
        />
      </div>,
    );

    await waitFor(() => {
      const imgs = document.querySelectorAll('img[src="blob:http://localhost/cover-1"]');
      // Grid card, album header, dock cover, and the dock's blurred backdrop.
      expect(imgs.length).toBe(4);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Subsequent direct load uses in-memory cache without another network call
    const cachedUrl = await loadCoverObjectUrl(coverUrl);
    expect(cachedUrl).toBe("blob:http://localhost/cover-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("cleanly renders fallback on 404, non-image responses, or img onError without leaving broken images", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("Not found", { status: 404 }))
      .mockResolvedValueOnce(
        new Response("<html>error</html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        }),
      );

    registerCoverAuthProvider({
      baseUrl: "http://localhost:45123",
      token: "tok",
      fetch: fetchMock as unknown as typeof fetch,
    });

    const { rerender } = render(
      <CoverImage
        src="http://localhost:45123/api/tracks/missing/cover"
        alt="Capa"
        fallback={<span data-testid="fallback-icon">Fallback</span>}
      />,
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId("fallback-icon")).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();

    // Non-image content-type also falls back cleanly
    rerender(
      <CoverImage
        src="http://localhost:45123/api/tracks/html-error/cover"
        alt="Capa"
        fallback={<span data-testid="fallback-icon">Fallback</span>}
      />,
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByTestId("fallback-icon")).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();

    // Standard proxy URL triggering <img> onError switches to fallback and resets on src change
    rerender(
      <CoverImage
        src="/local-api/api/tracks/broken/cover"
        alt="Capa"
        fallback={<span data-testid="fallback-icon">Fallback</span>}
      />,
    );

    const img = screen.getByAltText("Capa");
    fireEvent.error(img);
    expect(screen.getByTestId("fallback-icon")).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();

    rerender(
      <CoverImage
        src="data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'/%3E"
        alt="Capa"
        fallback={<span data-testid="fallback-icon">Fallback</span>}
      />,
    );
    expect(screen.getByAltText("Capa")).toBeInTheDocument();
    expect(screen.queryByTestId("fallback-icon")).not.toBeInTheDocument();
  });

  it("resolveSafeCoverUrl allows clean loopback URLs and still rejects token query params and path traversal", () => {
    expect(resolveSafeCoverUrl("http://127.0.0.1:45123/api/tracks/t1/cover")).toBe(
      "http://127.0.0.1:45123/api/tracks/t1/cover",
    );
    expect(resolveSafeCoverUrl("http://localhost:45123/api/tracks/t1/cover")).toBe(
      "http://localhost:45123/api/tracks/t1/cover",
    );
    expect(resolveSafeCoverUrl("http://127.0.0.1:45123/api/tracks/t1/cover?token=secret")).toBeNull();
    expect(resolveSafeCoverUrl("http://127.0.0.1:45123/api/tracks/t1/cover?access_token=secret")).toBeNull();
    expect(resolveSafeCoverUrl("http://127.0.0.1:45123/api/tracks/t1/cover?auth=secret")).toBeNull();
    expect(resolveSafeCoverUrl("http://127.0.0.1:45123/api/tracks/t1/cover?key=secret")).toBeNull();
    expect(resolveSafeCoverUrl("http://127.0.0.1:45123/api/tracks/t1/cover?secret=1")).toBeNull();
    expect(resolveSafeCoverUrl("http://127.0.0.1:45123/api/tracks/../secret/cover")).toBeNull();
    expect(resolveSafeCoverUrl("/api/tracks/t1/cover?token=secret")).toBeNull();
    expect(resolveSafeCoverUrl("/local-api/api/tracks/t1/cover?token=secret")).toBeNull();
    expect(resolveSafeCoverUrl("/api/jobs/job-1/cover")).toBe("/local-api/api/jobs/job-1/cover");
    expect(resolveSafeCoverUrl("/api/candidates/cand_abc/cover")).toBe("/local-api/api/candidates/cand_abc/cover");
    expect(resolveSafeCoverUrl("/api/jobs/../secret/cover")).toBeNull();
    expect(resolveSafeCoverUrl("/api/candidates/cand_abc/cover?token=secret")).toBeNull();
  });

  it("HttpEngine normalizes coverRef in search results, needs_review_candidates, and DownloadJob and CoverImage loads them via Bearer auth", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      if (url === "http://127.0.0.1:45123/api/search") {
        expect(auth).toBe("Bearer tauri-cover-tok");
        return new Response(
          JSON.stringify([
            {
              id: "dQw4w9WgXcQ",
              candidate_id: "cand_search_1",
              title: "Search Hit",
              channel: "Official",
              duration_sec: 212,
              url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
              thumbnail_url: null,
              coverRef: "/api/candidates/cand_search_1/cover",
              similar_in_library: false,
              similar_track_title: null,
            },
          ]),
          { status: 200 },
        );
      }
      if (url === "http://127.0.0.1:45123/api/downloads") {
        expect(auth).toBe("Bearer tauri-cover-tok");
        return new Response(
          JSON.stringify({
            job_id: "job-cov-1",
            query: "Artist - Track",
            source_url: "",
            format: "m4a",
            status: "needs_review",
            progress_pct: 0,
            coverRef: "/api/jobs/job-cov-1/cover",
            trackId: null,
            needs_review_candidates: [
              {
                id: "cand_rev_1",
                title: "Candidate One",
                artist: "Artist",
                durationSec: 200,
                similarity: 0.9,
                coverRef: "/api/candidates/cand_rev_1/cover",
              },
            ],
            output_path: "",
            error_message: null,
            created_at: 1760000000,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/cover")) {
        expect(auth).toBe("Bearer tauri-cover-tok");
        return new Response(new Blob(["cover-bytes"], { type: "image/jpeg" }), {
          status: 200,
          headers: { "Content-Type": "image/jpeg" },
        });
      }
      return new Response("Not found", { status: 404 });
    });

    const engine = new HttpEngine({
      baseUrl: "http://127.0.0.1:45123",
      token: "tauri-cover-tok",
      fetch: fetchMock as unknown as typeof fetch,
    });

    const searchResults = await engine.search("Search Hit", 3);
    expect(searchResults[0].coverRef).toBe("http://127.0.0.1:45123/api/candidates/cand_search_1/cover");
    expect(needsAuthenticatedCoverFetch(searchResults[0].coverRef!)).toBe(true);

    const job = await engine.startDownload({
      query: "Artist - Track",
      source_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    });
    expect(job.coverRef).toBe("http://127.0.0.1:45123/api/jobs/job-cov-1/cover");
    expect(job.needs_review_candidates?.[0]).toMatchObject({
      id: "cand_rev_1",
      coverRef: "http://127.0.0.1:45123/api/candidates/cand_rev_1/cover",
    });

    render(
      <CoverImage
        src={job.coverRef}
        alt="Capa do job"
        fallback={<span data-testid="job-cover-fallback">Sem capa</span>}
      />,
    );

    const img = (await screen.findByAltText("Capa do job")) as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("blob:http://localhost/cover-1");
  });
});
