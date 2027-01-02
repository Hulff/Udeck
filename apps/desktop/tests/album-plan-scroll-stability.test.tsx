import fs from "node:fs";
import path from "node:path";
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AlbumPlanResponse } from "@udeck/contracts";
import { AlbumPlanCard, type AlbumPlanState } from "../src/components/AlbumPlanCard";

afterEach(() => {
  cleanup();
});

function make19Tracks() {
  return Array.from({ length: 19 }, (_, idx) => {
    const position = idx + 1;
    return {
      position,
      track_number: position,
      disc: 1,
      title: `Faixa ${position}`,
      artist: "Banda Teste",
      duration_ms: 210_000,
      is_bonus: false,
      is_extra: false,
      in_library: false,
      selected: position <= 18,
      found: true,
      selected_source: {
        candidate_id: `vid_${position}`,
        title: `Faixa ${position}`,
        artist: "Banda Teste",
        duration_sec: 210,
      },
      alternatives: [],
      match_status: "found",
    };
  });
}

function Stateful19TrackAlbumPlan() {
  const tracks = make19Tracks();
  const [selectedPositions, setSelectedPositions] = useState<number[]>(
    Array.from({ length: 18 }, (_, i) => i + 1),
  );
  const state: AlbumPlanState = {
    mode: "album",
    plan: {
      plan_id: "plan-19",
      expires_at: 9_999_999_999,
      release_group_id: "rg-19",
      release_id: "rel-19",
      title: "Disco 19 Faixas",
      artist: "Banda Teste",
      year: 2024,
      allow_live: false,
      audio_format: "m4a",
      tracks,
      selected_count: selectedPositions.length,
      total_count: tracks.length,
      selected_duration_ms: selectedPositions.length * 210_000,
    } as unknown as AlbumPlanResponse,
    editions: [],
    inferredSlots: [],
    selectedPositions,
    manualPositions: {},
  };

  return (
    <AlbumPlanCard
      state={state}
      busy={false}
      embedCover
      onChangeEdition={vi.fn()}
      onUpdateSlots={vi.fn()}
      onToggleTrack={(pos) =>
        setSelectedPositions((prev) =>
          prev.includes(pos) ? prev.filter((p) => p !== pos) : [...prev, pos],
        )
      }
      onSelectMissing={vi.fn()}
      onSelectAll={vi.fn()}
      onClearAll={vi.fn()}
      onApplyTextEdit={vi.fn().mockResolvedValue(undefined)}
      onPickSource={vi.fn()}
      onConfirm={vi.fn()}
      onClose={vi.fn()}
    />
  );
}

describe("Item 2.3: Baixar álbum scroll stability on 19 tracks", () => {
  it("contains tracks-scroll overflow and positions sr-only checkbox containers relative", () => {
    const cssPath = path.resolve(import.meta.dirname, "../src/udeck-theme.css");
    const css = fs.readFileSync(cssPath, "utf-8");

    const tracksScrollBlock = css.match(/\.tracks-scroll\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(tracksScrollBlock).toMatch(/overflow-y:\s*auto/);
    expect(tracksScrollBlock).toMatch(/overscroll-behavior:\s*contain/);

    const planTrackBlock = css.match(/\.plan-track\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(planTrackBlock).toMatch(/position:\s*relative/);
  });

  it("keeps header, footer, and relative embed-cover label intact when toggling the 19th track", () => {
    render(<Stateful19TrackAlbumPlan />);

    const embedLabel = screen
      .getByText(/Embutir capa nos arquivos baixados/i)
      .closest("label");
    expect(embedLabel).not.toBeNull();
    expect(embedLabel!.className.split(/\s+/)).toContain("relative");

    const track19Checkbox = screen.getByRole("checkbox", { name: /Faixa 19/i });
    expect(track19Checkbox).not.toBeChecked();
    fireEvent.click(track19Checkbox);
    expect(track19Checkbox).toBeChecked();

    expect(screen.getByText("Disco 19 Faixas")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Confirmar|Baixar/i }),
    ).toBeInTheDocument();
  });
});
