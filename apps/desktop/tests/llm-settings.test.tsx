import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ModelStatus } from "@udeck/contracts";
import { LlmSettingsSection } from "../src/components/LlmSettingsSection";

function makeStatus(overrides: Partial<ModelStatus> = {}): ModelStatus {
  return {
    installed: false,
    loaded: false,
    model_name: "Qwen3 0.6B",
    gguf_size_mb: 378.3,
    ram_guard_multiplier: 2.0,
    required_free_ram_mb: 757,
    free_ram_mb: 4096,
    can_load: true,
    target_ctx: 1024,
    download_progress_pct: null,
    intent_llm_enabled: false,
    llama_server_available: true,
    server_running: false,
    download_state: "idle",
    download_error: null,
    ...overrides,
  };
}

function makeHandlers() {
  return {
    onRefresh: vi.fn(async () => {}),
    onStartDownload: vi.fn(async () => {}),
    onCancelDownload: vi.fn(async () => {}),
    onUnload: vi.fn(async () => {}),
    onDeleteModel: vi.fn(async () => {}),
    onToggleEnabled: vi.fn(async () => {}),
  };
}

describe("LlmSettingsSection", () => {
  it("renders uninstalled state and triggers download on Baixar modelo", () => {
    const handlers = makeHandlers();
    render(<LlmSettingsSection status={makeStatus()} {...handlers} />);

    expect(screen.getByText("Modelo local (opcional)")).toBeInTheDocument();
    expect(screen.getByText("Não instalado")).toBeInTheDocument();
    expect(screen.getByText(/RAM livre: 4096 MB · Necessária: 757 MB/)).toBeInTheDocument();

    const downloadBtn = screen.getByRole("button", { name: "Baixar modelo" });
    expect(downloadBtn.className).toContain("min-h-[44px]");
    fireEvent.click(downloadBtn);
    expect(handlers.onStartDownload).toHaveBeenCalledTimes(1);
  });

  it("renders progressbar and cancel button while downloading or verifying", () => {
    const handlers = makeHandlers();
    const { rerender } = render(
      <LlmSettingsSection
        status={makeStatus({ download_state: "downloading", download_progress_pct: 42 })}
        {...handlers}
      />,
    );

    expect(screen.getByText("Baixando (42%)")).toBeInTheDocument();
    const bar = screen.getByRole("progressbar");
    expect(bar).toHaveAttribute("aria-valuenow", "42");
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "100");

    const cancelBtn = screen.getByRole("button", { name: "Cancelar" });
    expect(cancelBtn.className).toContain("min-h-[44px]");
    fireEvent.click(cancelBtn);
    expect(handlers.onCancelDownload).toHaveBeenCalledTimes(1);

    rerender(
      <LlmSettingsSection
        status={makeStatus({ download_state: "verifying", download_progress_pct: 100 })}
        {...handlers}
      />,
    );
    expect(screen.getByText("Verificando integridade...")).toBeInTheDocument();
  });

  it("renders installed controls, unload action when running, and inline delete confirmation", () => {
    const handlers = makeHandlers();
    render(
      <LlmSettingsSection
        status={makeStatus({
          installed: true,
          loaded: true,
          server_running: true,
          intent_llm_enabled: false,
        })}
        {...handlers}
      />,
    );

    expect(screen.getByText("Carregado na RAM")).toBeInTheDocument();

    const toggle = screen.getByRole("checkbox", { name: "Usar modelo local" });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(handlers.onToggleEnabled).toHaveBeenCalledWith(true);

    const unloadBtn = screen.getByRole("button", { name: "Descarregar da RAM" });
    expect(unloadBtn.className).toContain("min-h-[44px]");
    fireEvent.click(unloadBtn);
    expect(handlers.onUnload).toHaveBeenCalledTimes(1);

    const removeBtn = screen.getByRole("button", { name: "Remover modelo" });
    fireEvent.click(removeBtn);
    expect(handlers.onDeleteModel).not.toHaveBeenCalled();

    const confirmBtn = screen.getByRole("button", { name: "Confirmar remoção" });
    expect(confirmBtn.className).toContain("min-h-[44px]");
    fireEvent.click(confirmBtn);
    expect(handlers.onDeleteModel).toHaveBeenCalledTimes(1);
  });

  it("renders clear notice when llama-server binary is unavailable without blocking controls", () => {
    const handlers = makeHandlers();
    render(
      <LlmSettingsSection
        status={makeStatus({
          installed: true,
          llama_server_available: false,
        })}
        {...handlers}
      />,
    );

    expect(screen.getByText("Binário llama-server não encontrado")).toBeInTheDocument();
    expect(screen.getByText(/não foi encontrado no PATH/)).toBeInTheDocument();
    expect(screen.getByText(/O Udeck continua funcionando normalmente sem ele/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Usar modelo local" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Remover modelo" })).toBeEnabled();

    const installBtn = screen.getByRole("button", { name: "Instalar llama-server" });
    expect(installBtn.className).toContain("min-h-[44px]");
    fireEvent.click(installBtn);
    expect(handlers.onStartDownload).toHaveBeenCalledTimes(1);
  });

  it("hides Instalar llama-server when model is not installed or already downloading", () => {
    const handlers = makeHandlers();
    const { rerender } = render(
      <LlmSettingsSection
        status={makeStatus({
          installed: false,
          llama_server_available: false,
        })}
        {...handlers}
      />,
    );

    expect(screen.queryByRole("button", { name: "Instalar llama-server" })).not.toBeInTheDocument();

    rerender(
      <LlmSettingsSection
        status={makeStatus({
          installed: true,
          llama_server_available: false,
          download_state: "downloading",
          download_progress_pct: 55,
        })}
        {...handlers}
      />,
    );

    expect(screen.queryByRole("button", { name: "Instalar llama-server" })).not.toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
  });
});
