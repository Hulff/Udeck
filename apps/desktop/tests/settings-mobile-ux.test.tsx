import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { mockEngine } from "../src/mockEngine";
import { formatMusicFolderDisplay } from "../src/lib/formatMusicFolder";

afterEach(() => {
  cleanup();
});

describe("Settings mobile UX improvements", () => {
  it("formats SAF content:// URIs into human-readable folder names", () => {
    expect(
      formatMusicFolderDisplay(
        "content://com.android.externalstorage.documents/tree/primary%3AMusic",
        true,
      ),
    ).toBe("Music");
    expect(
      formatMusicFolderDisplay(
        "content://com.android.externalstorage.documents/tree/primary%3AMusic%2FUdeck",
        true,
      ),
    ).toBe("Music/Udeck");
    expect(
      formatMusicFolderDisplay(
        "content://com.android.externalstorage.documents/tree/primary%3A",
        true,
      ),
    ).toBe("Armazenamento interno");
    expect(
      formatMusicFolderDisplay(
        "content://com.android.externalstorage.documents/tree/9C33-6BBD%3AMusic",
        true,
      ),
    ).toBe("Music (Cartão SD)");
    expect(formatMusicFolderDisplay("/home/hulff/Music", false)).toBe("/home/hulff/Music");
    expect(formatMusicFolderDisplay(null, true)).toBe("Nenhuma pasta selecionada");
    expect(formatMusicFolderDisplay("", false)).toBe("Pasta padrão do sistema");
  });

  it("renders Music folder label cleanly and enlarges MusicBrainz debug checkbox touch area", async () => {
    const saveMbDebug = vi.fn().mockResolvedValue({ enabled: true });
    const engine = {
      ...mockEngine,
      getMusicFolder: vi
        .fn()
        .mockResolvedValue(
          "content://com.android.externalstorage.documents/tree/primary%3AMusic",
        ),
      saveMusicBrainzDebugSettings: saveMbDebug,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Configurações" }));

    const folderValue = await screen.findByTestId("settings-music-folder-value");
    await waitFor(() => {
      expect(folderValue).toHaveTextContent("Music");
    });
    expect(folderValue.textContent).not.toContain("content://");

    const debugLabel = screen.getByTestId("settings-mb-debug-label");
    expect(debugLabel.className).toContain("min-h-[44px]");
    const checkbox = screen.getByLabelText("Ativar logs de busca MusicBrainz");
    expect(checkbox.className).toContain("h-5");
    expect(checkbox.className).toContain("w-5");

    fireEvent.click(screen.getByText("Ativar logs"));
    await waitFor(() => {
      expect(saveMbDebug).toHaveBeenCalledWith(true);
    });
  });
});
