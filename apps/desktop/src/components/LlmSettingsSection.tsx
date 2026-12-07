import { useEffect, useState } from "react";
import type { ModelStatus } from "@udeck/contracts";

export interface LlmSettingsSectionProps {
  status: ModelStatus | null;
  busy?: boolean;
  onRefresh?: () => Promise<void>;
  onStartDownload: () => Promise<void>;
  onCancelDownload: () => Promise<void>;
  onUnload: () => Promise<void>;
  onDeleteModel: () => Promise<void>;
  onToggleEnabled: (enabled: boolean) => Promise<void>;
}

interface StatusBadge {
  label: string;
  tone: "accent" | "warning" | "muted";
}

function getStatusBadge(status: ModelStatus | null, progressPct: number): StatusBadge {
  if (!status) {
    return { label: "Status indisponível", tone: "muted" };
  }
  const downloadState = status.download_state ?? "idle";
  if (downloadState === "downloading") {
    return { label: `Baixando (${progressPct}%)`, tone: "accent" };
  }
  if (downloadState === "verifying") {
    return { label: "Verificando integridade...", tone: "accent" };
  }
  if (status.loaded || status.server_running) {
    return { label: "Carregado na RAM", tone: "accent" };
  }
  if (status.installed && status.llama_server_available === false) {
    return { label: "Binário llama-server não encontrado", tone: "warning" };
  }
  if (status.installed && !status.can_load) {
    return { label: "Sem RAM suficiente", tone: "warning" };
  }
  if (status.installed) {
    return { label: "Pronto", tone: "accent" };
  }
  return { label: "Não instalado", tone: "muted" };
}

/** Optional local LLM lifecycle controls in Desktop Settings. */
export function LlmSettingsSection({
  status,
  busy = false,
  onRefresh,
  onStartDownload,
  onCancelDownload,
  onUnload,
  onDeleteModel,
  onToggleEnabled,
}: LlmSettingsSectionProps) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    if (!status?.installed) {
      setConfirmingDelete(false);
    }
  }, [status?.installed]);

  const downloadState = status?.download_state ?? "idle";
  const isDownloading = downloadState === "downloading" || downloadState === "verifying";
  const isRunning = Boolean(status?.loaded || status?.server_running);
  const progressPct = Math.max(0, Math.min(100, Math.round(status?.download_progress_pct ?? 0)));
  const badge = getStatusBadge(status, progressPct);

  const badgeToneClass =
    badge.tone === "accent"
      ? "border-accent text-accent"
      : badge.tone === "warning"
        ? "border-warning text-warning"
        : "border-border-strong text-text-muted";

  return (
    <section
      data-testid="settings-llm-section"
      aria-labelledby="settings-llm-heading"
      className="rounded-[10px] border border-border bg-surface p-4 mb-2.5 grid gap-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="grid gap-1 max-w-[560px]">
          <strong id="settings-llm-heading" className="text-[13px] text-text">
            Modelo local (opcional)
          </strong>
          <span className="text-[12px] text-text-muted leading-relaxed">
            O Udeck funciona 100% sem o modelo. Ative apenas se quiser interpretação extra de pedidos complexos.
          </span>
        </div>
        <span className={`rounded-full border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${badgeToneClass}`}>
          {badge.label}
        </span>
      </div>

      {status ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-text-muted">
          <span>
            {status.model_name} · {status.gguf_size_mb} MB
          </span>
          <span className="tabular-nums">
            RAM livre: {Math.round(status.free_ram_mb)} MB · Necessária: {Math.round(status.required_free_ram_mb)} MB
          </span>
        </div>
      ) : (
        <p className="m-0 text-[12px] text-text-muted">
          Não foi possível consultar o status do modelo local.
        </p>
      )}

      {downloadState === "error" && status?.download_error && (
        <p role="alert" className="m-0 rounded-[8px] border border-warning bg-bg px-3 py-2 text-[12px] text-warning">
          {status.download_error}
        </p>
      )}

      {status?.llama_server_available === false && (
        <div className="rounded-[8px] border border-border-strong bg-bg px-3 py-2.5 grid gap-2.5">
          <p className="m-0 text-[12px] text-text-muted leading-relaxed">
            O binário <code className="font-mono text-text">llama-server</code> não foi encontrado no PATH.{" "}
            {status.installed
              ? 'Clique em "Instalar llama-server" para instalar o runtime local automaticamente. O Udeck continua funcionando normalmente sem ele, usando regras determinísticas e MusicBrainz.'
              : "O Udeck continua funcionando normalmente com regras determinísticas e MusicBrainz."}
          </p>
          {status.installed && !isDownloading && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="primary-button min-h-[44px]"
                disabled={busy}
                onClick={() => void onStartDownload()}
              >
                Instalar llama-server
              </button>
            </div>
          )}
        </div>
      )}

      {isDownloading && (
        <div className="grid gap-2.5">
          <div
            role="progressbar"
            aria-label="Progresso do download do modelo local"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPct}
            className="h-2 w-full overflow-hidden rounded-full bg-surface-raised"
          >
            <div
              className="h-full bg-accent transition-[width] duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] text-text-muted">
              {downloadState === "verifying" ? "Verificando integridade SHA-256..." : `${progressPct}% concluído`}
            </span>
            <button
              type="button"
              className="secondary-button min-h-[44px]"
              disabled={busy}
              onClick={() => void onCancelDownload()}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {status && !status.installed && !isDownloading && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="primary-button min-h-[44px]"
            disabled={busy}
            onClick={() => void onStartDownload()}
          >
            Baixar modelo
          </button>
          {onRefresh && (
            <button
              type="button"
              className="secondary-button min-h-[44px]"
              disabled={busy}
              onClick={() => void onRefresh()}
            >
              Atualizar status
            </button>
          )}
        </div>
      )}

      {status?.installed && !isDownloading && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-border">
          <label className="inline-flex items-center gap-2.5 min-h-[44px] px-1 cursor-pointer text-[13px] font-medium text-text">
            <input
              type="checkbox"
              aria-label="Usar modelo local"
              className="h-4 w-4 accent-[var(--color-accent)] cursor-pointer"
              checked={Boolean(status.intent_llm_enabled)}
              disabled={busy}
              onChange={(event) => void onToggleEnabled(event.target.checked)}
            />
            <span>Usar modelo local</span>
          </label>

          <div className="flex flex-wrap items-center gap-2">
            {isRunning && (
              <button
                type="button"
                className="secondary-button min-h-[44px]"
                disabled={busy}
                onClick={() => void onUnload()}
              >
                Descarregar da RAM
              </button>
            )}

            {!confirmingDelete ? (
              <button
                type="button"
                className="secondary-button min-h-[44px]"
                disabled={busy}
                onClick={() => setConfirmingDelete(true)}
              >
                Remover modelo
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="secondary-button min-h-[44px] border-warning text-warning"
                  disabled={busy}
                  onClick={() => {
                    setConfirmingDelete(false);
                    void onDeleteModel();
                  }}
                >
                  Confirmar remoção
                </button>
                <button
                  type="button"
                  className="secondary-button min-h-[44px]"
                  disabled={busy}
                  onClick={() => setConfirmingDelete(false)}
                >
                  Cancelar
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {!status && onRefresh && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="secondary-button min-h-[44px]"
            disabled={busy}
            onClick={() => void onRefresh()}
          >
            Atualizar status
          </button>
        </div>
      )}
    </section>
  );
}
