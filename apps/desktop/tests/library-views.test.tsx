import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deriveTrackTagsComplete,
  filterAndSortLibraryTrackIds,
  filterAndSortLibraryTracks,
  trackHasCompleteTags,
  type ActivityLogEntry,
  type LibraryFilters,
  type LibraryQueryResult,
  type PlanCard,
  type Track,
} from "@udeck/contracts";
import { App } from "../src/App";
import { mockEngine, resetMockPlayback, type PrototypePlaybackEngine } from "../src/mockEngine";
import {
  LIBRARY_VIEW_STORAGE_KEY,
  computeVisibleGridCount,
  expandSearchTracksForViewMode,
  formatMissingTagsTooltip,
  getGridColumnCount,
  getGridFillerSpan,
  getMissingTagFields,
  groupTracksByAlbum,
  groupTracksByArtist,
} from "../src/lib/libraryViews";

function makeTrack(overrides: Partial<Track> & { id: string; title: string }): Track {
  const base: Track = {
    id: overrides.id,
    path: `Music/${overrides.id}.m4a`,
    title: overrides.title,
    artist: "Artista Padrão",
    album: "Álbum Padrão",
    album_artist: undefined,
    albumArtist: undefined,
    track_number: 1,
    trackNumber: 1,
    disc_number: 1,
    year: 2020,
    genre: "Rock",
    labels: [],
    duration_sec: 180,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 5_000_000,
    has_cover: true,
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

function makeTestEngine(initialTracks: Track[]) {
  let tracks = initialTracks.map((t) =>
    t.tagsComplete === undefined ? { ...t, tagsComplete: deriveTrackTagsComplete(t) } : t
  );
  const activities: ActivityLogEntry[] = [];
  const pendingTrashPlans = new Map<string, string[]>();
  let nextPlanNum = 1;

  const playSpy = vi.fn(async (trackIds: string[], startIndex = 0) =>
    mockEngine.play(trackIds, startIndex)
  );
  const enqueueSpy = vi.fn(async (trackIds: string[], mode: "end" | "next") =>
    mockEngine.enqueue(trackIds, mode)
  );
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
    }
  );
  const planTrashTracksSpy = vi.fn(async (trackIds: string[]): Promise<PlanCard> => {
    const unique = [...new Set(trackIds)];
    const found = unique
      .map((id) => tracks.find((t) => t.id === id))
      .filter((t): t is Track => Boolean(t));
    if (found.length === 0) throw new Error("Nenhuma faixa encontrada para mover para a lixeira.");
    const planId = `test-trash-plan-${nextPlanNum++}`;
    pendingTrashPlans.set(
      planId,
      found.map((t) => t.id)
    );
    return {
      plan_id: planId,
      kind: "move_to_trash",
      title: "Plano · mover para .trash",
      items: found.map((t) => (t.artist ? `${t.artist} - ${t.title}` : t.title)),
      expires_at: new Date(Date.now() + 900_000).toISOString(),
    };
  });
  const executeTrashTracksSpy = vi.fn(async (planId: string): Promise<ActivityLogEntry> => {
    const ids = pendingTrashPlans.get(planId);
    if (!ids) throw new Error("Plano expirado ou desconhecido.");
    pendingTrashPlans.delete(planId);
    const idSet = new Set(ids);
    const removed = tracks.filter((t) => idSet.has(t.id)).map((t) => structuredClone(t));
    tracks = tracks.filter((t) => !idSet.has(t.id));
    const entry: ActivityLogEntry = {
      id: `test-trash-act-${activities.length + 1}`,
      action: "move_to_trash",
      targets: removed.map((t) => (t.artist ? `${t.artist} - ${t.title}` : t.title)),
      before_state: { tracks: removed },
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
      undone: false,
    };
    activities.unshift(entry);
    return entry;
  });
  const undoActivitySpy = vi.fn(async (activityId?: string): Promise<ActivityLogEntry> => {
    const idx = activityId
      ? activities.findIndex((a) => a.id === activityId && !a.undone)
      : activities.findIndex((a) => a.action !== "download" && !a.undone);
    if (idx < 0) throw new Error("Unknown activity ID");
    const entry = activities[idx];
    if (entry.action === "move_to_trash" && Array.isArray(entry.before_state?.tracks)) {
      const restored = entry.before_state.tracks as Track[];
      for (const prev of restored) {
        if (!tracks.some((t) => t.id === prev.id)) {
          tracks = [prev, ...tracks];
        }
      }
    }
    const undone = { ...entry, undone: true };
    activities[idx] = undone;
    return undone;
  });

  const engine: PrototypePlaybackEngine = {
    ...mockEngine,
    listLibrary: async () => tracks,
    refreshLibrary: async () => tracks,
    queryLibrary: queryLibrarySpy,
    queryLibraryTrackIds: async (filters: Partial<LibraryFilters> = {}) =>
      filterAndSortLibraryTrackIds(tracks, filters),
    getIncompleteTagsCount: async () =>
      tracks.filter((t) => t.status !== "missing" && !trackHasCompleteTags(t)).length,
    getTracksByIds: async (ids: string[]) => tracks.filter((t) => ids.includes(t.id)),
    planTrashTracks: planTrashTracksSpy,
    executeTrashTracks: executeTrashTracksSpy,
    listActivity: async () => [...activities],
    undoActivity: undoActivitySpy,
    play: playSpy,
    enqueue: enqueueSpy,
  };

  return {
    engine,
    playSpy,
    enqueueSpy,
    queryLibrarySpy,
    planTrashTracksSpy,
    executeTrashTracksSpy,
    undoActivitySpy,
    getTracks: () => tracks,
    getActivities: () => activities,
  };
}

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
  fireEvent(window, new Event("resize"));
}

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, "", "/chat");
  setViewportWidth(1280);
  resetMockPlayback();
});

