import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deriveTrackTagsComplete,
  filterAndSortLibraryTracks,
  type ActivityLogEntry,
  type DownloadJob,
  type LibraryFilters,
  type LibraryQueryResult,
  type PlanCard,
  type Track,
} from "@udeck/contracts";
import { App } from "../src/App";
import { HttpEngine } from "../src/engine/httpEngine";
import { resolveSafeCoverUrl } from "../src/lib/media";
import {
  mockEngine,
  resetMockPlayback,
  type CoverBackfillResult,
  type PrototypePlaybackEngine,
} from "../src/mockEngine";

const TEST_SVG_COVER =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="hsl(165 65% 54%)"/></svg>',
  );

function makeTrack(overrides: Partial<Track> & { id: string; title: string }): Track {
  const base: Track = {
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
    year: 2021,
    genre: "Rock",
    labels: [],
    duration_sec: 200,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 6_000_000,
    has_cover: false,
    coverRef: null,
    fingerprint: null,
    is_live: false,
    status: "present",
    created_at: 1760000000,
  };
  const merged: Track = { ...base, ...overrides };
  if (overrides.tagsComplete === undefined) {
    merged.tagsComplete = deriveTrackTagsComplete(merged);
  }
  return merged;
}

function makeCoverTestEngine(initialTracks: Track[]) {
  let tracks = initialTracks.map((t) => ({
    ...t,
    tagsComplete: t.tagsComplete ?? deriveTrackTagsComplete(t),
  }));
  let squareCrop = true;
  const activities: ActivityLogEntry[] = [];
  const pendingPlans = new Map<string, string[]>();
  const downloadListeners = new Set<(job: DownloadJob) => void>();
  let planCounter = 1;

  const queryLibrary = vi.fn(
    async (
      filters: Partial<LibraryFilters> = {},
      options: { cursor?: string | null; limit?: number; signal?: AbortSignal } = {},
    ): Promise<LibraryQueryResult> => {
      if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      return filterAndSortLibraryTracks(tracks, filters, {
        cursor: options.cursor,
        limit: options.limit,
      });
    },
  );

  const getCoverSettings = vi.fn(async () => ({ square_crop: squareCrop }));
  const saveCoverSettings = vi.fn(async (next: boolean) => {
    squareCrop = Boolean(next);
    return { square_crop: squareCrop };
  });

  const planCoverBackfill = vi.fn(async (): Promise<PlanCard> => {
    const candidates = tracks.filter((t) => t.status !== "missing" && !t.has_cover);
    const planId = `cover-plan-${planCounter++}`;
    pendingPlans.set(
      planId,
      candidates.map((t) => t.id),
    );
    return {
      plan_id: planId,
      kind: "embed_covers",
      title: "Plano · atualizar capas",
      items: candidates.map((t) => (t.artist ? `${t.artist} - ${t.title}` : t.title)),
      expires_at: new Date(Date.now() + 900_000).toISOString(),
    };
  });

  const executeCoverBackfill = vi.fn(async (planId: string): Promise<CoverBackfillResult> => {
    const ids = pendingPlans.get(planId);
    if (!ids) throw new Error("Plano desconhecido.");
    pendingPlans.delete(planId);
    const beforeSnapshots: Track[] = [];
    const targets: string[] = [];
    tracks = tracks.map((t) => {
      if (!ids.includes(t.id) || t.status === "missing" || t.has_cover) return t;
      beforeSnapshots.push(structuredClone(t));
      targets.push(t.artist ? `${t.artist} - ${t.title}` : t.title);
      const next: Track = { ...t, has_cover: true, coverRef: TEST_SVG_COVER };
      next.tagsComplete = deriveTrackTagsComplete(next);
      return next;
    });
    const actId = `cover-act-${activities.length + 1}`;
    if (beforeSnapshots.length > 0) {
      activities.unshift({
        id: actId,
        action: "embed_cover",
        targets,
        before_state: { tracks: beforeSnapshots },
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
        undone: false,
      });
    }
    return {
      activity_id: beforeSnapshots.length > 0 ? actId : null,
      updated: beforeSnapshots.length,
      skipped_no_source: [],
      failed: [],
      total: ids.length,
    };
  });

  const undoActivity = vi.fn(async (activityId?: string): Promise<ActivityLogEntry> => {
    const idx = activityId
      ? activities.findIndex((a) => a.id === activityId && !a.undone)
      : activities.findIndex((a) => a.action !== "download" && !a.undone);
    if (idx < 0) throw new Error("Atividade não encontrada.");
    const entry = activities[idx];
    if (entry.action === "embed_cover" && Array.isArray(entry.before_state?.tracks)) {
      const before = entry.before_state.tracks as Track[];
      const beforeById = new Map(before.map((b) => [b.id, b]));
      tracks = tracks.map((t) => {
        const prev = beforeById.get(t.id);
        if (!prev) return t;
        return {
          ...prev,
          has_cover: false,
          coverRef: null,
          tagsComplete: deriveTrackTagsComplete({ ...prev, has_cover: false, coverRef: null }),
        };
      });
    }
    const undone = { ...entry, undone: true };
    activities[idx] = undone;
    return undone;
  });

  const engine: PrototypePlaybackEngine = {
    ...mockEngine,
    listLibrary: async () => tracks,
    refreshLibrary: async () => tracks,
    queryLibrary,
    listActivity: async () => [...activities],
    undoActivity,
    getCoverSettings,
    saveCoverSettings,
    planCoverBackfill,
    executeCoverBackfill,
    subscribeDownloads: (onEvent) => {
      downloadListeners.add(onEvent);
      return () => {
        downloadListeners.delete(onEvent);
      };
    },
  };

  return {
    engine,
    getTracks: () => tracks,
    getCoverSettings,
    saveCoverSettings,
    planCoverBackfill,
    executeCoverBackfill,
    undoActivity,
    emitDownloadJob: (job: DownloadJob) => {
      for (const listener of downloadListeners) listener(job);
    },
  };
}

