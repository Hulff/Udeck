import { useState } from "react";
import { AlertCircle, FolderOpen, Loader2 } from "lucide-react";
import type { MusicFolderStatus } from "../mockEngine";

export interface MusicFolderSetupScreenProps {
  mode: "onboarding" | "recovery";
  status: MusicFolderStatus;
  resumeLabel?: string | null;
  onPickFolder: () => Promise<string | null>;
  onConfirmDefault?: () => Promise<MusicFolderStatus>;
  onCompleted: (folderPath: string) => Promise<void>;
  onCancelRecovery?: () => void;
}

export function MusicFolderSetupScreen({
  mode,
  status,
  resumeLabel,
  onPickFolder,
  onConfirmDefault,
  onCompleted,
  onCancelRecovery,
}: MusicFolderSetupScreenProps) {
  const [busy, setBusy] = useState(false);
  const [phaseLabel, setPhaseLabel] = useState<string | null>(null);
  const [cancelledNotice, setCancelledNotice] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isRecovery = mode === "recovery";
  const showDesktopSuggestion = !status.isSaf && Boolean(status.suggestedPath) && typeof onConfirmDefault === "function";

  const handleChooseFolder = async () => {
    if (busy) return;
    setBusy(true);
    setCancelledNotice(false);
    setErrorMessage(null);
    setPhaseLabel("Verificando permissão e gravação…");
    try {
      const picked = await onPickFolder();
      if (!picked) {
        setCancelledNotice(true);
        setPhaseLabel(null);
        return;
      }
      setPhaseLabel("Escaneando pasta de músicas…");
      await onCompleted(picked);
    } catch (err) {
      setPhaseLabel(null);
      setErrorMessage(
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : "Não foi possível gravar na pasta escolhida. Selecione outra pasta.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDefaultFolder = async () => {
    if (busy || !onConfirmDefault) return;
    setBusy(true);
    setCancelledNotice(false);
    setErrorMessage(null);
    setPhaseLabel("Testando gravação na pasta padrão…");
    try {
      const updated = await onConfirmDefault();
      if (!updated.valid || !updated.path) {
        setPhaseLabel(null);
        setErrorMessage(
          updated.message || "Não foi possível validar a pasta padrão. Escolha outra pasta.",
        );
        return;
      }
      setPhaseLabel("Escaneando pasta de músicas…");
      await onCompleted(updated.path);
    } catch (err) {
      setPhaseLabel(null);
      setErrorMessage(
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : "Não foi possível usar a pasta padrão. Escolha outra pasta.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid={isRecovery ? "music-folder-recovery-screen" : "music-folder-onboarding-screen"}
      role={isRecovery ? "dialog" : undefined}
      aria-modal={isRecovery || undefined}
      aria-labelledby="music-folder-setup-title"
      className={`${
        isRecovery ? "fixed inset-0 z-[220]" : "min-h-[100dvh] w-full"
      } flex min-h-[100dvh] items-center justify-center bg-bg text-text overflow-y-auto`}
      style={{
        paddingTop: "max(24px, env(safe-area-inset-top))",
        paddingRight: "max(20px, env(safe-area-inset-right))",
        paddingBottom: "max(24px, env(safe-area-inset-bottom))",
        paddingLeft: "max(20px, env(safe-area-inset-left))",
      }}
    >
      <div className="w-full max-w-[440px] rounded-[20px] border border-border-strong bg-surface p-6 shadow-2xl">
        <div className="mb-4 inline-flex h-11 w-11 items-center justify-center rounded-[12px] border border-border bg-surface-raised text-accent">
          <FolderOpen size={22} aria-hidden="true" />
        </div>

        <h1
          id="music-folder-setup-title"
          className="text-[20px] font-semibold tracking-[-0.02em] text-text"
        >
          Escolha sua pasta de músicas
        </h1>

        <p className="mt-2 text-[14px] leading-relaxed text-text-muted">
          {isRecovery
            ? status.message ||
              "O Udeck perdeu o acesso de gravação à pasta configurada. Autorize uma pasta para continuar."
            : status.isSaf
              ? "Seus downloads e biblioteca local ficam guardados nessa pasta. O sistema vai pedir sua permissão de acesso."
              : "Seus downloads e arquivos da biblioteca local ficam guardados nessa pasta no seu computador."}
        </p>

        {isRecovery && (
          <p className="mt-2 text-[13px] leading-relaxed text-text-muted">
            Depois de confirmar a pasta, {resumeLabel || "seu download"} será retomado automaticamente.
          </p>
        )}

        {showDesktopSuggestion && status.suggestedPath && (
          <div className="mt-4 rounded-[12px] border border-border bg-bg px-3.5 py-2.5">
            <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-text-muted">
              Pasta padrão sugerida
            </span>
            <span
              data-testid="music-folder-suggested-path"
              className="mt-1 block break-all font-mono text-[12px] text-text"
            >
              {status.suggestedPath}
            </span>
          </div>
        )}

        {cancelledNotice && (
          <div
            role="status"
            data-testid="music-folder-cancelled-notice"
            className="mt-4 flex items-start gap-2.5 rounded-[12px] border border-border-strong bg-surface-raised px-3.5 py-3 text-[13px] leading-relaxed text-text"
          >
            <AlertCircle size={17} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
            <span>
              Nenhuma pasta foi selecionada. Sem uma pasta autorizada para leitura e gravação, o app não consegue salvar suas faixas nem ler sua biblioteca local.
            </span>
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            data-testid="music-folder-error-notice"
            className="mt-4 flex items-start gap-2.5 rounded-[12px] border border-danger/40 bg-danger/10 px-3.5 py-3 text-[13px] leading-relaxed text-text"
          >
            <AlertCircle size={17} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        )}

        {phaseLabel && (
          <div
            role="status"
            className="mt-4 flex items-center gap-2 text-[13px] text-text-muted"
          >
            <Loader2 size={16} className="animate-spin shrink-0 text-accent" aria-hidden="true" />
            <span>{phaseLabel}</span>
          </div>
        )}

        <div className="mt-6 flex flex-col gap-2.5">
          {showDesktopSuggestion ? (
            <>
              <button
                type="button"
                data-testid="music-folder-confirm-default-btn"
                className="primary-button min-h-[44px] w-full justify-center"
                disabled={busy}
                onClick={() => void handleConfirmDefaultFolder()}
              >
                Usar pasta padrão
              </button>
              <button
                type="button"
                data-testid="music-folder-pick-btn"
                className="secondary-button min-h-[44px] w-full justify-center"
                disabled={busy}
                onClick={() => void handleChooseFolder()}
              >
                Escolher outra pasta
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="music-folder-pick-btn"
              className="primary-button min-h-[44px] w-full justify-center"
              disabled={busy}
              onClick={() => void handleChooseFolder()}
            >
              Escolher pasta de músicas
            </button>
          )}

          {isRecovery && onCancelRecovery && (
            <button
              type="button"
              data-testid="music-folder-cancel-recovery-btn"
              className="secondary-button min-h-[44px] w-full justify-center"
              disabled={busy}
              onClick={onCancelRecovery}
            >
              Cancelar pedido
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
