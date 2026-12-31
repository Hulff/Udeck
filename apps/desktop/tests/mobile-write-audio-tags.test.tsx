import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  applyTrackTagsPatch,
  deriveTrackTagsComplete,
  filterAndSortLibraryTrackIds,
  filterAndSortLibraryTracks,
  trackHasCompleteTags,
  type BulkEditPlan,
  type LibraryFilters,
  type Track,
} from "@udeck/contracts";
import { App } from "../src/App";
import { mockEngine, type PrototypeEngine } from "../src/mockEngine";

function makePartialFailureBulkEngine(initialTracks: Track[], failTrackId: string, failReason: string) {
  let tracks = initialTracks.map((t) => ({ ...t, tagsComplete: deriveTrackTagsComplete(t) }));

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
    listActivity: async () => [],
    bulkUpdateTags: vi.fn(async (plan: BulkEditPlan) => {
      const updatedList: Track[] = [];
      const failedFiles: Array<{ trackId: string; title?: string; path?: string; error: string }> = [];

      tracks = tracks.map((t) => {
        if (!plan.trackIds.includes(t.id)) return t;
        if (t.id === failTrackId) {
          failedFiles.push({
            trackId: t.id,
            title: t.title,
            path: t.path,
            error: failReason,
          });
          return t;
        }
        const next = applyTrackTagsPatch(t, plan.patch, {
          addLabels: plan.addLabels,
          removeLabels: plan.removeLabels,
        });
        updatedList.push(next);
        return next;
      });

      return {
        updated: updatedList,
        activityId: "act-bulk-partial-1",
        failed_files: failedFiles,
      };
    }),
  };

  return { engine, getTracks: () => tracks };
}

describe("Mobile-11: batch audio tag write failure reporting", () => {
  it("continues updating succeeding files and surfaces failed files with title and reason", async () => {
    const seededTracks: Track[] = [
      {
        id: "t-1",
        path: "Music/Track-A.m4a",
        title: "Faixa A",
        artist: "Artista 1",
        album: "Album Antigo",
        year: 2021,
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
        created_at: 1760000001,
      },
      {
        id: "t-2",
        path: "Music/Track-B.m4a",
        title: "Faixa B",
        artist: "Artista 1",
        album: "Album Antigo",
        year: 2021,
        genre: "Pop",
        labels: [],
        duration_sec: 190,
        bitrate_kbps: 256,
        codec: "m4a",
        file_size_bytes: 5_100_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1760000002,
      },
      {
        id: "t-3",
        path: "Music/Track-C.m4a",
        title: "Faixa C",
        artist: "Artista 1",
        album: "Album Antigo",
        year: 2021,
        genre: "Pop",
        labels: [],
        duration_sec: 200,
        bitrate_kbps: 256,
        codec: "m4a",
        file_size_bytes: 5_200_000,
        has_cover: true,
        fingerprint: null,
        is_live: false,
        status: "present",
        created_at: 1760000003,
      },
    ];

    const { engine, getTracks } = makePartialFailureBulkEngine(
      seededTracks,
      "t-2",
      "Arquivo somente leitura",
    );
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Biblioteca" }));
    await screen.findByText("Faixa A");

    fireEvent.click(screen.getByLabelText("Selecionar todas as filtradas"));
    expect(await screen.findByText("3 de 3 selecionadas")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Editar tags" }));
    const drawer = await screen.findByRole("dialog", { name: "Editar tags" });

    fireEvent.change(within(drawer).getByLabelText("Álbum"), { target: { value: "Novo Álbum" } });
    fireEvent.click(within(drawer).getByRole("button", { name: "Salvar em 3 faixas" }));

    const planDialog = await screen.findByRole("dialog", { name: "Editar 3 faixas" });
    fireEvent.click(within(planDialog).getByRole("button", { name: "Aplicar alterações" }));

    await waitFor(() => {
      const current = getTracks();
      expect(current.find((t) => t.id === "t-1")?.album).toBe("Novo Álbum");
      expect(current.find((t) => t.id === "t-2")?.album).toBe("Album Antigo");
      expect(current.find((t) => t.id === "t-3")?.album).toBe("Novo Álbum");
    });

    // Warning toast must list failed track title and reason
    expect(await screen.findByText(/1 arquivo\(s\) falharam ao gravar tags/)).toBeInTheDocument();
    expect(screen.getByText(/Faixa B: Arquivo somente leitura/)).toBeInTheDocument();
  });
});
