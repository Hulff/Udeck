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
import { TrackTagEditorDrawer } from "../src/components/TrackTagEditorDrawer";
import { mockEngine, type PrototypeEngine } from "../src/mockEngine";

function makeSixTracks(overrides: Partial<Track>[] = []): Track[] {
  return Array.from({ length: 6 }, (_, idx) => ({
    id: `batch-${idx + 1}`,
    path: `Music/Track-${idx + 1}.m4a`,
    title: `Faixa ${idx + 1}`,
    artist: idx % 2 === 0 ? "Artista A" : "Artista B",
    albumArtist: "Artista Principal",
    album_artist: "Artista Principal",
    album: "Álbum Compartilhado",
    year: 2021,
    genre: "",
    labels: ["Favorita"],
    duration_sec: 180,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 5_000_000,
    has_cover: true,
    fingerprint: null,
    is_live: false,
    status: "present",
    created_at: 1760000000 + idx,
    ...(overrides[idx] ?? {}),
  }));
}

function makeBatchTestEngine(initialTracks: Track[]) {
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
    suggestMetadata: async (_field: MetadataSuggestField, _query: string) => [],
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
  };

  return { engine, getTracks: () => tracks };
}

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, "", "/chat");
  Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
});

describe("Mobile Bug #17: 3-state batch tag editing (keep / change / clear)", () => {
  it("shows keep state with common value or 'Vários valores', and shows × ONLY when value(s) exist", () => {
    const tracks = makeSixTracks();
    // Artista: mixed ("Artista A" / "Artista B") -> Vários valores, × visible
    // Artista do álbum: common ("Artista Principal") -> normal text, × visible
    // Álbum: common ("Álbum Compartilhado") -> normal text, × visible
    // Ano: common (2021) -> normal text, × visible
    // Gênero: empty on all 6 -> × HIDDEN
    // Somente biblioteca (Etiquetas): common ("Favorita") -> × visible
    render(
      <TrackTagEditorDrawer
        tracks={tracks}
        suggestMetadata={async () => []}
        onClose={vi.fn()}
        onSaveSingle={vi.fn()}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    const drawer = screen.getByRole("dialog", { name: "Editar tags" });

    // Mixed artist: "Vários valores" placeholder in muted style + × button
    const artistInput = within(drawer).getByLabelText("Artista");
    expect(artistInput).toHaveAttribute("placeholder", "Vários valores");
    expect(artistInput.className).toMatch(/placeholder:text-text-muted/);
    expect(within(drawer).getByRole("button", { name: "Limpar Artista" })).toBeInTheDocument();

    // Common albumArtist, album, year: normal text + × button
    expect(within(drawer).getByLabelText("Artista do álbum")).toHaveValue("Artista Principal");
    expect(within(drawer).getByRole("button", { name: "Limpar Artista do álbum" })).toBeInTheDocument();

    expect(within(drawer).getByLabelText("Álbum")).toHaveValue("Álbum Compartilhado");
    expect(within(drawer).getByRole("button", { name: "Limpar Álbum" })).toBeInTheDocument();

    expect(within(drawer).getByLabelText("Ano")).toHaveValue("2021");
    expect(within(drawer).getByRole("button", { name: "Limpar Ano" })).toBeInTheDocument();

    // Empty genre on all 6: × button MUST be hidden
    expect(within(drawer).getByLabelText("Gênero")).toHaveValue("");
    expect(within(drawer).queryByRole("button", { name: "Limpar Gênero" })).not.toBeInTheDocument();

    // Somente biblioteca (Etiquetas): has value -> × button visible
    expect(within(drawer).getByRole("button", { name: "Limpar Etiquetas" })).toBeInTheDocument();

    // Primary save button shows scope
    expect(within(drawer).getByRole("button", { name: "Salvar em 6 faixas" })).toBeDisabled();
  });

  it("hides × on Somente biblioteca when all tracks lack labels, and shows 'Vários valores' when mixed", () => {
    const noLabels = makeSixTracks(Array.from({ length: 6 }, () => ({ labels: [] })));
    const { rerender } = render(
      <TrackTagEditorDrawer
        tracks={noLabels}
        suggestMetadata={async () => []}
        onClose={vi.fn()}
        onSaveSingle={vi.fn()}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Limpar Etiquetas" })).not.toBeInTheDocument();

    const mixedLabels = makeSixTracks([{ labels: ["A"] }, { labels: ["B"] }]);
    rerender(
      <TrackTagEditorDrawer
        tracks={mixedLabels}
        suggestMetadata={async () => []}
        onClose={vi.fn()}
        onSaveSingle={vi.fn()}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    expect(screen.getByText("Vários valores")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Limpar Etiquetas" })).toBeInTheDocument();
  });

  it("handles change and clear transitions, warning/change highlights, ↩ reset, typing in cleared field, and keyboard clear", () => {
    const tracks = makeSixTracks();
    render(
      <TrackTagEditorDrawer
        tracks={tracks}
        suggestMetadata={async () => []}
        onClose={vi.fn()}
        onSaveSingle={vi.fn()}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    const drawer = screen.getByRole("dialog", { name: "Editar tags" });

    // 1. Typing in Artista -> change state (highlighted) + ↩ resets back to keep
    const artistInput = within(drawer).getByLabelText("Artista");
    fireEvent.change(artistInput, { target: { value: "Novo Artista" } });
    expect(artistInput).toHaveAttribute("data-batch-state", "change");
    expect(artistInput.className).toMatch(/border-accent/);
    const restoreArtistBtn = within(drawer).getByRole("button", { name: "Restaurar Artista" });
    fireEvent.click(restoreArtistBtn);
    expect(artistInput).toHaveAttribute("data-batch-state", "keep");
    expect(artistInput).toHaveValue("");
    expect(artistInput).toHaveAttribute("placeholder", "Vários valores");

    // 2. Clicking × on Álbum -> clear state ("Será removido" with warning highlight) + ↩ resets back to keep
    fireEvent.click(within(drawer).getByRole("button", { name: "Limpar Álbum" }));
    const albumInput = within(drawer).getByLabelText("Álbum");
    expect(albumInput).toHaveAttribute("data-batch-state", "clear");
    expect(albumInput).toHaveAttribute("placeholder", "Será removido");
    expect(albumInput.className).toMatch(/border-warning/);
    expect(within(drawer).getByText("Será removido")).toBeInTheDocument();

    // Typing in a "Será removido" field transitions to change
    fireEvent.change(albumInput, { target: { value: "Álbum Novo" } });
    expect(albumInput).toHaveAttribute("data-batch-state", "change");
    expect(albumInput).toHaveValue("Álbum Novo");
    expect(within(drawer).queryByText("Será removido")).not.toBeInTheDocument();

    // Clicking ↩ resets back to keep ("Álbum Compartilhado")
    fireEvent.click(within(drawer).getByRole("button", { name: "Restaurar Álbum" }));
    expect(albumInput).toHaveAttribute("data-batch-state", "keep");
    expect(albumInput).toHaveValue("Álbum Compartilhado");

    // 3. Clearing a common value via keyboard transitions to clear
    fireEvent.change(albumInput, { target: { value: "" } });
    expect(albumInput).toHaveAttribute("data-batch-state", "clear");
    expect(within(drawer).getByText("Será removido")).toBeInTheDocument();

    // 4. Clearing Somente biblioteca (Etiquetas) shows "Será removido" and ↩ resets back to keep
    fireEvent.click(within(drawer).getByRole("button", { name: "Limpar Etiquetas" }));
    expect(within(drawer).getAllByText("Será removido").length).toBeGreaterThanOrEqual(2);
    fireEvent.click(within(drawer).getByRole("button", { name: "Restaurar Etiquetas" }));
    expect(within(drawer).getByRole("button", { name: "Limpar Etiquetas" })).toBeInTheDocument();

    // Save button is enabled with scope text
    const saveBtn = within(drawer).getByRole("button", { name: "Salvar em 6 faixas" });
    expect(saveBtn).not.toBeDisabled();
  });

  it("saves with Álbum in clear state and removes Álbum from all 6 tracks without altering keep fields", async () => {
    const tracks = makeSixTracks();
    const { engine, getTracks } = makeBatchTestEngine(tracks);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Faixa 1");

    fireEvent.click(screen.getByRole("button", { name: "Selecionar" }));
    fireEvent.click(await screen.findByText("Faixa 1"));
    fireEvent.click(await screen.findByRole("button", { name: "Selecionar tudo" }));
    expect(await screen.findByText("6 de 6 selecionadas")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Editar tags das selecionadas" }));
    const drawer = await screen.findByRole("dialog", { name: "Editar tags" });

    // Clear Álbum via × button
    fireEvent.click(within(drawer).getByRole("button", { name: "Limpar Álbum" }));
    expect(within(drawer).getByText("Será removido")).toBeInTheDocument();

    // Click primary save button with scope
    fireEvent.click(within(drawer).getByRole("button", { name: "Salvar em 6 faixas" }));

    const planDialog = await screen.findByRole("dialog", { name: "Editar 6 faixas" });
    fireEvent.click(within(planDialog).getByRole("button", { name: "Aplicar alterações" }));

    await waitFor(() => {
      expect(getTracks().every((t) => t.album === "")).toBe(true);
    });

    // Fields in keep state are completely untouched
    expect(getTracks()[0].artist).toBe("Artista A");
    expect(getTracks()[1].artist).toBe("Artista B");
    expect(getTracks().every((t) => t.albumArtist === "Artista Principal")).toBe(true);
    expect(getTracks().every((t) => t.year === 2021)).toBe(true);
    expect(getTracks().every((t) => (t.labels ?? []).includes("Favorita"))).toBe(true);
  });
});
