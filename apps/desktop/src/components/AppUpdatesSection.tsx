import { useEffect, useMemo, useState } from "react";
import { Check, Download, ExternalLink, RefreshCw, Sparkles, X } from "lucide-react";
import type { PrototypePlaybackEngine } from "../mockEngine";
import {
  formatUpdateDate,
  mergeOfflineReleaseNotes,
  parseSafeReleaseNotes,
  type AppUpdateProgress,
  type AppUpdateSettings,
  type AvailableAppUpdate,
} from "../lib/updaterNotes";

export interface AppUpdatesSectionProps {
  engine: Pick<
    PrototypePlaybackEngine,
    | "getAppUpdateSettings"
    | "setAppUpdateIncludePrereleases"
    | "checkAppUpdates"
    | "installAppUpdate"
    | "cancelAppUpdate"
    | "subscribeAppUpdateProgress"
  >;
  settings: AppUpdateSettings | null;
  availableUpdate: AvailableAppUpdate | null;
  onSettingsChange: (next: AppUpdateSettings) => void;
  onAvailableUpdateChange: (next: AvailableAppUpdate | null) => void;
}

function SafeNotesBlock({ notes }: { notes: string }) {
  const blocks = useMemo(() => parseSafeReleaseNotes(notes), [notes]);
  if (blocks.length === 0) {
    return (
      <p className="text-[12px] text-text-muted">
        Nenhuma nota detalhada informada para esta versão.
      </p>
    );
  }
  return (
    <div className="grid gap-1.5 text-[12px] leading-relaxed text-text">
      {blocks.map((block, idx) => {
        if (block.kind === "heading") {
          return (
            <p key={idx} className="pt-1 text-[11px] font-semibold uppercase tracking-wide text-text-muted">
              {block.text}
            </p>
          );
        }
        if (block.kind === "bullet") {
          return (
            <p key={idx} className="flex items-start gap-2 text-text">
              <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
              <span className="min-w-0 break-words">{block.text}</span>
            </p>
          );
        }
        return (
          <p key={idx} className="break-words text-text-muted">
            {block.text}
          </p>
        );
      })}
    </div>
  );
}

