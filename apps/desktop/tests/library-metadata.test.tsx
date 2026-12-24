import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyTrackTagsPatch,
  deriveTrackTagsComplete,
  filterAndSortLibraryTrackIds,
  filterAndSortLibraryTracks,
  trackHasCompleteTags,
  validateTrackTagsPatch,
  type ActivityLogEntry,
  type BulkEditPlan,
  type LibraryFilters,
  type MetadataSuggestField,
  type Track,
  type TrackTagsPatch,
} from "@udeck/contracts";
import { App } from "../src/App";
import { mockEngine, type PrototypeEngine } from "../src/mockEngine";

function makeMetadataTestEngine(initialTracks: Track[]) {
  let tracks = initialTracks.map((t) => ({ ...t, tagsComplete: deriveTrackTagsComplete(t) }));
  const activities: ActivityLogEntry[] = [];

  const engine: PrototypeEngine = {
    ...mockEngine,
    listLibrary: async () => tracks,
    refreshLibrary: async () => tracks,
    queryLibrary: async (filters: Partial<LibraryFilters> = {}, options = {}) =>
      filterAndSortLibraryTracks(tracks, filters, { cursor: options.cursor, limit: options.limit }),
    queryLibraryTrackIds: async (filters: Partial<LibraryFilters> = {}) =>
      filterAndSortLibraryTrackIds(tracks, filters),
    getIncompleteTagsCount: async () =>
      tracks.filter((t) => t.status !== "missing" && !trackHasCompleteTags(t)).length,
    getTracksByIds: async (ids: string[]) => tracks.filter((t) => ids.includes(t.id)),
    listActivity: async () => [...activities],
    suggestMetadata: async (field: MetadataSuggestField, query: string) => {
      const pool = new Set<string>(field === "genre" ? ["Rock", "Jazz", "Pop"] : []);
      for (const t of tracks) {
        if (field === "artist" && t.artist) pool.add(t.artist);
        if (field === "album" && t.album) pool.add(t.album);
        if (field === "genre" && t.genre) pool.add(t.genre);
        if (field === "label") for (const l of t.labels ?? []) pool.add(l);
      }
      return [...pool].filter((x) => x.toLowerCase().includes(query.toLowerCase()));
    },
    updateTrackTags: vi.fn(async (id: string, patch: TrackTagsPatch) => {
      const v = validateTrackTagsPatch(patch);
      if (!v.valid) throw new Error(Object.values(v.errors)[0] ?? "Inválido");
      const idx = tracks.findIndex((t) => t.id === id);
      const before = structuredClone(tracks[idx]);
      const updated = applyTrackTagsPatch(before, patch);
      tracks = tracks.map((t) => (t.id === id ? updated : t));
      activities.unshift({
        id: `act-${activities.length + 1}`,
        action: "write_tags",
        targets: [updated.title],
        before_state: { tracks: [before] },
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 86400_000).toISOString(),
        undone: false,
      });
      return updated;
    }),
    bulkUpdateTags: vi.fn(async (plan: BulkEditPlan) => {
      const v = validateTrackTagsPatch(plan.patch);
      if (!v.valid) throw new Error(Object.values(v.errors)[0] ?? "Inválido");
      const beforeList: Track[] = [];
      const updatedList: Track[] = [];
      tracks = tracks.map((t) => {
        if (!plan.trackIds.includes(t.id)) return t;
        beforeList.push(structuredClone(t));
        const next = applyTrackTagsPatch(t, plan.patch, {
          addLabels: plan.addLabels,
          removeLabels: plan.removeLabels,
        });
        updatedList.push(next);
        return next;
      });
      const activityId = `act-bulk-${activities.length + 1}`;
      activities.unshift({
        id: activityId,
        action: "write_tags",
        targets: updatedList.map((t) => t.title),
        before_state: { tracks: beforeList },
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 86400_000).toISOString(),
        undone: false,
      });
      return { updated: updatedList, activityId };
    }),
    undoActivity: vi.fn(async (activityId: string) => {
      const idx = activities.findIndex((a) => a.id === activityId);
      const entry = activities[idx];
      const prevTracks = (entry.before_state.tracks as Track[]) ?? [];
      const prevById = new Map(prevTracks.map((t) => [t.id, t]));
      tracks = tracks.map((t) => prevById.get(t.id) ?? t);
      const undone = { ...entry, undone: true };
      activities[idx] = undone;
      return undone;
    }),
  };

  return { engine, getTracks: () => tracks };
}

