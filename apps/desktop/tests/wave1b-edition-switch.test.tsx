import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { AlbumEdition, AlbumPlanResponse } from "@udeck/contracts";
import { AlbumPlanCard, type AlbumPlanState } from "../src/components/AlbumPlanCard";

const mockEditions: Array<AlbumEdition & { is_standard?: boolean; track_count?: number }> = [
  {
    release_id: "rel-std",
    title: "Discovery",
    edition_label: "Discovery",
    date: "2001-03-12",
    year: 2001,
    country: "FR",
    is_standard: true,
    track_count: 14,
  } as AlbumEdition & { is_standard?: boolean; track_count?: number },
  {
    release_id: "rel-deluxe",
    title: "Discovery (Deluxe Edition)",
    edition_label: "Deluxe Edition",
    date: "2001-05-01",
    year: 2001,
    country: "JP",
    disambiguation: "Japan bonus track",
    is_standard: false,
    track_count: 16,
  } as AlbumEdition & { is_standard?: boolean; track_count?: number },
];

const mockPlan: AlbumPlanResponse = {
  plan_id: "plan-1",
  release_group_id: "rg-1",
  release_id: "rel-std",
  title: "Discovery",
  artist: "Daft Punk",
  year: 2001,
  total_count: 14,
  selected_count: 14,
  already_in_library_count: 0,
  tracks: [
    {
      disc: 1,
      position: 1,
      title: "One More Time",
      artist: "Daft Punk",
      duration_ms: 320000,
      in_library: false,
      selected: true,
      match_status: "matched",
      selected_source: {
        source_id: "yt-1",
        title: "One More Time",
        artist: "Daft Punk",
        score: 98,
        duration_ms: 320000,
      },
      alternatives: [],
    },
  ],
};

function makeState(): AlbumPlanState {
  return {
    mode: "album",
    plan: mockPlan,
    editions: mockEditions,
    inferredSlots: [],
    selectedPositions: [1],
    manualPositions: {},
  };
}

describe("wave1b: switch album edition before download in AlbumPlanCard", () => {
  it("shows edition selector immediately even on mobile with Padrão badge and track counts", () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("max-width"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const onChangeEdition = vi.fn();
    try {
      render(
        <AlbumPlanCard
          state={makeState()}
          busy={false}
          onChangeEdition={onChangeEdition}
          onUpdateSlots={vi.fn()}
          onToggleTrack={vi.fn()}
          onSelectAll={vi.fn()}
          onClearAll={vi.fn()}
          onApplyTextEdit={async () => {}}
          onConfirm={vi.fn()}
          onClose={vi.fn()}
        />,
      );

      const select = screen.getByLabelText("Edição do álbum") as HTMLSelectElement;
      expect(select).toBeInTheDocument();
      const options = Array.from(select.options).map((o) => o.textContent ?? "");
      expect(options[0]).toMatch(/Padrão/i);
      expect(options[0]).toMatch(/14 faixas/i);
      expect(options[1]).toMatch(/Deluxe/i);
      expect(options[1]).toMatch(/16 faixas/i);

      fireEvent.change(select, { target: { value: "rel-deluxe" } });
      expect(onChangeEdition).toHaveBeenCalledWith("rel-deluxe");
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
