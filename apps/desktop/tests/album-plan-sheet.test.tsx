import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AlbumPlanResponse } from "@udeck/contracts";
import { AlbumPlanCard, type AlbumPlanState } from "../src/components/AlbumPlanCard";

function track(position: number, over: Record<string, unknown> = {}) {
  return {
    position, track_number: position, disc: 1, title: `Faixa ${position}`, artist: "Artista",
    duration_ms: 200000, is_bonus: false, is_extra: false, in_library: false, selected: false,
    found: false, selected_source: null, alternatives: [], match_status: "not_found",
    ...over,
  };
}

function makeState(tracks: ReturnType<typeof track>[], selected: number[]): AlbumPlanState {
  return {
    mode: "album",
    plan: {
      plan_id: "p1", expires_at: 1, release_group_id: "rg", release_id: "rel", title: "AM", artist: "Arctic Monkeys",
      year: 2013, allow_live: false, audio_format: "mp3", tracks, selected_count: selected.length,
      total_count: tracks.length, selected_duration_ms: 0,
    } as unknown as AlbumPlanResponse,
    editions: [],
    inferredSlots: [],
    selectedPositions: selected,
    manualPositions: {},
  };
}

function renderCard(state: AlbumPlanState, extra: Partial<React.ComponentProps<typeof AlbumPlanCard>> = {}) {
  const props = {
    state, busy: false,
    onChangeEdition: vi.fn(), onUpdateSlots: vi.fn(), onToggleTrack: vi.fn(), onSelectMissing: vi.fn(),
    onSelectAll: vi.fn(), onClearAll: vi.fn(), onApplyTextEdit: vi.fn().mockResolvedValue(undefined),
    onPickSource: vi.fn(), onConfirm: vi.fn(), onClose: vi.fn(),
    ...extra,
  };
  render(<AlbumPlanCard {...props} />);
  return props;
}

describe("AlbumPlanCard review sheet", () => {
  it("complete album: nothing checked, banner shown, confirm disabled", () => {
    const tracks = [1, 2].map((n) => track(n, { in_library: true }));
    renderCard(makeState(tracks, []));
    expect(screen.getByTestId("album-complete-banner")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirmar" })).toBeDisabled();
    expect(screen.getByText(/Selecione ao menos 1 faixa/)).toBeTruthy();
  });

  it("groups Para baixar / Já na biblioteca and shows count in footer", () => {
    const tracks = [track(1, { in_library: true }), track(2, { selected_source: { source_id: "y", title: "T", artist: "C", score: 90, duration_ms: 200000 }, match_status: "found", found: true })];
    renderCard(makeState(tracks, [2]));
    expect(screen.getByText("Para baixar (1)")).toBeTruthy();
    expect(screen.getByText(/Já na biblioteca \(1\)/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirmar" }).textContent).toBe("Baixar 1 faixa");
  });

  it("source status pill opens alternatives without toggling; row tap toggles", () => {
    const tracks = [track(1, {
      match_status: "low_confidence",
      alternatives: [{ source_id: "alt1", title: "Faixa 1 (Audio)", artist: "Canal X", score: 40, duration_ms: 201000 }],
    })];
    const props = renderCard(makeState(tracks, []));
    expect(screen.getByTestId("source-status-1").textContent).toContain("Pendente");
    fireEvent.click(screen.getByTestId("source-status-1"));
    expect(props.onToggleTrack).not.toHaveBeenCalled();
    const picker = screen.getByTestId("source-picker-1");
    expect(within(picker).getByText("Faixa 1 (Audio)")).toBeTruthy();
    expect(within(picker).getByText("Canal X")).toBeTruthy();
    expect(within(picker).getByText("3:21")).toBeTruthy();
    fireEvent.click(within(picker).getByText("Faixa 1 (Audio)"));
    expect(props.onPickSource).toHaveBeenCalledWith(1, "alt1");
    fireEvent.click(screen.getByText("Faixa 1"));
    expect(props.onToggleTrack).toHaveBeenCalledWith(1, true);
  });

  it("Filtro toggles the command input and Só faltantes appears with library tracks", () => {
    const tracks = [track(1, { in_library: true }), track(2)];
    renderCard(makeState(tracks, []));
    expect(screen.queryByLabelText("Ajustar seleção por texto")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Filtro/ }));
    expect(screen.getByLabelText("Ajustar seleção por texto")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Só faltantes \(1\)/ })).toBeTruthy();
  });
});
