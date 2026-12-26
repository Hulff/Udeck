import { memo, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronUp, Copy, Loader2, SkipForward, X } from "lucide-react";
import { cn } from "../lib/cn";
import { copyTextToClipboard, notify } from "../lib/notify";
import { useHasOpenOverlay } from "../lib/overlayState";
import { tauriInvoke, tauriListen } from "../lib/tauriBridge";

export interface ScanErrorEntry {
  path: string;
  etapa: string;
  motivo: string;
}

export interface ScanProgressEvent {
  scanId: string;
  status: "scanning" | "cancelling" | "completed" | "cancelled";
  total?: number | null;
  lidas: number;
  adicionadas: number;
  existentes: number;
  comCapa: number;
  semCapa: number;
  capaGravada: number;
  erros: number;
  atual?: string | null;
  etapa: string;
  indice: number;
  ts: number;
  lastError?: ScanErrorEntry | null;
}

interface ScanUiState {
  progress: ScanProgressEvent;
  errors: ScanErrorEntry[];
  startedAt: number;
  lastEventAt: number;
}

function formatDurationSec(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

export interface ScanProgressCardProps {
  isMobile?: boolean;
}

export const ScanProgressCard = memo(function ScanProgressCard({
  isMobile = false,
}: ScanProgressCardProps) {
  const hasOpenOverlay = useHasOpenOverlay();
  const [scanState, setScanState] = useState<ScanUiState | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [copiedErrors, setCopiedErrors] = useState(false);

  useEffect(() => {
    return tauriListen<ScanProgressEvent>("scan:progress", (ev) => {
      if (!ev || typeof ev.scanId !== "string") return;
      const now = Date.now();
      setDismissed(false);
      setScanState((prev) => {
        const sameScan = prev && prev.progress.scanId === ev.scanId;
        const nextErrors = sameScan ? [...prev.errors] : [];
        if (ev.lastError) {
          nextErrors.push(ev.lastError);
        }
        return {
          progress: ev,
          errors: nextErrors,
          startedAt: sameScan ? prev.startedAt : now,
          lastEventAt: now,
        };
      });
    });
  }, []);

  const isRunning =
    scanState?.progress.status === "scanning" || scanState?.progress.status === "cancelling";

  useEffect(() => {
    if (!isRunning) return;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRunning]);

  const metrics = useMemo(() => {
    if (!scanState) return null;
    const p = scanState.progress;
    const total = typeof p.total === "number" && p.total > 0 ? p.total : null;
    const pct = total ? Math.min(100, Math.round((p.lidas / total) * 100)) : null;
    const elapsedSec = Math.max(0, (nowMs - scanState.startedAt) / 1000);
    const stalled = p.status === "scanning" && nowMs - scanState.lastEventAt >= 15_000;
    const etaSec =
      total && p.lidas > 0 && p.status === "scanning"
        ? Math.max(0, (elapsedSec / p.lidas) * (total - p.lidas))
        : null;
    return { total, pct, elapsedSec, stalled, etaSec };
  }, [scanState, nowMs]);

  if (!scanState || !metrics || dismissed) {
    return null;
  }

  const p = scanState.progress;
  const isFinished = p.status === "completed" || p.status === "cancelled";

  const handleCancel = () => {
    void tauriInvoke("library_scan_cancel").catch(() => {});
  };

  const handleSkip = () => {
    void tauriInvoke("library_scan_skip").catch(() => {});
  };

  const handleCopyErrors = () => {
    const text = scanState.errors
      .map((e, i) => `${i + 1}. [${e.etapa}] ${e.path}\n   ${e.motivo}`)
      .join("\n");
    void copyTextToClipboard(text).then((ok) => {
      if (ok) {
        setCopiedErrors(true);
        notify.success({ title: "Erros copiados", description: `${scanState.errors.length} registro(s).` });
        window.setTimeout(() => setCopiedErrors(false), 2000);
      }
    });
  };

  if (expanded) {
    return (
      <section
        aria-label="Progresso do escaneamento"
        data-testid="scan-progress-expanded"
        className="fixed inset-0 z-[45] flex flex-col bg-bg text-text"
        style={{
          paddingTop: "max(12px, env(safe-area-inset-top))",
          paddingBottom: "max(16px, env(safe-area-inset-bottom))",
        }}
      >
        <header className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
              Scan da biblioteca
            </p>
            <h2 className="truncate text-[16px] font-semibold text-text">
              {p.status === "cancelling"
                ? "Cancelando scan…"
                : p.status === "cancelled"
                  ? "Scan cancelado"
                  : p.status === "completed"
                    ? "Scan concluído"
                    : metrics.total
                      ? `Escaneando… ${p.lidas}/${metrics.total}`
                      : `Escaneando… ${p.lidas} encontradas`}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setExpanded(false)}
            aria-label="Recolher progresso"
            className="inline-grid h-[40px] w-[40px] shrink-0 place-items-center rounded-[10px] border border-border bg-surface text-text hover:bg-surface-raised"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
          <div className="h-2 w-full overflow-hidden rounded-full bg-surface-raised">
            <div
              className={cn(
                "h-full bg-accent transition-all duration-200",
                metrics.pct === null && isRunning && "w-1/3 animate-pulse",
              )}
              style={metrics.pct !== null ? { width: `${metrics.pct}%` } : undefined}
            />
          </div>

          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-[10px] border border-border bg-surface p-2">
              <div className="text-[11px] text-text-muted">Lidas</div>
              <div className="text-[15px] font-semibold tabular-nums">{p.lidas}</div>
            </div>
            <div className="rounded-[10px] border border-border bg-surface p-2">
              <div className="text-[11px] text-text-muted">Adicionadas</div>
              <div className="text-[15px] font-semibold tabular-nums text-accent">{p.adicionadas}</div>
            </div>
            <div className="rounded-[10px] border border-border bg-surface p-2">
              <div className="text-[11px] text-text-muted">Existentes</div>
              <div className="text-[15px] font-semibold tabular-nums">{p.existentes}</div>
            </div>
            <div className="rounded-[10px] border border-border bg-surface p-2">
              <div className="text-[11px] text-text-muted">Com capa</div>
              <div className="text-[15px] font-semibold tabular-nums">{p.comCapa}</div>
            </div>
            <div className="rounded-[10px] border border-border bg-surface p-2">
              <div className="text-[11px] text-text-muted">Sem capa</div>
              <div className="text-[15px] font-semibold tabular-nums">{p.semCapa}</div>
            </div>
            <div className="rounded-[10px] border border-border bg-surface p-2">
              <div className="text-[11px] text-text-muted">Erros</div>
              <div className="text-[15px] font-semibold tabular-nums text-red-400">{p.erros}</div>
            </div>
          </div>

          <div className="flex items-center justify-between text-[12px] text-text-muted tabular-nums">
            <span>Decorrido: {formatDurationSec(metrics.elapsedSec)}</span>
            <span>
              {metrics.etaSec !== null ? `Estimativa: ~${formatDurationSec(metrics.etaSec)}` : `Etapa: ${p.etapa}`}
            </span>
          </div>

          {p.atual && (
            <div className="rounded-[10px] border border-border bg-surface p-3">
              <div className="mb-1 text-[11px] font-medium text-text-muted">
                Arquivo atual (faixa {p.indice}) · {p.etapa}
              </div>
              <div className="overflow-x-auto whitespace-nowrap text-[12.5px] font-mono text-text">
                {p.atual}
              </div>
            </div>
          )}

          {metrics.stalled && (
            <div className="flex flex-col gap-2 rounded-[10px] border border-amber-500/40 bg-amber-500/10 p-3 text-[12.5px] text-amber-200">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
                <span>Sem progresso há 15 s na faixa {p.indice}</span>
              </div>
              {p.atual && (
                <div className="overflow-x-auto whitespace-nowrap font-mono text-[11.5px]">
                  {p.atual}
                </div>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleSkip}
                  className="secondary-button inline-flex min-h-[38px] items-center gap-1.5 text-[12px]"
                >
                  <SkipForward size={14} aria-hidden="true" /> Pular faixa
                </button>
                <button
                  type="button"
                  onClick={handleCancel}
                  className="secondary-button min-h-[38px] text-[12px]"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}

          {isRunning && !metrics.stalled && (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleCancel}
                disabled={p.status === "cancelling"}
                className="secondary-button min-h-[42px] flex-1"
              >
                {p.status === "cancelling" ? "Cancelando…" : "Cancelar scan"}
              </button>
            </div>
          )}

          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <div className="flex items-center justify-between">
              <h3 className="text-[13px] font-semibold text-text">
                Erros ({scanState.errors.length})
              </h3>
              {scanState.errors.length > 0 && (
                <button
                  type="button"
                  onClick={handleCopyErrors}
                  className="secondary-button inline-flex min-h-[34px] items-center gap-1.5 px-2.5 text-[12px]"
                >
                  <Copy size={13} aria-hidden="true" />
                  {copiedErrors ? "Copiado" : "Copiar"}
                </button>
              )}
            </div>
            {scanState.errors.length === 0 ? (
              <p className="text-[12.5px] text-text-muted">Nenhum erro registrado.</p>
            ) : (
              <ul className="flex flex-col gap-2 overflow-y-auto">
                {scanState.errors.map((err, i) => (
                  <li
                    key={`${err.path}-${i}`}
                    className="rounded-[10px] border border-border bg-surface p-2.5 text-[12px]"
                  >
                    <div className="font-medium text-red-400">
                      {err.etapa}: {err.motivo}
                    </div>
                    <div className="mt-1 overflow-x-auto whitespace-nowrap font-mono text-[11px] text-text-muted">
                      {err.path}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>
    );
  }

  if (hasOpenOverlay) {
    return null;
  }

  if (isFinished && p.adicionadas === 0 && p.erros === 0) {
    return null;
  }

  return (
    <section
      aria-label="Progresso do escaneamento"
      data-testid="scan-progress-compact"
      className={cn(
        "fixed z-[32] flex flex-col gap-1.5 rounded-[12px] border border-border-strong bg-surface/95 p-2.5 text-text shadow-lg",
        isMobile ? "left-3 right-[72px]" : "bottom-[84px] right-4 w-[360px] max-w-[calc(100vw-32px)]",
      )}
      style={
        isMobile
          ? { bottom: "calc(var(--mobile-nav-h) + env(safe-area-inset-bottom) + 8px)" }
          : undefined
      }
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {isRunning ? (
            <Loader2 size={16} className="shrink-0 animate-spin text-accent" aria-hidden="true" />
          ) : (
            <CheckCircle2 size={16} className="shrink-0 text-accent" aria-hidden="true" />
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12.5px] font-semibold text-text">
              {p.status === "cancelling"
                ? "Cancelando scan…"
                : isFinished
                  ? `${p.adicionadas} adicionadas, ${p.erros} erros`
                  : metrics.total
                    ? `Escaneando… ${p.lidas}/${metrics.total}`
                    : `Escaneando… ${p.lidas} encontradas`}
            </div>
            <div className="truncate text-[11px] text-text-muted tabular-nums">
              {isFinished
                ? p.status === "cancelled"
                  ? "Scan interrompido"
                  : "Concluído"
                : p.adicionadas > 0 || p.erros > 0
                  ? `+${p.adicionadas} adicionadas · ${p.erros} erros`
                  : p.etapa}
            </div>
          </div>
          <ChevronUp size={16} className="shrink-0 text-text-muted" aria-hidden="true" />
        </button>

        {isFinished && p.erros > 0 && (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="shrink-0 rounded-[8px] border border-border bg-bg px-2 py-1 text-[11px] font-medium text-text hover:bg-surface-raised"
          >
            Ver erros
          </button>
        )}

        {isFinished && (
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Fechar progresso do scan"
            className="inline-grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[8px] text-text-muted hover:bg-surface-raised hover:text-text"
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>

      {isRunning && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-raised">
          <div
            className={cn(
              "h-full bg-accent transition-all duration-200",
              metrics.pct === null && "w-1/3 animate-pulse",
            )}
            style={metrics.pct !== null ? { width: `${metrics.pct}%` } : undefined}
          />
        </div>
      )}

      {metrics.stalled && (
        <div className="flex flex-col gap-1.5 rounded-[8px] border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-200">
          <div className="overflow-x-auto whitespace-nowrap">
            Sem progresso há 15 s na faixa {p.indice}: {p.atual ?? ""}
          </div>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={handleSkip}
              className="rounded-[6px] border border-border bg-surface px-2 py-1 text-[11px] font-medium text-text"
            >
              Pular faixa
            </button>
            <button
              type="button"
              onClick={handleCancel}
              className="rounded-[6px] border border-border bg-surface px-2 py-1 text-[11px] font-medium text-text"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </section>
  );
});