function setPortugueseLocale() {
  Object.defineProperty(window.navigator, "language", { configurable: true, value: "pt-BR" });
  Object.defineProperty(window.navigator, "languages", { configurable: true, value: ["pt-BR"] });
}

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, "", "/chat");
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
});

describe("Library metadata editing, validation, labels, filters, and bulk undo", () => {
  it("edits a single track, validates year/title, updates Gênero & Etiquetas facets, and flips tagsComplete", async () => {
    const initial: Track[] = [
      {
        id: "t1",
        path: "Music/Unknown/Incomplete.mp3",
        title: "Faixa Incompleta",
        artist: "Polyphia",
        album: "",
        year: null,
        genre: "Rock",
        labels: [],
        duration_sec: 200,
        bitrate_kbps: 192,
        codec: "mp3",
        file_size_bytes: 4_000_000,
        has_cover: false,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1760000000,
      },
    ];
    const { engine, getTracks } = makeMetadataTestEngine(initial);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Faixa Incompleta");

    // Open "Sem tags completas" filter -> shows "3 faltando" pill with missing fields tooltip
    fireEvent.click(screen.getByRole("button", { name: /Filtros/i }));
    const pop = screen.getByRole("dialog", { name: "Filtros da biblioteca" });
    fireEvent.click(within(pop).getByRole("button", { name: /Sem tags completas \(1\)/i }));
    fireEvent.click(within(pop).getByRole("button", { name: "Aplicar" }));

    const incompleteChip = await screen.findByRole("button", { name: "3 faltando" });
    expect(incompleteChip).toHaveAttribute("title", "Faltam: álbum, ano, capa");

    // Clicking "3 faltando" opens the edit drawer
    fireEvent.click(incompleteChip);
    const drawer = await screen.findByRole("dialog", { name: "Editar tags" });

    // Validation blocks empty title and year 3000
    const titleInput = within(drawer).getByLabelText("Título");
    const yearInput = within(drawer).getByLabelText("Ano");
    fireEvent.change(titleInput, { target: { value: "   " } });
    fireEvent.change(yearInput, { target: { value: "3000" } });
    fireEvent.click(within(drawer).getByRole("button", { name: "Salvar" }));

    expect(await within(drawer).findByText("O título não pode ficar vazio.")).toBeInTheDocument();
    expect(within(drawer).getByText(/O ano deve estar entre 1900/)).toBeInTheDocument();

    // Fix fields + change genre to Jazz + add DB-only label "Estudo" + replace cover
    fireEvent.change(titleInput, { target: { value: "Faixa Completa" } });
    fireEvent.change(within(drawer).getByLabelText("Álbum"), { target: { value: "Remember That You Will Die" } });
    fireEvent.change(yearInput, { target: { value: "2022" } });
    fireEvent.change(within(drawer).getByLabelText("Gênero"), { target: { value: "Jazz" } });
    fireEvent.change(within(drawer).getByLabelText("Nova etiqueta"), { target: { value: "Estudo" } });
    fireEvent.click(within(drawer).getByRole("button", { name: "Adicionar etiqueta" }));
    const fileInput = within(drawer).getByTestId("tag-editor-cover-file-input");
    fireEvent.change(fileInput, {
      target: { files: [new File(["fake-png"], "cover.png", { type: "image/png" })] },
    });
    await within(drawer).findByTestId("tag-editor-cover-ready");
    fireEvent.click(within(drawer).getByRole("button", { name: "Salvar" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Editar tags" })).not.toBeInTheDocument();
    });

    // tagsComplete flipped -> "Sem tags completas" now empty; file path untouched
    await screen.findByText("Nenhuma faixa com esses filtros.");
    expect(getTracks()[0].path).toBe("Music/Unknown/Incomplete.mp3");
    expect(getTracks()[0].tagsComplete).toBe(true);
    expect(getTracks()[0].labels).toEqual(["Estudo"]);

    // Clear filters -> track appears with Jazz genre and no "Leitura local" banner or redundant format chip
    fireEvent.click(screen.getAllByRole("button", { name: "Limpar filtros" })[0]);
    await screen.findByText("Faixa Completa");
    expect(screen.queryByText(/Leitura local; nenhum arquivo foi alterado\./)).not.toBeInTheDocument();
    expect(screen.queryByText("mp3")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Filtros/i }));
    const pop2 = screen.getByRole("dialog", { name: "Filtros da biblioteca" });
    expect(within(pop2).getByLabelText(/Jazz/i)).toBeInTheDocument();
    expect(within(pop2).getByLabelText(/Estudo/i)).toBeInTheDocument();
  });

  it("shows a MusicBrainz before/after proposal and writes only after explicit confirmation", async () => {
    setPortugueseLocale();
    const initial: Track[] = [{
      id: "mb-track", path: "Music/MB.mp3", title: "Old Title", artist: "Artist",
      album: "Album", albumArtist: "Artist", year: 2001, trackNumber: 1,
      duration_sec: 180, bitrate_kbps: 192, codec: "mp3", file_size_bytes: 100,
      has_cover: false, fingerprint: null, is_live: false, status: "present", created_at: 1,
    }];
    const { engine } = makeMetadataTestEngine(initial);
    const patch = { title: "New Title", artist: "Artist", album: "Album", year: 2020, trackNumber: 2, coverRef: "data:image/jpeg;base64,AA==" };
    engine.suggestMusicBrainzMetadata = vi.fn(async () => ({
      matched: true,
      confidence: "medium",
      attempted: { album_searched: "Album", album_used: "Album", title_similarity: 99.2, local_duration_ms: 180000, catalog_duration_ms: 190000, similar_tracks_found: 1 },
      before: { title: "Old Title", artist: "Artist", album: "Album", year: 2001, trackNumber: 1, hasCover: false },
      after: { title: "New Title", artist: "Artist", album: "Album", year: 2020, trackNumber: 2, hasCover: true },
      patch,
    }));
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Old Title");
    fireEvent.keyDown(document.querySelector(".library-dense-row")!, { key: "Enter" });
    const drawer = await screen.findByRole("dialog", { name: "Editar tags" });
    fireEvent.click(within(drawer).getByRole("button", { name: "Buscar dados no MusicBrainz" }));
    const proposalHeadline = await within(drawer).findByTestId("musicbrainz-proposal-headline");
    expect(within(proposalHeadline).getByText("Dados encontrados no MusicBrainz")).toBeInTheDocument();
    expect(proposalHeadline).toHaveTextContent("Confiança");
    expect(proposalHeadline).toHaveTextContent("99.2%");
    expect(proposalHeadline).toHaveTextContent("10 s");
    expect(within(drawer).getByText("Old Title")).toHaveClass("line-through");
    expect(within(drawer).getByText("New Title")).toHaveClass("text-accent");
    const applyTitle = within(drawer).getByRole("checkbox", { name: "Aplicar Título" });
    expect(applyTitle).not.toBeChecked();
    const applyCover = within(drawer).getByRole("checkbox", { name: "Aplicar Capa" });
    expect(applyCover).toBeChecked();
    fireEvent.click(applyCover);
    const applyButton = within(drawer).getByRole("button", { name: "Aplicar 0 alterações" });
    expect(applyButton).toBeDisabled();
    expect(engine.updateTrackTags).not.toHaveBeenCalled();
    fireEvent.click(applyTitle);
    fireEvent.click(within(drawer).getByRole("button", { name: "Aplicar 1 alteração" }));
    await waitFor(() => expect(engine.updateTrackTags).toHaveBeenCalledWith("mb-track", { title: patch.title }));
    expect(await within(drawer).findByTestId("musicbrainz-applied")).toHaveTextContent("1 alteração gravada");
    fireEvent.click(within(drawer).getByRole("button", { name: "Desfazer" }));
    await waitFor(() => expect(engine.undoActivity).toHaveBeenCalledWith("act-1"));
  });

  it("prechecks empty fields and submits only selected MusicBrainz values", async () => {
    setPortugueseLocale();
    const initial: Track[] = [{
      id: "mb-empty", path: "Music/Empty.mp3", title: "Same title", artist: "", album: "Album",
      duration_sec: 180, bitrate_kbps: 192, codec: "mp3", file_size_bytes: 100, has_cover: false,
      fingerprint: null, is_live: false, status: "present", created_at: 1,
    }];
    const { engine } = makeMetadataTestEngine(initial);
    engine.suggestMusicBrainzMetadata = vi.fn(async () => ({
      matched: true,
      before: { title: "Same title", artist: "", album: "Album", hasCover: false },
      after: { title: "Same title", artist: "New Artist", album: "Album", hasCover: false },
      patch: { title: "Same title", artist: "New Artist", album: "Album" },
    }));
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Same title");
    fireEvent.keyDown(document.querySelector(".library-dense-row")!, { key: "Enter" });
    const drawer = await screen.findByRole("dialog", { name: "Editar tags" });
    fireEvent.click(within(drawer).getByRole("button", { name: "Buscar dados no MusicBrainz" }));
    expect(await within(drawer).findByRole("checkbox", { name: "Aplicar Artista" })).toBeChecked();
    fireEvent.click(within(drawer).getByRole("button", { name: "Aplicar 1 alteração" }));
    await waitFor(() => expect(engine.updateTrackTags).toHaveBeenCalledWith("mb-empty", { artist: "New Artist" }));
  });

  it("shows the API duration-mismatch reason and both durations", async () => {
    setPortugueseLocale();
    const initial: Track[] = [{
      id: "mb-failure", path: "Music/Long.mp3", title: "Track", artist: "Artist", album: "Album",
      duration_sec: 180, bitrate_kbps: 192, codec: "mp3", file_size_bytes: 100, has_cover: false,
      fingerprint: null, is_live: false, status: "present", created_at: 1,
    }];
    const { engine } = makeMetadataTestEngine(initial);
    engine.suggestMusicBrainzMetadata = vi.fn(async () => ({
      matched: false,
      failure: { reason: "duration_mismatch", local_duration_ms: 180000, catalog_durations_ms: [210000], similar_tracks_found: 1 },
      attempted: { album_searched: "Album", similar_tracks_found: 1 },
    }));
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Track");
    fireEvent.keyDown(document.querySelector(".library-dense-row")!, { key: "Enter" });
    const drawer = await screen.findByRole("dialog", { name: "Editar tags" });
    fireEvent.click(within(drawer).getByRole("button", { name: "Buscar dados no MusicBrainz" }));
    expect(await within(drawer).findByTestId("musicbrainz-no-proposal")).toHaveTextContent("180.0 s");
    expect(within(drawer).getByTestId("musicbrainz-no-proposal")).toHaveTextContent("210.0 s");
  });

  it("bulk-edits 6 tracks via diff Plan Card (first 5 + e mais 1) and reverts all 6 with one Undo", async () => {
    const sixTracks: Track[] = Array.from({ length: 6 }, (_, idx) => ({
      id: `bulk-${idx + 1}`,
      path: `Music/Track-${idx + 1}.m4a`,
      title: `Faixa ${idx + 1}`,
      artist: idx % 2 === 0 ? "Artista A" : "Artista B",
      album: "Album Original",
      year: 2020,
      genre: "Pop",
      labels: [],
      duration_sec: 180,
      bitrate_kbps: 256,
      codec: "m4a",
      file_size_bytes: 5_000_000,
      has_cover: true,
      fingerprint: null,
      is_live: false,
      status: "present",
      created_at: 1760000000 + idx,
    }));

    const { engine, getTracks } = makeMetadataTestEngine(sixTracks);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Faixa 1");

    // Select all 6 filtered tracks
    fireEvent.click(screen.getByLabelText("Selecionar todas as filtradas"));
    expect(await screen.findByText("6 selecionadas")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Editar tags" }));
    const drawer = await screen.findByRole("dialog", { name: "Editar tags" });
    expect(within(drawer).getByText("6 faixas selecionadas")).toBeInTheDocument();

    // Mixed artist shows "Vários valores" placeholder
    expect(within(drawer).getByLabelText("Artista")).toHaveAttribute("placeholder", "Vários valores");

    // Change only Gênero -> Rock (untouched fields stay unchanged)
    fireEvent.change(within(drawer).getByLabelText("Gênero"), { target: { value: "Rock" } });
    fireEvent.click(within(drawer).getByRole("button", { name: "Salvar" }));

    // Confirm Plan Card shows first 5 + "e mais 1"
    const planDialog = await screen.findByRole("dialog", { name: "Editar 6 faixas" });
    const diffBox = within(planDialog).getByTestId("bulk-edit-diff");
    expect(within(diffBox).getByText("Faixa 6")).toBeInTheDocument();
    expect(within(diffBox).getByText("Faixa 2")).toBeInTheDocument();
    expect(within(diffBox).queryByText("Faixa 1")).not.toBeInTheDocument();
    expect(within(diffBox).getByText("e mais 1")).toBeInTheDocument();

    fireEvent.click(within(planDialog).getByRole("button", { name: "Aplicar alterações" }));

    await waitFor(() => {
      expect(getTracks().every((t) => t.genre === "Rock")).toBe(true);
    });
    // Untouched artists preserved
    expect(getTracks()[0].artist).toBe("Artista A");
    expect(getTracks()[1].artist).toBe("Artista B");

    // Click "Desfazer" on toast -> reverts all 6 back to Pop in one Undo
    const undoBtns = await screen.findAllByRole("button", { name: "Desfazer" });
    fireEvent.click(undoBtns[undoBtns.length - 1]);

    await waitFor(() => {
      expect(getTracks().every((t) => t.genre === "Pop")).toBe(true);
    });
  });

  it("uses shadcn Drawer responsive direction, hides absolute paths, enforces dirty-state confirmation, comma tags, and Ctrl+Enter save", async () => {
    const { engine, getTracks } = makeMetadataTestEngine([
      {
        id: "t-abs",
        path: "/home/hulff/Music/Polyphia/Light.m4a",
        title: "Light",
        artist: "Polyphia",
        album: "Renaissance",
        year: 2016,
        genre: "Math Rock",
        labels: [],
        duration_sec: 220,
        bitrate_kbps: 256,
        codec: "m4a",
        file_size_bytes: 5_000_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1760000000,
      },
    ]);

    // 1. Desktop >= 768px -> direction="right"
    const { unmount } = render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Light");

    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    const drawer = await screen.findByRole("dialog", { name: "Editar tags" });
    expect(drawer).toHaveAttribute("data-vaul-drawer-direction", "right");

    // Never shows absolute path; shows filename only
    expect(within(drawer).getByText("Light.m4a")).toBeInTheDocument();
    expect(within(drawer).queryByText(/\/home\/hulff/)).not.toBeInTheDocument();

    // Salvar is disabled while clean; Cancelar closes immediately when clean
    const saveBtn = within(drawer).getByRole("button", { name: "Salvar" });
    expect(saveBtn).toBeDisabled();
    fireEvent.click(within(drawer).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Editar tags" })).not.toBeInTheDocument();
    });

    // Reopen, make dirty -> shows "Alterações não salvas", Esc triggers discard confirmation
    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    const drawer2 = await screen.findByRole("dialog", { name: "Editar tags" });
    const titleInput = within(drawer2).getByLabelText("Título");
    fireEvent.change(titleInput, { target: { value: "Light (Edited)" } });
    expect(within(drawer2).getByText("Alterações não salvas")).toBeInTheDocument();
    expect(within(drawer2).getByRole("button", { name: "Salvar" })).not.toBeDisabled();

    // Clicking "x" while dirty shows confirmation instead of closing
    fireEvent.click(within(drawer2).getByRole("button", { name: "Fechar editor" }));
    expect(within(drawer2).getByText("Descartar alterações não salvas?")).toBeInTheDocument();
    expect(within(drawer2).getByRole("button", { name: "Continuar editando" })).toHaveClass("min-h-[44px]");
    expect(within(drawer2).getByRole("button", { name: "Descartar" })).toHaveClass("min-h-[44px]");
    fireEvent.click(within(drawer2).getByRole("button", { name: "Continuar editando" }));
    expect(within(drawer2).queryByText("Descartar alterações não salvas?")).not.toBeInTheDocument();

    // Add label with comma
    const labelInput = within(drawer2).getByLabelText("Nova etiqueta");
    expect(within(drawer2).getByRole("button", { name: "Adicionar etiqueta" })).toHaveClass("min-h-[44px]");
    fireEvent.change(labelInput, { target: { value: "Instrumental," } });
    expect(within(drawer2).getByRole("button", { name: "Remover etiqueta Instrumental" })).toBeInTheDocument();

    // Ctrl+Enter saves
    fireEvent.keyDown(drawer2, { key: "Enter", ctrlKey: true });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Editar tags" })).not.toBeInTheDocument();
    });
    expect(getTracks()[0].title).toBe("Light (Edited)");
    expect(getTracks()[0].labels).toEqual(["Instrumental"]);

    unmount();

    // 2. Narrow < 768px -> direction="bottom" via mobile row action sheet
    Object.defineProperty(window, "innerWidth", { value: 500, configurable: true });
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Light (Edited)");
    fireEvent.click(screen.getByRole("button", { name: "Ações para Light (Edited)" }));
    fireEvent.click(await screen.findByRole("button", { name: "Editar tags" }));
    const mobileDrawer = await screen.findByRole("dialog", { name: "Editar tags" });
    expect(mobileDrawer).toHaveAttribute("data-vaul-drawer-direction", "bottom");
  });

  it("supports keyboard Enter/Space on dense rows and shows format chip only on minority formats", async () => {
    const { engine } = makeMetadataTestEngine([
      {
        id: "f1",
        path: "Music/A.m4a",
        title: "Track A",
        artist: "Artist A",
        album: "Album A",
        year: 2022,
        genre: "Rock",
        labels: [],
        duration_sec: 180,
        bitrate_kbps: 256,
        codec: "m4a",
        file_size_bytes: 5_000_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1760000002,
      },
      {
        id: "f2",
        path: "Music/B.m4a",
        title: "Track B",
        artist: "Artist B",
        album: "",
        year: 2022,
        genre: "Rock",
        labels: [],
        duration_sec: 200,
        bitrate_kbps: 256,
        codec: "m4a",
        file_size_bytes: 5_200_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1760000001,
      },
      {
        id: "f3",
        path: "Music/C.opus",
        title: "Track C",
        artist: "Artist C",
        album: "Album C",
        year: 2023,
        genre: "Rock",
        labels: [],
        duration_sec: 210,
        bitrate_kbps: 160,
        codec: "opus",
        file_size_bytes: 4_100_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1760000000,
      },
    ]);

    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Track A");

    // Majority is m4a (2/3) -> m4a chips hidden, opus chip shown on Track C
    expect(screen.queryByText("m4a")).not.toBeInTheDocument();
    expect(screen.getByText("opus")).toBeInTheDocument();

    // Space toggles selection on focused row
    const rows = Array.from(document.querySelectorAll(".library-dense-row"));
    expect(rows).toHaveLength(3);
    fireEvent.keyDown(rows[0], { key: " " });
    expect(rows[0]).toHaveClass("selected");
    expect(screen.getByText("1 selecionadas")).toBeInTheDocument();

    // Enter opens edit drawer on focused row
    fireEvent.keyDown(rows[0], { key: "Enter" });
    expect(await screen.findByRole("dialog", { name: "Editar tags" })).toBeInTheDocument();
  });

  it("opens custom tag suggestion listbox on focus for Artista, Álbum, Artista do álbum, and Gênero, filters accent-insensitively, and marks dirty on click", async () => {
    const { engine } = makeMetadataTestEngine([
      {
        id: "s1",
        path: "Music/TrackOne.m4a",
        title: "Track One",
        artist: "Polyphia",
        album: "",
        year: 2022,
        genre: "Rock",
        labels: [],
        duration_sec: 190,
        bitrate_kbps: 256,
        codec: "m4a",
        file_size_bytes: 4_500_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1760000002,
      },
      {
        id: "s2",
        path: "Music/TrackTwo.m4a",
        title: "Track Two",
        artist: "Daft Punk",
        album: "Discovery",
        year: 2001,
        genre: "Eletrônica",
        labels: ["Estudo"],
        duration_sec: 210,
        bitrate_kbps: 256,
        codec: "m4a",
        file_size_bytes: 5_100_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1760000001,
      },
    ]);

    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Track One");

    fireEvent.click(screen.getAllByRole("button", { name: "Editar" })[0]);
    const drawer = await screen.findByRole("dialog", { name: "Editar tags" });
    expect(drawer.querySelector("datalist")).toBeNull();

    // 1. Artista already has "Polyphia" -> focusing still shows all suggestions ("Polyphia" and "Daft Punk")
    const artistInput = within(drawer).getByLabelText("Artista");
    fireEvent.focus(artistInput);
    const artistList = await within(drawer).findByRole("listbox");
    expect(within(artistList).getByRole("option", { name: "Polyphia" })).toBeInTheDocument();
    const daftOption = within(artistList).getByRole("option", { name: "Daft Punk" });
    expect(daftOption).toHaveClass("min-h-[44px]");

    // Clicking via mouseDown populates field and marks drawer dirty
    fireEvent.mouseDown(daftOption);
    expect(artistInput).toHaveValue("Daft Punk");
    expect(within(drawer).queryByRole("listbox")).not.toBeInTheDocument();
    expect(within(drawer).getByText("Alterações não salvas")).toBeInTheDocument();
    expect(within(drawer).getByRole("button", { name: "Salvar" })).not.toBeDisabled();

    // 2. Artista do álbum has its own live artist suggestions
    const albumArtistInput = within(drawer).getByLabelText("Artista do álbum");
    fireEvent.focus(albumArtistInput);
    const albumArtistList = await within(drawer).findByRole("listbox");
    expect(within(albumArtistList).getByRole("option", { name: "Polyphia" })).toBeInTheDocument();
    fireEvent.blur(albumArtistInput);
    expect(within(drawer).queryByRole("listbox")).not.toBeInTheDocument();

    // 3. Álbum is empty -> focusing shows suggestions immediately; clicking populates field
    const albumInput = within(drawer).getByLabelText("Álbum");
    fireEvent.focus(albumInput);
    const albumList = await within(drawer).findByRole("listbox");
    const discoveryOption = within(albumList).getByRole("option", { name: "Discovery" });
    fireEvent.click(discoveryOption);
    expect(albumInput).toHaveValue("Discovery");
    expect(within(drawer).queryByRole("listbox")).not.toBeInTheDocument();

    // 4. Gênero already has "Rock" -> focusing shows all genres; typing accent-insensitively matches "Eletrônica"
    const genreInput = within(drawer).getByLabelText("Gênero");
    fireEvent.focus(genreInput);
    const genreList = await within(drawer).findByRole("listbox");
    expect(within(genreList).getByRole("option", { name: "Rock" })).toBeInTheDocument();
    expect(within(genreList).getByRole("option", { name: "Jazz" })).toBeInTheDocument();
    expect(within(genreList).getByRole("option", { name: "Eletrônica" })).toBeInTheDocument();

    fireEvent.change(genreInput, { target: { value: "eletronica" } });
    const filteredGenreList = await within(drawer).findByRole("listbox");
    expect(within(filteredGenreList).getByRole("option", { name: "Eletrônica" })).toBeInTheDocument();
    expect(within(filteredGenreList).queryByRole("option", { name: "Jazz" })).not.toBeInTheDocument();
  });

  it("navigates suggestions with ArrowDown + Enter, closes dropdown on Escape without discarding drawer, and adds label chip immediately on select", async () => {
    const { engine } = makeMetadataTestEngine([
      {
        id: "k1",
        path: "Music/K1.m4a",
        title: "Faixa Um",
        artist: "Polyphia",
        album: "NLND",
        year: 2018,
        genre: "Rock",
        labels: [],
        duration_sec: 180,
        bitrate_kbps: 256,
        codec: "m4a",
        file_size_bytes: 4_000_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1760000002,
      },
      {
        id: "k2",
        path: "Music/K2.m4a",
        title: "Faixa Dois",
        artist: "Chico Buarque",
        album: "Construção",
        year: 1971,
        genre: "MPB",
        labels: ["Estudo", "Ao vivo"],
        duration_sec: 240,
        bitrate_kbps: 256,
        codec: "m4a",
        file_size_bytes: 5_000_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1760000001,
      },
    ]);

    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Faixa Um");

    fireEvent.click(screen.getAllByRole("button", { name: "Editar" })[0]);
    const drawer = await screen.findByRole("dialog", { name: "Editar tags" });

    // ArrowDown + Enter selects second artist ("Chico Buarque")
    const artistInput = within(drawer).getByLabelText("Artista");
    fireEvent.focus(artistInput);
    await within(drawer).findByRole("listbox");
    fireEvent.keyDown(artistInput, { key: "ArrowDown" });
    fireEvent.keyDown(artistInput, { key: "ArrowDown" });
    fireEvent.keyDown(artistInput, { key: "Enter" });
    expect(artistInput).toHaveValue("Chico Buarque");
    expect(within(drawer).queryByRole("listbox")).not.toBeInTheDocument();
    expect(within(drawer).getByText("Alterações não salvas")).toBeInTheDocument();

    // Escape closes open suggestion listbox without triggering discard prompt or closing drawer
    const genreInput = within(drawer).getByLabelText("Gênero");
    fireEvent.focus(genreInput);
    expect(await within(drawer).findByRole("listbox")).toBeInTheDocument();
    fireEvent.keyDown(genreInput, { key: "Escape" });
    expect(within(drawer).queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Editar tags" })).toBeInTheDocument();
    expect(within(drawer).queryByRole("alert")).not.toBeInTheDocument();

    // Selecting a label suggestion adds chip immediately and clears input
    const labelInput = within(drawer).getByLabelText("Nova etiqueta");
    fireEvent.focus(labelInput);
    const labelList = await within(drawer).findByRole("listbox");
    fireEvent.mouseDown(within(labelList).getByRole("option", { name: "Estudo" }));
    expect(within(drawer).getByRole("button", { name: "Remover etiqueta Estudo" })).toBeInTheDocument();
    expect(labelInput).toHaveValue("");

    // ArrowDown + Enter on label suggestion also adds chip immediately
    fireEvent.focus(labelInput);
    await within(drawer).findByRole("listbox");
    fireEvent.keyDown(labelInput, { key: "ArrowDown" });
    fireEvent.keyDown(labelInput, { key: "ArrowDown" });
    fireEvent.keyDown(labelInput, { key: "Enter" });
    expect(within(drawer).getByRole("button", { name: "Remover etiqueta Ao vivo" })).toBeInTheDocument();
    expect(labelInput).toHaveValue("");
  });

  it("SUB-02: starts track substitution from Library row, shows Chat banner, opens Plan Card, and calls startDownload with replaceTrackId", async () => {
    const { engine } = makeMetadataTestEngine([
      {
        id: "k1",
        path: "Music/K1.m4a",
        title: "Faixa Um",
        artist: "Polyphia",
        album: "NLND",
        year: 2018,
        genre: "Rock",
        labels: [],
        duration_sec: 180,
        bitrate_kbps: 256,
        codec: "m4a",
        file_size_bytes: 4_000_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1760000002,
      },
    ]);

    const searchSpy = vi.fn(async (query: string) => [
      {
        id: "cand-sub-1",
        title: `${query} (Studio Master)`,
        channel: "Polyphia - Topic",
        duration_sec: 181,
        url: "https://www.youtube.com/watch?v=candSub1",
        thumbnail_url: null,
        similar_in_library: true,
        similar_track_title: "Faixa Um — Polyphia",
      },
    ]);
    const startDownloadSpy = vi.fn(mockEngine.startDownload.bind(mockEngine));
    engine.search = searchSpy;
    engine.startDownload = startDownloadSpy;

    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Faixa Um");

    const replaceBtn = screen.getByRole("button", { name: "Substituir" });
    expect(replaceBtn.className).toContain("min-h-[44px]");
    fireEvent.click(replaceBtn);

    const banner = await screen.findByTestId("replace-target-banner");
    expect(banner).toHaveTextContent("Substituindo: Polyphia — Faixa Um");
    const cancelBannerBtn = within(banner).getByRole("button", { name: "Cancelar" });
    expect(cancelBannerBtn.className).toContain("min-h-[44px]");

    await waitFor(() =>
      expect(searchSpy).toHaveBeenCalledWith("Polyphia - Faixa Um", 3, expect.anything(), true, expect.anything()),
    );

    const chatLog = await screen.findByTestId("chat-message-list");
    const candidateReplaceBtn = await within(chatLog).findByRole("button", { name: "Substituir" });
    fireEvent.click(candidateReplaceBtn);

    const planDialog = await screen.findByRole("dialog", { name: "Confirmar substituição" });
    expect(planDialog).toHaveClass("plan-card");
    expect(planDialog).toHaveTextContent(".trash");
    expect(planDialog).toHaveTextContent("30 dias");
    expect(planDialog).toHaveTextContent("Desfazer");
    expect(within(planDialog).getByTestId("replace-plan-diff")).toHaveTextContent("Polyphia — Faixa Um");
    expect(within(planDialog).getByTestId("replace-plan-diff")).toHaveTextContent("NLND");
    expect(within(planDialog).getByTestId("replace-plan-diff")).toHaveTextContent("Polyphia - Faixa Um (Studio Master)");

    fireEvent.click(within(planDialog).getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(startDownloadSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          source_url: "https://www.youtube.com/watch?v=candSub1",
          replaceTrackId: "k1",
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId("replace-target-banner")).not.toBeInTheDocument());
  });

  it("SUB-02: clears substitution banner when clicking Cancelar", async () => {
    const { engine } = makeMetadataTestEngine([
      {
        id: "k2",
        path: "Music/K2.m4a",
        title: "Faixa Dois",
        artist: "Polyphia",
        album: "NLND",
        year: 2018,
        genre: "Rock",
        labels: [],
        duration_sec: 190,
        bitrate_kbps: 256,
        codec: "m4a",
        file_size_bytes: 4_100_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1760000003,
      },
    ]);
    engine.search = vi.fn(async () => []);

    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Faixa Dois");

    fireEvent.click(screen.getByRole("button", { name: "Substituir" }));
    const banner = await screen.findByTestId("replace-target-banner");
    expect(banner).toHaveTextContent("Substituindo: Polyphia — Faixa Dois");

    fireEvent.click(within(banner).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByTestId("replace-target-banner")).not.toBeInTheDocument());
  });

  it("bug-4: commits pending labelDraft when clicking Salvar without pressing Enter or +", async () => {
    const { engine } = makeMetadataTestEngine([
      {
        id: "tag-1",
        path: "Music/Tag1.m4a",
        title: "Tag One",
        artist: "Polyphia",
        album: "NLND",
        year: 2018,
        genre: "Rock",
        labels: [],
        duration_sec: 180,
        bitrate_kbps: 256,
        codec: "m4a",
        file_size_bytes: 4_000_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1760000004,
      },
    ]);
    const updateSpy = vi.spyOn(engine, "updateTrackTags");

    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Tag One");

    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    const drawer = await screen.findByRole("dialog", { name: "Editar tags" });
    const labelInput = within(drawer).getByLabelText("Nova etiqueta");
    fireEvent.change(labelInput, { target: { value: "Favorita" } });

    const saveBtn = within(drawer).getByRole("button", { name: "Salvar" });
    expect(saveBtn).not.toBeDisabled();
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(
        "tag-1",
        expect.objectContaining({
          labels: ["Favorita"],
        }),
      );
    });
  });
});
