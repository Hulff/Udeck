import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { mockEngine } from "../src/mockEngine";

describe("Android RuntimeCapabilities integration", () => {
  it("hides desktop-only LLM and external MPD settings when Android capabilities are returned", async () => {
    const engine = {
      ...mockEngine,
      getCapabilities: vi.fn(async () => ({
        llm: false,
        externalMpd: false,
        mprisOverride: false,
        ytdlpUpdate: true,
        folderPicker: "saf" as const,
      })),
    };

    render(<App engineOverride={engine} />);

    await waitFor(() => {
      expect(engine.getCapabilities).toHaveBeenCalledTimes(1);
    });

    // Open Settings view
    const settingsBtn = screen.getByRole("button", { name: /Configurações/i });
    settingsBtn.click();

    await waitFor(() => {
      expect(screen.queryByText("Modelo local (opcional)")).not.toBeInTheDocument();
      expect(screen.queryByText(/MPD externo/i)).not.toBeInTheDocument();
    });
  });
});
