import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTauriEngine } from "../src/engine/tauriEngine";
import { App } from "../src/App";
import { mockEngine } from "../src/mockEngine";

describe("F-18: album search refresh forwarding and timeout/partial notice", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("forwards refresh parameter to albums_search_detailed in tauriEngine", async () => {
    const invokeMock = vi.fn(async (cmd: string) => {
      if (cmd === "albums_search_detailed") {
        return {
          candidates: [
            {
              release_group_id: "rg-am",
              title: "AM",
              artist: "Arctic Monkeys",
              primary_type: "Album",
              secondary_types: [],
              first_release_date: "2013-09-09",
              score: 100,
            },
          ],
          suggested_query: null,
          partial: false,
          timed_out: false,
        };
      }
      return null;
    });
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const engine = createTauriEngine();
    await engine.searchAlbums("AM", "Arctic Monkeys", true, false, 8);

    expect(invokeMock).toHaveBeenCalledWith("albums_search_detailed", {
      album: "AM",
      artist: "Arctic Monkeys",
      limit: 8,
      refresh: true,
    });
  });

  it("shows a visible warning when searchAlbums returns timed_out or partial", async () => {
    const engine = {
      ...mockEngine,
      parseIntent: vi.fn(async () => ({
        intent: "download_album" as const,
        slots: {
          track: null,
          album: "AM",
          artist: "Arctic Monkeys",
          count: null,
          kind: null,
          include: null,
          exclude: null,
          range: null,
          tracks: null,
        },
        needs_choice: [],
        inferred_slots: [],
        source: "rules" as const,
        clarification: null,
        clarification_type: null,
        clarification_options: [],
      })),
      searchAlbums: vi.fn(async () => ({
        query: { album: "AM", artist: "Arctic Monkeys" },
        candidates: [
          {
            id: "rg-am",
            title: "AM",
            artist: "Arctic Monkeys",
            year: 2013,
            primary_type: "Album",
            secondary_types: [],
            score: 95,
          },
          {
            id: "rg-am-2",
            title: "AM (Live)",
            artist: "Arctic Monkeys",
            year: 2014,
            primary_type: "Album",
            secondary_types: ["Live"],
            score: 80,
          },
        ],
        other_candidates: [],
        artists: ["Arctic Monkeys"],
        can_auto_pick: false,
        cached: false,
        timed_out: true,
        partial: true,
      })),
    };

    render(<App engineOverride={engine} initialIntentMode="hybrid" />);

    const { fireEvent } = await import("@testing-library/react");
    const albumChip = await screen.findByRole("button", { name: "Álbum" });
    fireEvent.click(albumChip);
    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "AM Arctic Monkeys" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => {
      expect(engine.searchAlbums).toHaveBeenCalled();
    });

    await waitFor(() => {
      expect(screen.getAllByText(/expirou|parciais/i).length).toBeGreaterThan(0);
    });
  });
});
