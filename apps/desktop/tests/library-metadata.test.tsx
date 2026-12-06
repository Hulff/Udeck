import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyTrackTagsPatch,
  deriveTrackTagsComplete,
  filterAndSortLibraryTracks,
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
    fireEvent.click(within(drawer).getByRole("button", { name: "Substituir capa" }));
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
    expect(screen.getByText("6 selecionadas")).toBeInTheDocument();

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
    fireEvent.click(within(drawer2).getByRole("button", { name: "Continuar editando" }));
    expect(within(drawer2).queryByText("Descartar alterações não salvas?")).not.toBeInTheDocument();

    // Add label with comma
    const labelInput = within(drawer2).getByLabelText("Nova etiqueta");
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

    // 2. Narrow < 768px -> direction="bottom"
    Object.defineProperty(window, "innerWidth", { value: 500, configurable: true });
    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Light (Edited)");
    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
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
});
