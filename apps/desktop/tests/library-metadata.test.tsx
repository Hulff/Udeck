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

    // Open "Sem tags completas" filter -> shows missing chips
    fireEvent.click(screen.getByRole("button", { name: /Filtros/i }));
    const pop = screen.getByRole("dialog", { name: "Filtros da biblioteca" });
    fireEvent.click(within(pop).getByRole("button", { name: /Sem tags completas \(1\)/i }));
    fireEvent.click(within(pop).getByRole("button", { name: "Aplicar" }));

    await screen.findByText("Falta: Álbum");
    expect(screen.getByText("Falta: Ano")).toBeInTheDocument();
    expect(screen.getByText("Falta: Capa")).toBeInTheDocument();

    // Open single-track editor
    fireEvent.click(screen.getByRole("button", { name: "Editar Faixa Incompleta" }));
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

    // Clear filters -> track appears with Jazz genre and Estudo label, filterable in popover
    fireEvent.click(screen.getAllByRole("button", { name: "Limpar filtros" })[0]);
    await screen.findByText("Faixa Completa");
    expect(screen.getByText("Estudo")).toBeInTheDocument();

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

    fireEvent.click(screen.getByRole("button", { name: "Editar selecionadas" }));
    const drawer = await screen.findByRole("dialog", { name: "Editar 6 faixas" });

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
});
