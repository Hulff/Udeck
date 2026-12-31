import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { TrackTagEditorDrawer } from "../src/components/TrackTagEditorDrawer";
import { TrackClassificationSheet } from "../src/components/mobile/TrackClassificationSheet";
import { TrackCoverSheet } from "../src/features/covers/TrackCoverSheet";
import * as tauriBridge from "../src/lib/tauriBridge";

function makeTrack(): Track {
  return {
    id: "t-1",
    path: "/music/diwk.m4a",
    title: "Do I Wanna Know?",
    artist: "Arctic Monkeys",
    album: "AM",
    album_artist: "Arctic Monkeys",
    track_number: 1,
    disc_number: 1,
    year: 2013,
    genre: "Indie Rock",
    labels: ["favorita"],
    duration_sec: 272,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 5000000,
    has_cover: false,
    is_live: false,
    status: "present",
    created_at: 0,
  };
}

describe("Phase 5: 3 isolated track edit screens", () => {
  it("Editar informações saves only info fields and never genre or labels", async () => {
    const onSaveSingle = vi.fn().mockResolvedValue(undefined);
    render(
      <TrackTagEditorDrawer
        tracks={[makeTrack()]}
        section="info"
        suggestMetadata={vi.fn().mockResolvedValue([])}
        onClose={vi.fn()}
        onSaveSingle={onSaveSingle}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    expect(screen.queryByText("Classificação")).toBeNull();
    expect(screen.queryByText("Somente biblioteca")).toBeNull();

    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Do I Wanna Know? (Edit)" } });
    fireEvent.click(screen.getByRole("button", { name: /Salvar/i }));

    await waitFor(() => expect(onSaveSingle).toHaveBeenCalledTimes(1));
    const [, patch] = onSaveSingle.mock.calls[0];
    expect(patch.title).toBe("Do I Wanna Know? (Edit)");
    expect(patch.genre).toBeUndefined();
    expect(patch.labels).toBeUndefined();
    expect(patch.coverRef).toBeUndefined();
  });

  it("Classificação e etiquetas saves only genre and labels", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <TrackClassificationSheet
        track={makeTrack()}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    fireEvent.change(screen.getByLabelText("Gênero"), { target: { value: "Alternative" } });
    fireEvent.change(screen.getByLabelText("Nova etiqueta"), { target: { value: "noite" } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar etiqueta" }));
    fireEvent.click(screen.getByRole("button", { name: /Salvar classificação/i }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith("t-1", {
      genre: "Alternative",
      labels: ["favorita", "noite"],
    });
  });

  it("Alterar capa opens preview when suggestedCoverUrl is provided and calls apply_album_cover", async () => {
    const invokeSpy = vi.spyOn(tauriBridge, "tauriInvoke").mockResolvedValue({} as never);
    render(
      <TrackCoverSheet
        track={makeTrack()}
        suggestedCoverUrl="https://coverartarchive.org/release-group/rg-am/front-250"
        suggestedCoverLabel="AM"
        onClose={vi.fn()}
      />,
    );

    const applyBtn = await screen.findByRole("button", { name: /Salvar capa/i });
    expect(applyBtn).toBeDisabled();
    fireEvent.load(screen.getByTestId("cover-sheet-preview-img"));
    expect(applyBtn).toBeEnabled();
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith(
        "apply_album_cover",
        expect.objectContaining({
          trackIds: ["t-1"],
          sourceUrl: "https://coverartarchive.org/release-group/rg-am/front-250",
        }),
      );
    });
  });

  it("TrackTagEditorDrawer includes 'Gravar no arquivo' checked by default and passes writeToFile: false when unchecked", async () => {
    const onSaveSingle = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <TrackTagEditorDrawer
        tracks={[makeTrack()]}
        suggestMetadata={vi.fn().mockResolvedValue([])}
        onClose={vi.fn()}
        onSaveSingle={onSaveSingle}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    const toggle = screen.getByTestId("tag-editor-write-to-file") as HTMLInputElement;
    expect(toggle.checked).toBe(true);

    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Do I Wanna Know? (Edit)" } });
    fireEvent.click(screen.getByRole("button", { name: /^Salvar$/i }));

    await waitFor(() => expect(onSaveSingle).toHaveBeenCalledTimes(1));
    expect(onSaveSingle.mock.calls[0][1].writeToFile).toBeUndefined();

    const onRequestBulkConfirm = vi.fn();
    rerender(
      <TrackTagEditorDrawer
        tracks={[makeTrack(), { ...makeTrack(), id: "t-2", title: "R U Mine?" }]}
        suggestMetadata={vi.fn().mockResolvedValue([])}
        onClose={vi.fn()}
        onSaveSingle={onSaveSingle}
        onRequestBulkConfirm={onRequestBulkConfirm}
      />,
    );

    const bulkToggle = screen.getByTestId("tag-editor-write-to-file") as HTMLInputElement;
    expect(bulkToggle.checked).toBe(true);
    fireEvent.click(bulkToggle);
    expect(bulkToggle.checked).toBe(false);

    fireEvent.change(screen.getByLabelText("Álbum"), { target: { value: "AM Deluxe" } });
    fireEvent.click(screen.getByRole("button", { name: /Salvar em 2 faixas/i }));

    expect(onRequestBulkConfirm).toHaveBeenCalledTimes(1);
    expect(onRequestBulkConfirm.mock.calls[0][0].patch.writeToFile).toBe(false);
  });
});
