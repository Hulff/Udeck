import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/tauriBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/tauriBridge")>();
  return {
    ...actual,
    isTauriRuntime: vi.fn(() => true),
    tauriInvoke: vi.fn(),
  };
});

import { tauriInvoke } from "../src/lib/tauriBridge";
import { CoverSearchPanel } from "../src/components/mobile/CoverSearchPanel";

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.mocked(tauriInvoke).mockReset();
});

describe("CoverSearchPanel UX improvements", () => {
  it("collapses search form after search completes, groups duplicate covers with sources, highlights selection, and disables Usar capa when empty", async () => {
    vi.mocked(tauriInvoke).mockImplementation(async (_cmd: string, args?: Record<string, unknown>) => {
      const sources = (args?.sources as string[] | undefined) ?? [];
      if (sources.includes("coverartarchive")) {
        return [
          {
            id: "caa-1",
            source: "coverartarchive",
            preview_url: "https://example.com/same-cover.jpg",
            full_url: "https://example.com/same-cover.jpg?size=1000",
            width: 1000,
            height: 1000,
            album_title: "Rumours",
            artist_name: "Fleetwood Mac",
            score: 90,
          },
        ];
      }
      return [
        {
          id: "itunes-1",
          source: "itunes",
          preview_url: "https://example.com/same-cover.jpg",
          full_url: "https://example.com/same-cover.jpg",
          width: 1000,
          height: 1000,
          album_title: "Rumours",
          artist_name: "Fleetwood Mac",
          score: 95,
        },
        {
          id: "deezer-1",
          source: "deezer",
          preview_url: "https://example.com/other-cover.jpg",
          full_url: "https://example.com/other-cover.jpg",
          width: 500,
          height: 500,
          album_title: "Rumours (Deluxe)",
          artist_name: "Fleetwood Mac",
          score: 80,
        },
      ];
    });

    const onSelectCover = vi.fn();
    render(
      <CoverSearchPanel
        album="Rumours"
        artist="Fleetwood Mac"
        trackIds={["tr-1"]}
        onBack={vi.fn()}
        onSelectCover={onSelectCover}
      />,
    );

    // Wait for search to complete and candidates to render
    await waitFor(() => {
      expect(screen.getAllByTestId("cover-candidate-card").length).toBeGreaterThan(0);
    });

    // Form should collapse after search finishes with results
    expect(screen.queryByLabelText("Álbum")).not.toBeInTheDocument();
    const toggleBtn = screen.getByTestId("cover-search-toggle-form");
    expect(toggleBtn).toBeInTheDocument();

    // Duplicate covers (same normalized URL / title / resolution) should be grouped into one card
    const cards = screen.getAllByTestId("cover-candidate-card");
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent("iTunes");
    expect(cards[0]).toHaveTextContent("CAA");
    expect(cards[0]).toHaveTextContent("1000×1000");

    // "Usar capa" must be disabled when nothing is selected
    const useBtn = screen.getByRole("button", { name: "Usar capa" });
    expect(useBtn).toBeDisabled();

    // Selecting a card highlights it clearly and enables "Usar capa"
    fireEvent.click(cards[0]);
    expect(cards[0]).toHaveAttribute("aria-pressed", "true");
    expect(cards[0]).toHaveTextContent("Selecionada");
    expect(useBtn).toBeEnabled();

    // Expanding search form restores the inputs
    fireEvent.click(toggleBtn);
    expect(screen.getByLabelText("Álbum")).toBeInTheDocument();

    fireEvent.click(useBtn);
    expect(onSelectCover).toHaveBeenCalledTimes(1);
  });
});