afterEach(() => {
  resetMockPlayback();
});

describe("libraryViews pure helpers", () => {
  it("uses a localized mock reason for duplicate recommendations", async () => {
    const groups = await mockEngine.listDuplicates();
    expect(groups[0]?.verdict?.reason).toBe("A maior taxa de bits vence.");
  });

  it("computes missing tag fields and tooltip", () => {
    const t = makeTrack({
      id: "m1",
      title: "Sem Tags",
      artist: "Artista",
      album: "",
      year: null,
      has_cover: false,
    });
    const fields = getMissingTagFields(t);
    expect(fields).toEqual(["álbum", "ano", "capa"]);
    expect(formatMissingTagsTooltip(fields)).toBe("Faltam: álbum, ano, capa");
  });

  it("groups tracks by albumArtist/artist + album with Sem álbum last and trackNumber/title ordering", () => {
    const tracks: Track[] = [
      makeTrack({ id: "no-1", title: "Zebra Raw", artist: "A", album: "", trackNumber: null }),
      makeTrack({
        id: "alb-2",
        title: "Faixa B",
        artist: "Banda feat. X",
        albumArtist: "Banda",
        album: "Disco 1",
        trackNumber: null,
        year: null,
      }),
      makeTrack({
        id: "alb-1",
        title: "Faixa 2",
        artist: "Banda",
        album: "Disco 1",
        trackNumber: 2,
        year: null,
      }),
      makeTrack({
        id: "alb-3",
        title: "Faixa 1",
        artist: "Banda",
        album: "Disco 1",
        trackNumber: 1,
        year: null,
      }),
      makeTrack({
        id: "no-2",
        title: "Alpha Raw",
        artist: "A",
        album: "   ",
        trackNumber: null,
      }),
    ];

    const groups = groupTracksByAlbum(tracks);
    expect(groups).toHaveLength(2);
    expect(groups[0].title).toBe("Disco 1");
    expect(groups[0].artist).toBe("Banda");
    expect(groups[0].missingYear).toBe(true);
    expect(groups[0].tracks.map((t) => t.title)).toEqual(["Faixa 1", "Faixa 2", "Faixa B"]);
    expect(groups[1].title).toBe("Sem álbum");
    expect(groups[1].isNoAlbum).toBe(true);
    expect(groups[1].tracks.map((t) => t.title)).toEqual(["Alpha Raw", "Zebra Raw"]);
  });

  it("computes grid columns, filler spans, and whole-row progressive batching", () => {
    expect(getGridColumnCount(1400)).toBe(5);
    expect(getGridColumnCount(1280)).toBe(5);
    expect(getGridColumnCount(1000)).toBe(4);
    expect(getGridColumnCount(750)).toBe(3);
    expect(getGridColumnCount(500)).toBe(2);

    expect(getGridFillerSpan(10, 5)).toBe(0);
    expect(getGridFillerSpan(12, 5)).toBe(3);
    expect(getGridFillerSpan(0, 5)).toBe(0);

    expect(computeVisibleGridCount(150, 5, 40)).toBe(150);
    expect(computeVisibleGridCount(223, 5, 40)).toBe(200);
    expect(computeVisibleGridCount(223, 3, 66)).toBe(198);
    expect(computeVisibleGridCount(223, 5, 50)).toBe(223);
  });
});