describe("Cover backfill and square crop settings", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, "", "/chat");
    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
    resetMockPlayback();
  });

  afterEach(() => {
    cleanup();
    resetMockPlayback();
  });

  it("opens Confirm Plan Card on 'Atualizar capas', does not modify tracks before Confirmar, embeds covers, updates missing-tags pill, and supports Undo", async () => {
    const ctx = makeCoverTestEngine([
      makeTrack({
        id: "t-nocover",
        title: "Faixa Sem Capa",
        artist: "Banda Alpha",
        album: "Disco Um",
        year: 2020,
        has_cover: false,
        coverRef: null,
      }),
      makeTrack({
        id: "t-withcover",
        title: "Faixa Com Capa",
        artist: "Banda Beta",
        album: "Disco Dois",
        year: 2021,
        has_cover: true,
        coverRef: TEST_SVG_COVER,
      }),
    ]);

    render(<App initialEngineMode="demo" engineOverride={ctx.engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));

    await screen.findByText("Faixa Sem Capa");
    expect(screen.getByText("1 faltando")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Atualizar capas" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Atualizar capas" })).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "1 faixa será modificada (os arquivos de áudio serão alterados; requer acesso à rede).",
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("Banda Alpha - Faixa Sem Capa")).toBeInTheDocument();
    expect(ctx.executeCoverBackfill).not.toHaveBeenCalled();
    expect(ctx.getTracks()[0].has_cover).toBe(false);

    // Cancel leaves tracks untouched
    const cancelButtons = within(dialog).getAllByRole("button", { name: "Cancelar" });
    fireEvent.click(cancelButtons[cancelButtons.length - 1]);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(ctx.executeCoverBackfill).not.toHaveBeenCalled();
    expect(ctx.getTracks()[0].has_cover).toBe(false);

    // Re-open and confirm
    fireEvent.click(screen.getByRole("button", { name: "Atualizar capas" }));
    const confirmDialog = await screen.findByRole("dialog");
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Confirmar" }));

    await waitFor(() => {
      expect(ctx.executeCoverBackfill).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // Track now has cover, tagsComplete updated, missing-tags pill gone, cover <img> rendered
    expect(ctx.getTracks()[0].has_cover).toBe(true);
    expect(ctx.getTracks()[0].tagsComplete).toBe(true);
    await waitFor(() => {
      expect(screen.queryByText("1 faltando")).not.toBeInTheDocument();
    });
    const imgs = document.querySelectorAll('img[src^="data:image/svg+xml"]');
    expect(imgs.length).toBeGreaterThanOrEqual(2);

    // Undo via toast inline Desfazer restores missing-cover state
    const undoBtn = await screen.findByRole("button", { name: "Desfazer" });
    fireEvent.click(undoBtn);

    await waitFor(() => {
      expect(ctx.undoActivity).toHaveBeenCalledTimes(1);
    });
    expect(ctx.getTracks()[0].has_cover).toBe(false);
    expect(ctx.getTracks()[0].coverRef).toBeNull();
    expect(ctx.getTracks()[0].tagsComplete).toBe(false);
    await screen.findByText("1 faltando");
  });

  it("shows info notification when all tracks already have covers", async () => {
    const ctx = makeCoverTestEngine([
      makeTrack({
        id: "t-ok",
        title: "Completa",
        has_cover: true,
        coverRef: TEST_SVG_COVER,
      }),
    ]);

    render(<App initialEngineMode="demo" engineOverride={ctx.engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Completa");

    fireEvent.click(screen.getByRole("button", { name: "Atualizar capas" }));
    await screen.findByText("Todas as faixas já têm capa");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("defaults 'Cortar capa em quadrado' to ON in Configurações and persists via saveCoverSettings", async () => {
    const ctx = makeCoverTestEngine([]);

    render(<App initialEngineMode="demo" engineOverride={ctx.engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Configurações" }));

    const checkbox = (await screen.findByRole("checkbox", {
      name: "Cortar capa em quadrado",
    })) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    expect(
      screen.getByText(
        "Recorta capas retangulares no centro para formato quadrado em novos downloads e ao atualizar capas.",
      ),
    ).toBeInTheDocument();

    fireEvent.click(checkbox);

    await waitFor(() => {
      expect(ctx.saveCoverSettings).toHaveBeenCalledWith(false);
    });
    expect(checkbox.checked).toBe(false);
  });

  it("surfaces a non-blocking warning toast when a download finishes with cover_warning", async () => {
    const ctx = makeCoverTestEngine([]);

    render(<App initialEngineMode="demo" engineOverride={ctx.engine} />);

    act(() => {
      ctx.emitDownloadJob({
        job_id: "job-warn-1",
        query: "Faixa Teste",
        source_url: "mock://track-1",
        format: "m4a",
        status: "done",
        progress_pct: 100,
        output_path: "Music/Faixa Teste.m4a",
        cover_warning: "Capa não encontrada; áudio salvo sem imagem.",
        error_message: null,
        created_at: new Date().toISOString(),
      });
    });

    await screen.findByText("Download concluído sem capa");
    expect(screen.getByText("Capa não encontrada; áudio salvo sem imagem.")).toBeInTheDocument();
    expect(screen.getByText("Concluído")).toBeInTheDocument();
  });

  it("resolveSafeCoverUrl allows authenticated proxy cover routes and rejects local paths and tokens", () => {
    expect(resolveSafeCoverUrl("/local-api/api/tracks/t1/cover")).toBe("/local-api/api/tracks/t1/cover");
    expect(resolveSafeCoverUrl("/api/tracks/t1/cover")).toBe("/local-api/api/tracks/t1/cover");
    expect(resolveSafeCoverUrl("/home/alice/cover.jpg")).toBeNull();
    expect(resolveSafeCoverUrl("C:\\Users\\alice\\cover.jpg")).toBeNull();
    expect(resolveSafeCoverUrl("/local-api/api/tracks/t1/cover?token=secret")).toBeNull();
    expect(resolveSafeCoverUrl("/api/tracks/t1/cover?token=secret")).toBeNull();
    expect(resolveSafeCoverUrl("/api/tracks/../secret/cover")).toBeNull();
  });

  it("HttpEngine maps track coverRef to /local-api/api/tracks/:id/cover and calls cover endpoints", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/local-api/api/library?")) {
        return new Response(
          JSON.stringify({
            items: [
              makeTrack({
                id: "track-1",
                title: "Com Capa API",
                has_cover: true,
                coverRef: "/api/tracks/track-1/cover",
              }),
              makeTrack({
                id: "track-2",
                title: "Com Capa Null",
                has_cover: true,
                coverRef: null,
              }),
            ],
            filtered_count: 2,
            total_count: 2,
            total_duration_sec: 400,
            next_cursor: null,
            facets: { artists: [], albums: [], genres: [], labels: [], formats: [], statuses: [] },
          }),
          { status: 200 },
        );
      }
      if (url === "/local-api/api/settings/covers" && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ square_crop: true }), { status: 200 });
      }
      if (url === "/local-api/api/settings/covers" && init?.method === "POST") {
        return new Response(JSON.stringify({ square_crop: false }), { status: 200 });
      }
      if (url === "/local-api/api/tracks/covers/plan") {
        return new Response(
          JSON.stringify({
            plan_id: "p-1",
            kind: "embed_covers",
            title: "Plano · atualizar capas",
            items: ["Artista - Faixa"],
            expires_at: "2026-12-06T10:00:00Z",
          }),
          { status: 200 },
        );
      }
      if (url === "/local-api/api/tracks/covers/execute") {
        return new Response(
          JSON.stringify({
            activity_id: "act-1",
            updated: 1,
            skipped_no_source: [],
            failed: [],
            total: 1,
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    });

    const http = new HttpEngine({ baseUrl: "/local-api", fetch: fetchMock as unknown as typeof fetch });

    const lib = await http.queryLibrary();
    expect(lib.items[0].coverRef).toBe("/local-api/api/tracks/track-1/cover");
    expect(lib.items[1].coverRef).toBe("/local-api/api/tracks/track-2/cover");

    expect(await http.getCoverSettings()).toEqual({ square_crop: true });
    expect(await http.saveCoverSettings(false)).toEqual({ square_crop: false });
    const plan = await http.planCoverBackfill();
    expect(plan.kind).toBe("embed_covers");
    const exec = await http.executeCoverBackfill("p-1");
    expect(exec.updated).toBe(1);
    expect(exec.activity_id).toBe("act-1");
  });
});