export function AppUpdatesSection({
  engine,
  settings,
  availableUpdate,
  onSettingsChange,
  onAvailableUpdateChange,
}: AppUpdatesSectionProps) {
  const [checking, setChecking] = useState(false);
  const [togglingChannel, setTogglingChannel] = useState(false);
  const [confirmingInstall, setConfirmingInstall] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<AppUpdateProgress | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [checkedOnce, setCheckedOnce] = useState(false);

  const installedVersion =
    settings?.currentVersion ??
    (typeof __UDECK_APP_VERSION__ === "string" ? __UDECK_APP_VERSION__ : "4.7.0");
  const includePrereleases = Boolean(settings?.includePrereleases);

  const releaseHistory = useMemo(
    () => mergeOfflineReleaseNotes(settings?.cachedReleases ?? []),
    [settings?.cachedReleases],
  );

  useEffect(() => {
    if (typeof engine.subscribeAppUpdateProgress !== "function") return;
    return engine.subscribeAppUpdateProgress((nextProgress) => {
      setProgress(nextProgress);
    });
  }, [engine]);

  async function handleCheckUpdates() {
    if (typeof engine.checkAppUpdates !== "function") return;
    setChecking(true);
    setCheckError(null);
    setStatusMessage(null);
    setInstallError(null);
    setConfirmingInstall(false);
    try {
      const result = await engine.checkAppUpdates({
        includePrereleases,
        autoCheck: false,
      });
      setCheckedOnce(true);
      onAvailableUpdateChange(result.update ?? null);
      if (settings) {
        onSettingsChange({
          ...settings,
          lastCheckedAt: result.checkedAt,
          shouldAutoCheck: false,
          cachedReleases: result.cachedReleases ?? settings.cachedReleases,
        });
      }
      if (result.error) {
        setCheckError(result.error);
      } else if (!result.update) {
        setStatusMessage("Você já está usando a versão mais recente.");
      }
    } catch (error) {
      setCheckError(error instanceof Error ? error.message : String(error));
    } finally {
      setChecking(false);
    }
  }

  async function handleToggleChannel() {
    if (typeof engine.setAppUpdateIncludePrereleases !== "function") return;
    setTogglingChannel(true);
    setCheckError(null);
    try {
      const updated = await engine.setAppUpdateIncludePrereleases(!includePrereleases);
      onSettingsChange(updated);
    } catch (error) {
      setCheckError(error instanceof Error ? error.message : String(error));
    } finally {
      setTogglingChannel(false);
    }
  }

  async function handleConfirmInstall() {
    if (!availableUpdate || typeof engine.installAppUpdate !== "function") return;
    setConfirmingInstall(false);
    setInstalling(true);
    setInstallError(null);
    setStatusMessage(null);
    setProgress({ stage: "downloading", downloaded: 0, total: null, percent: 0 });
    try {
      const res = await engine.installAppUpdate(availableUpdate);
      if (res.status === "cancelled") {
        setStatusMessage("Atualização cancelada.");
      } else if (res.message) {
        setStatusMessage(res.message);
      }
    } catch (error) {
      setInstallError(error instanceof Error ? error.message : String(error));
    } finally {
      setInstalling(false);
    }
  }

  async function handleCancelInstall() {
    if (typeof engine.cancelAppUpdate !== "function") return;
    try {
      await engine.cancelAppUpdate();
      setStatusMessage("Cancelando atualização...");
    } catch {
      // Ignore cancellation invocation errors; install promise reports state.
    }
  }

  return (
    <section aria-label="Atualizações" className="grid gap-2.5" data-testid="app-updates-section">
      <div className="settings-card">
        <div className="min-w-0">
          <strong>Atualizações</strong>
          <span data-testid="updater-installed-version">
            Versão instalada: {installedVersion} · Canal:{" "}
            {includePrereleases ? "Versões de teste e estáveis" : "Estável"}
          </span>
        </div>
        <button
          type="button"
          className="secondary-button inline-flex min-h-[44px] items-center gap-2 px-3"
          disabled={checking || installing}
          onClick={() => void handleCheckUpdates()}
        >
          <RefreshCw size={16} className={checking ? "animate-spin" : undefined} aria-hidden="true" />
          <span>{checking ? "Verificando..." : "Verificar atualização"}</span>
        </button>
      </div>

      <div className="settings-card">
        <div className="min-w-0">
          <strong>Receber versões de teste</strong>
          <span>
            Quando ativado, inclui versões preliminares (prereleases) publicadas antes do canal estável.
          </span>
        </div>
        <button
          type="button"
          role="switch"
          aria-label="Receber versões de teste"
          aria-checked={includePrereleases}
          disabled={togglingChannel || checking || installing}
          className="secondary-button inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center gap-2 px-3"
          onClick={() => void handleToggleChannel()}
        >
          <span
            aria-hidden="true"
            className={`inline-block h-2.5 w-2.5 rounded-full ${
              includePrereleases ? "bg-accent" : "bg-text-muted opacity-50"
            }`}
          />
          <span>{includePrereleases ? "Ativado" : "Desligado"}</span>
        </button>
      </div>

      {checkError && (
        <div
          role="status"
          className="rounded-[10px] border border-border-strong bg-surface p-3.5 text-[12px] text-text"
        >
          <p className="font-medium">{checkError}</p>
        </div>
      )}

      {statusMessage && !checkError && !installError && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-[10px] border border-border bg-surface p-3.5 text-[12px] text-text"
        >
          <Check size={16} className="shrink-0 text-accent" aria-hidden="true" />
          <span>{statusMessage}</span>
        </div>
      )}

      {!availableUpdate && checkedOnce && !checkError && !statusMessage && (
        <p className="px-1 text-[12px] text-text-muted">Nenhuma nova versão disponível.</p>
      )}

      {availableUpdate && (
        <div
          className="grid gap-3 rounded-[10px] border border-border-strong bg-surface p-4"
          data-testid="updater-available-card"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <strong className="flex items-center gap-2 text-[14px] text-text">
                <Download size={16} className="shrink-0 text-accent" aria-hidden="true" />
                <span>Nova versão disponível: {availableUpdate.version}</span>
              </strong>
              <span className="text-[12px] text-text-muted">
                {formatUpdateDate(availableUpdate.date)
                  ? `Publicada em ${formatUpdateDate(availableUpdate.date)}`
                  : "Nova atualização pronta"}
                {availableUpdate.isPrerelease ? " · Versão de teste" : ""}
              </span>
            </div>

            {!confirmingInstall && !installing && (
              <button
                type="button"
                className="primary-button inline-flex min-h-[44px] items-center gap-2 px-4"
                onClick={() => {
                  setInstallError(null);
                  setConfirmingInstall(true);
                }}
              >
                {availableUpdate.installMode === "external_release" ? (
                  <>
                    <ExternalLink size={16} aria-hidden="true" />
                    <span>Atualizar</span>
                  </>
                ) : (
                  <>
                    <Download size={16} aria-hidden="true" />
                    <span>Atualizar</span>
                  </>
                )}
              </button>
            )}
          </div>

          <div className="rounded-[8px] border border-border bg-bg p-3">
            <SafeNotesBlock notes={availableUpdate.notes} />
          </div>

          {confirmingInstall && !installing && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-border-strong bg-bg p-3">
              <span className="text-[12px] text-text">
                {availableUpdate.installMode === "external_release"
                  ? "Este pacote abre a página oficial da versão para instalação manual."
                  : `Deseja baixar e instalar a versão ${availableUpdate.version} agora?`}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="secondary-button min-h-[44px] px-3"
                  onClick={() => setConfirmingInstall(false)}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  className="primary-button min-h-[44px] px-3.5"
                  onClick={() => void handleConfirmInstall()}
                >
                  Confirmar atualização
                </button>
              </div>
            </div>
          )}

          {installing && (
            <div className="grid gap-2 rounded-[8px] border border-border bg-bg p-3">
              <div className="flex items-center justify-between gap-2 text-[12px] text-text">
                <span>
                  {progress?.stage === "installing"
                    ? "Instalando atualização..."
                    : "Baixando atualização..."}
                </span>
                <span className="tabular-nums text-text-muted">
                  {progress?.percent != null ? `${progress.percent}%` : "..."}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-raised">
                <div
                  className="h-full bg-accent transition-[width] duration-150"
                  style={{ width: `${Math.max(4, Math.min(100, progress?.percent ?? 15))}%` }}
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  className="secondary-button inline-flex min-h-[44px] items-center gap-1.5 px-3"
                  onClick={() => void handleCancelInstall()}
                >
                  <X size={15} aria-hidden="true" />
                  <span>Cancelar</span>
                </button>
              </div>
            </div>
          )}

          {installError && !installing && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-border-strong bg-bg p-3">
              <span className="text-[12px] text-text">{installError}</span>
              <button
                type="button"
                className="secondary-button min-h-[44px] px-3"
                onClick={() => void handleConfirmInstall()}
              >
                Tentar de novo
              </button>
            </div>
          )}
        </div>
      )}

      <div
        className="grid gap-3 rounded-[10px] border border-border bg-surface p-4"
        data-testid="updater-whats-new"
      >
        <div className="flex items-center gap-2">
          <Sparkles size={16} className="shrink-0 text-accent" aria-hidden="true" />
          <strong className="text-[13px] text-text">Novidades</strong>
          <span className="text-[12px] text-text-muted">Disponível offline</span>
        </div>
        <div className="grid max-h-[260px] gap-3 overflow-y-auto pr-1">
          {releaseHistory.map((entry) => (
            <div
              key={entry.version}
              className="grid gap-1.5 border-t border-border pt-2.5 first:border-t-0 first:pt-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-[12px] text-text">
                  v{entry.version}
                  {entry.version === installedVersion ? " · Instalada" : ""}
                  {entry.isPrerelease ? " · Teste" : ""}
                </strong>
                {formatUpdateDate(entry.date) && (
                  <span className="text-[11px] tabular-nums text-text-muted">
                    {formatUpdateDate(entry.date)}
                  </span>
                )}
              </div>
              <SafeNotesBlock notes={entry.notes} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