describe("Library views (Lista / Álbuns / Grade) UI", () => {
  it("uses fixed-height shell with inner scroll region for 40+ tracks", async () => {
    const fortyFiveTracks = Array.from({ length: 45 }, (_, i) =>
      makeTrack({
        id: `t-${i + 1}`,
        title: `Música ${String(i + 1).padStart(2, "0")}`,
        artist: "Artista Longo",
        album: "Álbum Grande",
        created_at: 1760000000 + i,
      })
    );
    const { engine } = makeTestEngine(fortyFiveTracks);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Música 45");

    const shell = document.querySelector(".content-page.library-page-shell");
    const host = document.querySelector(".content-scroll.library-content-host");
    const scrollRegion = screen.getByTestId("library-scroll-region");

    expect(shell).not.toBeNull();
    expect(host).not.toBeNull();
    expect(scrollRegion).toHaveClass("library-scroll-region");
    const renderedRows = document.querySelectorAll(".library-dense-row");
    expect(renderedRows.length).toBeGreaterThan(0);
    expect(renderedRows.length).toBeLessThan(45);
  });

  it("renders segmented control Lista | Álbuns | Grade before Atualizar and persists across reload", async () => {
    const { engine } = makeTestEngine([
      makeTrack({ id: "t1", title: "Primeira", artist: "A", album: "Alb A" }),
      makeTrack({ id: "t2", title: "Segunda", artist: "A", album: "Alb A" }),
    ]);
    const { unmount } = render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Primeira");

    const group = screen.getByRole("group", { name: "Modo de visualização" });
    const listaBtn = within(group).getByRole("button", { name: "Lista" });
    const albunsBtn = within(group).getByRole("button", { name: "Álbuns" });
    const gradeBtn = within(group).getByRole("button", { name: "Grade" });
    const refreshBtn = screen.getByRole("button", { name: "Atualizar biblioteca" });

    // Segmented control appears before Atualizar in DOM
    expect(group.compareDocumentPosition(refreshBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(listaBtn).toHaveAttribute("aria-pressed", "true");
    expect(albunsBtn).toHaveAttribute("aria-pressed", "false");
    expect(gradeBtn).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(albunsBtn);
    expect(albunsBtn).toHaveAttribute("aria-pressed", "true");
    expect(window.localStorage.getItem(LIBRARY_VIEW_STORAGE_KEY)).toBe("albums");
    expect(screen.getByRole("heading", { name: "Alb A" })).toBeInTheDocument();

    fireEvent.click(gradeBtn);
    expect(gradeBtn).toHaveAttribute("aria-pressed", "true");
    expect(window.localStorage.getItem(LIBRARY_VIEW_STORAGE_KEY)).toBe("grid");
    expect(document.querySelector(".library-grid-card")).not.toBeNull();

    unmount();

    // Remount -> persisted "grid" view is restored
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Primeira");
    expect(screen.getByRole("button", { name: "Grade" })).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelector(".library-grid-card")).not.toBeNull();
  });

  it("renders summary row actions, toggles incomplete filter, replaces summary row with bulk bar, and preserves selection across views", async () => {
    const tracks = [
      makeTrack({ id: "t1", title: "Completa 1", artist: "Artista 1", album: "Alb 1", year: 2021 }),
      makeTrack({ id: "t2", title: "Incompleta 1", artist: "Artista 2", album: "", year: null, has_cover: false }),
      makeTrack({ id: "t3", title: "Completa 2", artist: "Artista 1", album: "Alb 1", year: 2021 }),
    ];
    const { engine, playSpy } = makeTestEngine(tracks);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Completa 1");

    // Summary row has Tocar todas, Embaralhar, and amber incomplete toggle button
    expect(screen.getByRole("button", { name: "Tocar todas" })).toBeInTheDocument();
    const shuffleBtn = screen.getByRole("button", { name: "Embaralhar" });
    fireEvent.click(shuffleBtn);
    await waitFor(() => expect(playSpy).toHaveBeenCalledTimes(1));
    const playedIds = playSpy.mock.calls[0][0] as string[];
    expect(new Set(playedIds)).toEqual(new Set(["t1", "t2", "t3"]));

    const scrollRegion = screen.getByTestId("library-scroll-region");
    const incompleteBtn = screen.getByRole("button", { name: "1 com tags incompletas" });
    fireEvent.click(incompleteBtn);
    await waitFor(() => {
      expect(within(scrollRegion).queryByText("Completa 1")).not.toBeInTheDocument();
      expect(within(scrollRegion).getByText("Incompleta 1")).toBeInTheDocument();
    });
    // Toggle off
    fireEvent.click(screen.getByRole("button", { name: "1 com tags incompletas" }));
    await within(scrollRegion).findByText("Completa 1");

    // Select a track -> bulk bar replaces summary row in place
    fireEvent.click(screen.getByLabelText("Selecionar Completa 1"));
    const summarySlot = document.querySelector(".library-summary-slot")!;
    expect(within(summarySlot as HTMLElement).getByRole("region", { name: "Ações em lote" })).toBeInTheDocument();
    expect(within(summarySlot as HTMLElement).queryByRole("button", { name: "Tocar todas" })).not.toBeInTheDocument();
    expect(within(summarySlot as HTMLElement).getByRole("button", { name: "Editar tags" })).toBeInTheDocument();
    expect(within(summarySlot as HTMLElement).getByRole("button", { name: "Limpar seleção" })).toBeInTheDocument();

    // Switch to Álbuns and Grade -> selection persists
    fireEvent.click(screen.getByRole("button", { name: "Álbuns" }));
    expect(screen.getByText("1 de 3 selecionadas")).toBeInTheDocument();
    expect(screen.getByLabelText("Selecionar Completa 1")).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Grade" }));
    expect(screen.getByText("1 de 3 selecionadas")).toBeInTheDocument();
    expect(screen.getByLabelText("Selecionar Completa 1")).toBeChecked();
  });

  it("hides incomplete count button when all tracks have complete tags", async () => {
    const { engine } = makeTestEngine([
      makeTrack({ id: "t1", title: "Tudo Certo", artist: "A", album: "B", year: 2022, has_cover: true }),
    ]);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Tudo Certo");
    expect(screen.queryByRole("button", { name: /com tags incompletas/i })).not.toBeInTheDocument();
  });

  it("Lista view: sticky header, N faltando pill (no Faltam tags beside title), playing indicator, and keyboard Enter/Space", async () => {
    const tracks = [
      makeTrack({ id: "t1", title: "Faixa Tocando", artist: "Banda X", album: "Disco Y", year: 2022 }),
      makeTrack({ id: "t2", title: "Faixa Faltante", artist: "Banda Z", album: "", year: null, has_cover: true }),
    ];
    const { engine } = makeTestEngine(tracks);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Faixa Tocando");

    expect(document.querySelector(".library-col-header")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Faltam tags" })).not.toBeInTheDocument();

    const pill = screen.getByRole("button", { name: "2 faltando" });
    expect(pill).toHaveAttribute("title", "Faltam: álbum, ano");

    // Play first track -> teal title and "· Tocando" after artist
    fireEvent.click(screen.getAllByRole("button", { name: "Tocar" })[0]);
    await waitFor(() => {
      const playingRow = document.querySelector(".library-dense-row.playing");
      expect(playingRow).not.toBeNull();
      expect(within(playingRow as HTMLElement).getByText("Faixa Tocando")).toHaveClass("text-accent");
      expect(within(playingRow as HTMLElement).getAllByText(/· Tocando/).length).toBeGreaterThan(0);
    });

    // Clicking "2 faltando" opens editor drawer
    fireEvent.click(pill);
    expect(await screen.findByRole("dialog", { name: "Editar tags" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Editar tags" })).not.toBeInTheDocument());

    // Keyboard Space selects and Enter opens editor
    const rows = Array.from(document.querySelectorAll(".library-dense-row"));
    fireEvent.keyDown(rows[1], { key: " " });
    expect(rows[1]).toHaveClass("selected");
    fireEvent.keyDown(rows[1], { key: "Enter" });
    expect(await screen.findByRole("dialog", { name: "Editar tags" })).toBeInTheDocument();
  });

  it("Álbuns view: groups tracks, keeps Sem álbum last, shows ano ausente, expands >4 tracks, and plays/enqueues/edits album", async () => {
    const albumTracks = Array.from({ length: 6 }, (_, i) =>
      makeTrack({
        id: `alb-${i + 1}`,
        title: `Canção ${i + 1}`,
        artist: "Pink Floyd",
        album: "Animals",
        trackNumber: 6 - i,
        year: null,
        has_cover: true,
        created_at: 1760000100 + i,
      })
    );
    const rawTracks = [
      makeTrack({
        id: "raw-1",
        title: "youtube_clip_01",
        artist: "Desconhecido",
        album: "",
        year: null,
        has_cover: false,
        created_at: 1760000999, // Most recent -> would be first without "Sem álbum last" rule
      }),
      makeTrack({
        id: "raw-2",
        title: "youtube_clip_02",
        artist: "Desconhecido",
        album: "",
        year: null,
        has_cover: false,
        created_at: 1760000998,
      }),
    ];
    const { engine, playSpy, enqueueSpy } = makeTestEngine([...rawTracks, ...albumTracks]);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Canção 1");
    fireEvent.click(screen.getByRole("button", { name: "Álbuns" }));

    const headings = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(["Animals", "Sem álbum"]);

    const animalsSection = screen.getByRole("region", { name: "Animals" });
    expect(within(animalsSection).getByText("ano ausente")).toBeInTheDocument();
    expect(within(animalsSection).getByText(/Pink Floyd · ano ausente · 6 faixas/)).toBeInTheDocument();

    // First 4 tracks ordered by trackNumber (Canção 6 is track 1 .. Canção 3 is track 4)
    expect(within(animalsSection).getByText("Canção 6")).toBeInTheDocument();
    expect(within(animalsSection).getByText("Canção 3")).toBeInTheDocument();
    expect(within(animalsSection).queryByText("Canção 2")).not.toBeInTheDocument();

    // Expand to show remaining 2
    fireEvent.click(within(animalsSection).getByRole("button", { name: "Mostrar mais 2 faixas" }));
    expect(within(animalsSection).getByText("Canção 2")).toBeInTheDocument();
    expect(within(animalsSection).getByText("Canção 1")).toBeInTheDocument();
    fireEvent.click(within(animalsSection).getByRole("button", { name: "Mostrar menos" }));
    expect(within(animalsSection).queryByText("Canção 1")).not.toBeInTheDocument();

    // Album actions: Adicionar à fila, Tocar álbum, Editar álbum
    fireEvent.click(within(animalsSection).getByRole("button", { name: "Adicionar à fila" }));
    await waitFor(() => {
      expect(enqueueSpy).toHaveBeenCalled();
      expect(enqueueSpy.mock.calls[0].slice(0, 2)).toEqual([
        ["alb-6", "alb-5", "alb-4", "alb-3", "alb-2", "alb-1"],
        "end",
      ]);
    });

    fireEvent.click(within(animalsSection).getByRole("button", { name: "Tocar álbum" }));
    await waitFor(() => {
      expect(playSpy).toHaveBeenCalled();
      expect(playSpy.mock.calls[0].slice(0, 2)).toEqual([
        ["alb-6", "alb-5", "alb-4", "alb-3", "alb-2", "alb-1"],
        0,
      ]);
    });

    // Clicking a track inside the album plays it and queues the full album
    fireEvent.click(within(animalsSection).getByText("Canção 4"));
    await waitFor(() => {
      expect(playSpy).toHaveBeenCalledTimes(2);
      expect(playSpy.mock.calls[1].slice(0, 2)).toEqual([
        ["alb-6", "alb-5", "alb-4", "alb-3", "alb-2", "alb-1"],
        2,
      ]);
    });

    fireEvent.click(within(animalsSection).getByRole("button", { name: "Editar álbum" }));
    const bulkDialog = await screen.findByRole("dialog", { name: "Editar tags" });
    expect(within(bulkDialog).getByText("6 faixas selecionadas")).toBeInTheDocument();
    fireEvent.click(within(bulkDialog).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Editar tags" })).not.toBeInTheDocument());

    // Sem álbum group: meta + Corrigir tags das 2
    const noAlbumSection = screen.getByRole("region", { name: "Sem álbum" });
    expect(within(noAlbumSection).getByText("2 faixas com título bruto")).toBeInTheDocument();
    fireEvent.click(within(noAlbumSection).getByRole("button", { name: "Corrigir tags das 2" }));
    const noAlbumDrawer = await screen.findByRole("dialog", { name: "Editar tags" });
    expect(within(noAlbumDrawer).getByText("2 faixas selecionadas")).toBeInTheDocument();
  });

  it("Grade view: responsive columns (5/4/3/2), padding-bottom 100%, filler card span, navigation to chat, footer, and >200 whole-row batching", async () => {
    const sevenTracks = Array.from({ length: 7 }, (_, i) =>
      makeTrack({
        id: `g-${i + 1}`,
        title: `Faixa Grade ${i + 1}`,
        artist: "Artista G",
        album: "Álbum G",
        year: i === 0 ? null : 2021,
        created_at: 1760000100 - i,
      })
    );
    const { engine, playSpy } = makeTestEngine(sevenTracks);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Faixa Grade 1");
    fireEvent.click(screen.getByRole("button", { name: "Grade" }));

    // The download action stays one card wide at every grid size.
    const firstRow = () => document.querySelector('.library-grid [data-index="0"]') as HTMLElement;
    expect(firstRow().style.gridTemplateColumns).toMatch(/^repeat\(5, minmax\(0(px)?, 1fr\)\)$/);
    expect(document.querySelector(".library-grid-cover-wrap")).not.toBeNull();
    expect(screen.getByRole("button", { name: "1 faltando" })).toBeInTheDocument();
    expect(screen.getByText("7 de 7 faixas")).toBeInTheDocument();

    const filler = screen.getByRole("button", { name: /Baixar música/i });
    expect(filler).toHaveStyle({ gridColumn: "span 1" });

    // Resize to 1000px -> 4 columns; 7 items -> filler spans 1
    act(() => {
      setViewportWidth(1000);
    });
    expect(firstRow().style.gridTemplateColumns).toMatch(/^repeat\(4, minmax\(0(px)?, 1fr\)\)$/);
    expect(screen.getByRole("button", { name: /Baixar música/i })).toHaveStyle({ gridColumn: "span 1" });

    // Resize to 750px -> 3 columns; the action remains one card wide.
    act(() => {
      setViewportWidth(750);
    });
    expect(firstRow().style.gridTemplateColumns).toMatch(/^repeat\(3, minmax\(0(px)?, 1fr\)\)$/);
    expect(screen.getByRole("button", { name: /Baixar música/i })).toHaveStyle({ gridColumn: "span 1" });

    // Resize to 500px -> 2 columns; 7 items -> filler spans 1
    act(() => {
      setViewportWidth(500);
    });
    expect(firstRow().style.gridTemplateColumns).toMatch(/^repeat\(2, minmax\(0(px)?, 1fr\)\)$/);
    expect(screen.getByRole("button", { name: /Baixar música/i })).toHaveStyle({ gridColumn: "span 1" });

    // Cover image button starts playback at that track (no floating play overlay)
    expect(document.querySelector(".library-grid-play-btn")).toBeNull();
    const coverPlayBtn = screen.getByRole("button", { name: "Tocar Faixa Grade 2" });
    expect(coverPlayBtn).toHaveClass("library-grid-cover-play-btn");
    fireEvent.click(coverPlayBtn);
    await waitFor(() => {
      expect(playSpy).toHaveBeenCalled();
      expect(playSpy.mock.calls[0].slice(0, 2)).toEqual([
        ["g-1", "g-2", "g-3", "g-4", "g-5", "g-6", "g-7"],
        1,
      ]);
    });

    // Clicking filler navigates to chat and focuses composer
    fireEvent.click(screen.getByRole("button", { name: /Baixar música/i }));
    const composer = await screen.findByLabelText("Mensagem");
    expect(composer).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(composer));
  });

  it("Grade view: omits filler card when count is divisible by columns and batches >200 items in whole rows", async () => {
    const tenTracks = Array.from({ length: 10 }, (_, i) =>
      makeTrack({ id: `div-${i + 1}`, title: `Div ${i + 1}`, created_at: 1760000100 - i })
    );
    const { engine: tenEngine } = makeTestEngine(tenTracks);
    const { unmount } = render(<App initialEngineMode="demo" engineOverride={tenEngine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Div 1");
    fireEvent.click(screen.getByRole("button", { name: "Grade" }));
    // 10 % 5 === 0 -> no filler
    expect(screen.queryByRole("button", { name: /Baixar música/i })).not.toBeInTheDocument();
    unmount();

    // >200 items -> progressive whole-row batching
    window.localStorage.setItem(LIBRARY_VIEW_STORAGE_KEY, "grid");
    const manyTracks = Array.from({ length: 223 }, (_, i) =>
      makeTrack({ id: `many-${i + 1}`, title: `Track ${i + 1}`, created_at: 1760001000 - i })
    );
    const { engine: manyEngine } = makeTestEngine(manyTracks);
    render(<App initialEngineMode="demo" engineOverride={manyEngine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Track 1");

    // 1280px -> 5 columns -> chunked pagination (100/page) + row virtualization (<= 40 DOM cards, whole rows)
    const initialCards = document.querySelectorAll(".library-grid-card").length;
    expect(initialCards).toBeGreaterThan(0);
    expect(initialCards).toBeLessThanOrEqual(40);
    expect(initialCards % 5).toBe(0);
    expect(screen.getByText(/^(100|200|223) de 223 faixas$/)).toBeInTheDocument();

    // Scroll near bottom of inner scroll region -> keeps DOM cards virtualized
    const scrollRegion = screen.getByTestId("library-scroll-region");
    Object.defineProperty(scrollRegion, "scrollHeight", { value: 2000, configurable: true });
    Object.defineProperty(scrollRegion, "clientHeight", { value: 600, configurable: true });
    Object.defineProperty(scrollRegion, "scrollTop", { value: 1300, configurable: true });
    fireEvent.scroll(scrollRegion);

    await waitFor(() => {
      expect(document.querySelectorAll(".library-grid-card").length).toBeLessThanOrEqual(40);
    });
    expect(screen.getByText(/^(100|200|223) de 223 faixas$/)).toBeInTheDocument();
  });

  it("Apagar flow: opens Plan Card without deleting first, removes on Confirmar, supports Undo and bulk Apagar", async () => {
    const sampleTracks: Track[] = [
      makeTrack({
        id: "del-1",
        path: "/home/user/Music/Track One.m4a",
        title: "Faixa Um",
        artist: "Artista Um",
        created_at: 1760000003,
      }),
      makeTrack({
        id: "del-2",
        path: "/home/user/Music/Track Two.m4a",
        title: "Faixa Dois",
        artist: "Artista Dois",
        created_at: 1760000002,
      }),
      makeTrack({
        id: "del-3",
        path: "/home/user/Music/Track Three.m4a",
        title: "Faixa Três",
        artist: "Artista Três",
        created_at: 1760000001,
      }),
    ];
    const {
      engine,
      planTrashTracksSpy,
      executeTrashTracksSpy,
      undoActivitySpy,
      getTracks,
      getActivities,
    } = makeTestEngine(sampleTracks);

    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Faixa Um");

    // Single-track "Apagar" opens Plan Card and does NOT delete before Confirmar
    const apagarBtns = screen.getAllByRole("button", { name: "Apagar" });
    fireEvent.click(apagarBtns[0]);

    const dialog = await screen.findByRole("dialog", { name: "Mover para a lixeira (.trash)" });
    expect(planTrashTracksSpy).toHaveBeenCalledWith(["del-1"]);
    expect(executeTrashTracksSpy).not.toHaveBeenCalled();
    expect(getTracks()).toHaveLength(3);
    expect(within(dialog).getByText("1 faixa será movida para .trash (30 dias para desfazer).")).toBeInTheDocument();
    expect(within(dialog).getByText("Artista Um - Faixa Um")).toBeInTheDocument();
    expect(within(dialog).queryByText(/\/home\/user/)).not.toBeInTheDocument();

    // Cancel keeps track intact
    fireEvent.click(within(dialog).getByText("Cancelar"));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Mover para a lixeira (.trash)" })).not.toBeInTheDocument();
    });
    expect(executeTrashTracksSpy).not.toHaveBeenCalled();
    expect(getTracks()).toHaveLength(3);

    // Reopen and Confirmar -> removes track from Library and records undoable entry
    fireEvent.click(screen.getAllByRole("button", { name: "Apagar" })[0]);
    const dialog2 = await screen.findByRole("dialog", { name: "Mover para a lixeira (.trash)" });
    fireEvent.click(within(dialog2).getByRole("button", { name: "Confirmar" }));

    await waitFor(() => {
      expect(executeTrashTracksSpy).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Faixa Um")).not.toBeInTheDocument();
    });
    expect(getTracks().map((t) => t.id)).toEqual(["del-2", "del-3"]);
    expect(getActivities()).toHaveLength(1);
    expect(getActivities()[0].action).toBe("move_to_trash");
    expect(getActivities()[0].undone).toBe(false);

    // Undo from toast restores the track cleanly
    const undoBtn = await screen.findByRole("button", { name: "Desfazer" });
    fireEvent.click(undoBtn);
    await waitFor(() => {
      expect(undoActivitySpy).toHaveBeenCalledTimes(1);
    });
    await screen.findByText("Faixa Um");
    expect(getTracks()).toHaveLength(3);

    // Bulk "Apagar": select 2 tracks -> click Apagar in bulk bar -> Confirmar removes both
    fireEvent.click(screen.getByLabelText("Selecionar Faixa Um"));
    fireEvent.click(screen.getByLabelText("Selecionar Faixa Dois"));
    const bulkRegion = screen.getByRole("region", { name: "Ações em lote" });
    fireEvent.click(within(bulkRegion).getByRole("button", { name: "Apagar" }));

    const bulkDialog = await screen.findByRole("dialog", { name: "Mover para a lixeira (.trash)" });
    expect(within(bulkDialog).getByText("2 faixas serão movidas para .trash (30 dias para desfazer).")).toBeInTheDocument();
    expect(within(bulkDialog).getByText("Artista Um - Faixa Um")).toBeInTheDocument();
    expect(within(bulkDialog).getByText("Artista Dois - Faixa Dois")).toBeInTheDocument();

    fireEvent.click(within(bulkDialog).getByRole("button", { name: "Confirmar" }));
    await waitFor(() => {
      expect(screen.queryByText("Faixa Um")).not.toBeInTheDocument();
      expect(screen.queryByText("Faixa Dois")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Faixa Três")).toBeInTheDocument();
    expect(getTracks().map((t) => t.id)).toEqual(["del-3"]);
  });

  it("bug-1: expands search in albums and artists modes to show whole matching albums and artists", async () => {
    const albumTracks: Track[] = [
      makeTrack({
        id: "alb-1",
        title: "Unique Beacon Song",
        artist: "Aurora Band",
        album: "Northern Lights",
        track_number: 1,
        trackNumber: 1,
      }),
      makeTrack({
        id: "alb-2",
        title: "Second Star",
        artist: "Aurora Band",
        album: "Northern Lights",
        track_number: 2,
        trackNumber: 2,
      }),
      makeTrack({
        id: "alb-3",
        title: "Third Horizon",
        artist: "Aurora Band",
        album: "Northern Lights",
        track_number: 3,
        trackNumber: 3,
      }),
      makeTrack({
        id: "alb-4",
        title: "Solar Flare",
        artist: "Aurora Band",
        album: "Eclipse",
        track_number: 1,
        trackNumber: 1,
      }),
      makeTrack({
        id: "alb-5",
        title: "Lunar Tide",
        artist: "Aurora Band",
        album: "Eclipse",
        track_number: 2,
        trackNumber: 2,
      }),
      makeTrack({
        id: "other-1",
        title: "Unrelated Track",
        artist: "Other Artist",
        album: "Other Album",
        track_number: 1,
        trackNumber: 1,
      }),
    ];

    const { engine } = makeTestEngine(albumTracks);
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Unique Beacon Song");

    // Switch to Álbuns mode
    fireEvent.click(screen.getByRole("button", { name: "Álbuns" }));
    await screen.findByText("Northern Lights");

    // Search for a single song in Northern Lights
    const searchInput = screen.getByPlaceholderText("Buscar título, artista ou álbum");
    fireEvent.change(searchInput, { target: { value: "Unique Beacon" } });

    await waitFor(() => {
      expect(screen.getByText("Northern Lights")).toBeInTheDocument();
      // The whole album (all 3 tracks) must be shown, NOT demoted to "Sem álbum"
      expect(screen.getByText("Second Star")).toBeInTheDocument();
      expect(screen.getByText("Third Horizon")).toBeInTheDocument();
      expect(screen.queryByText("Sem álbum")).not.toBeInTheDocument();
      expect(screen.queryByText("Eclipse")).not.toBeInTheDocument();
    });

    // Also verify expandSearchTracksForViewMode for both albums and artists modes
    const expandedAlbums = expandSearchTracksForViewMode(albumTracks, "Unique Beacon", "albums");
    expect(expandedAlbums.map((t) => t.id)).toEqual(["alb-1", "alb-2", "alb-3"]);

    const expandedArtists = expandSearchTracksForViewMode(albumTracks, "Unique Beacon", "artists");
    expect(expandedArtists.map((t) => t.id)).toEqual([
      "alb-4",
      "alb-5",
      "alb-1",
      "alb-2",
      "alb-3",
    ]);

    expect(expandSearchTracksForViewMode(albumTracks, "NoSuchSongXYZ", "albums")).toEqual([]);
    expect(expandSearchTracksForViewMode(albumTracks, "NoSuchSongXYZ", "artists")).toEqual([]);
  });

  it("unifies album artist and artist variants differing by case or extra spaces using the most frequent spelling", () => {
    const variants: Track[] = [
      makeTrack({ id: "v1", title: "One", artist: "ABA", album: "Debut", albumArtist: "ABA", album_artist: "ABA", track_number: 1, trackNumber: 1 }),
      makeTrack({ id: "v2", title: "Two", artist: "Aba", album: "Debut", albumArtist: "Aba", album_artist: "Aba", track_number: 2, trackNumber: 2 }),
      makeTrack({ id: "v3", title: "Three", artist: "  Aba  ", album: "Debut", albumArtist: "  Aba  ", album_artist: "  Aba  ", track_number: 3, trackNumber: 3 }),
      makeTrack({ id: "v4", title: "Four", artist: "aba", album: "Debut", albumArtist: "aba", album_artist: "aba", track_number: 4, trackNumber: 4 }),
    ];

    const albums = groupTracksByAlbum(variants);
    expect(albums).toHaveLength(1);
    expect(albums[0].artist).toBe("Aba");

    const artists = groupTracksByArtist(variants);
    expect(artists).toHaveLength(1);
    expect(artists[0].name).toBe("Aba");
  });

  it("strips VEVO suffix and merges AnavitoriaVEVO with Anavitória while preserving standalone VEVO", () => {
    const vevoTracks: Track[] = [
      makeTrack({ id: "vevo-1", title: "Trevo", artist: "AnavitoriaVEVO", album: "Anavitória", albumArtist: "AnavitoriaVEVO", track_number: 1, trackNumber: 1 }),
      makeTrack({ id: "vevo-2", title: "Fica", artist: "Anavitória", album: "Anavitória", albumArtist: "Anavitória", track_number: 2, trackNumber: 2 }),
      makeTrack({ id: "vevo-3", title: "Intro", artist: "VEVO", album: "", albumArtist: "" }),
    ];

    const artists = groupTracksByArtist(vevoTracks);
    expect(artists).toHaveLength(2);
    const anavitoria = artists.find((a) => a.key === "anavitoria");
    expect(anavitoria).toBeDefined();
    expect(anavitoria!.name).toBe("Anavitória");
    expect(anavitoria!.tracks.map((t) => t.id)).toEqual(["vevo-1", "vevo-2"]);

    const standalone = artists.find((a) => a.key === "vevo");
    expect(standalone?.name).toBe("VEVO");
  });
});
