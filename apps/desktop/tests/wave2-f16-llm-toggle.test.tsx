import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { mockEngine } from "../src/mockEngine";

describe("F-16: hide Quick/Hybrid intent toggle when capabilities.llm is false", () => {
  it("hides composer, mobile header, and settings intent mode toggles when llm capability is disabled", async () => {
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

    await waitFor(() => {
      expect(screen.queryByTestId("intent-mode-toggle")).not.toBeInTheDocument();
      expect(screen.queryByTestId("mobile-engine-toggle")).not.toBeInTheDocument();
    });

    const settingsBtn = screen.getByRole("button", { name: /Configurações/i });
    settingsBtn.click();

    await waitFor(() => {
      expect(screen.queryByTestId("settings-intent-mode-toggle")).not.toBeInTheDocument();
    });
  });
});
