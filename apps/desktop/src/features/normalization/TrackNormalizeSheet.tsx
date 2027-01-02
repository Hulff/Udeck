import { useEffect, useMemo, useState } from "react";
import type { Track, TrackTagsPatch } from "@udeck/contracts";
import { ArrowRight, Check, Sparkles } from "lucide-react";
import { cn } from "../../lib/cn";
import { isTauriRuntime, tauriInvoke } from "../../lib/tauriBridge";
import type { ParsedTrackTitle } from "../../mockEngine";
import { MobileSheet } from "../../components/mobile/MobileSheet";
import {
  buildTrackNormalizationPlan,
  computeNormalizationResult,
} from "./trackNormalization";

export interface TrackNormalizeSheetProps {
  track: Track | null;
  onClose: () => void;
  onApply: (trackId: string, patch: TrackTagsPatch) => Promise<void>;
}

export function TrackNormalizeSheet({
  track,
  onClose,
  onApply,
}: TrackNormalizeSheetProps) {
  const plan = useMemo(
    () => (track ? buildTrackNormalizationPlan(track) : null),
    [track],
  );

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rustPreview, setRustPreview] = useState<ParsedTrackTitle | null>(null);

  useEffect(() => {
    if (!track || !isTauriRuntime()) {
      setRustPreview(null);
      return;
    }
    let cancelled = false;
    void tauriInvoke<ParsedTrackTitle>("preview_normalize_title", {
      rawTitle: track.title,
      knownArtist: track.artist || null,
    })
      .then((res) => {
        if (!cancelled && res && typeof res.coreTitle === "string") {
          setRustPreview(res);
        }
      })
      .catch(() => {
        if (!cancelled) setRustPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [track]);

  useEffect(() => {
    if (!plan) {
      setSelectedIds(new Set());
      setError(null);
      return;
    }
    setSelectedIds(
      new Set(plan.items.filter((i) => i.defaultSelected).map((i) => i.id)),
    );
    setError(null);
  }, [plan]);

  const { diffs, patch } = useMemo(() => {
    if (!plan) return { diffs: [], patch: {} };
    return computeNormalizationResult(plan, selectedIds);
  }, [plan, selectedIds]);

  const toggleItem = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleConfirm = async () => {
    if (!track || diffs.length === 0 || applying) return;
    setApplying(true);
    setError(null);
    try {
      await onApply(track.id, patch);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível normalizar a faixa.");
    } finally {
      setApplying(false);
    }
  };

  return (
    <MobileSheet
      open={Boolean(track)}
      onClose={onClose}
      title="Normalizar faixa"
      subtitle={track?.title}
      maxHeight="82dvh"
      testId="track-normalize-sheet"
    >
      {plan && (
        <div className="flex flex-col gap-4 px-4 pt-3 pb-6">
          {plan.items.length === 0 ? (
            <div className="rounded-[12px] border border-border bg-bg p-4 text-center">
              <Sparkles size={22} className="mx-auto mb-2 text-text-muted" aria-hidden="true" />
              <p className="text-[13.5px] font-medium text-text">
                Nenhuma correção sugerida para esta faixa.
              </p>
              <button
                type="button"
                onClick={onClose}
                className="secondary-button mt-3 min-h-[40px] px-4 text-[13px]"
              >
                Fechar
              </button>
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <p className="text-[12px] font-semibold text-text-muted">
                  Sugestões de normalização
                </p>
                {plan.items.map((item) => {
                  const checked = selectedIds.has(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      data-testid={`normalize-option-${item.id}`}
                      onClick={() => toggleItem(item.id)}
                      className={cn(
                        "flex w-full items-start gap-2.5 rounded-[10px] border p-2.5 text-left transition-colors",
                        checked
                          ? "border-accent bg-surface-raised"
                          : "border-border bg-bg text-text-muted",
                      )}
                    >
                      <span
                        className={cn(
                          "mt-0.5 inline-grid h-[20px] w-[20px] shrink-0 place-items-center rounded-[5px] border",
                          checked
                            ? "border-accent bg-accent text-on-accent"
                            : "border-border-strong bg-surface text-transparent",
                        )}
                      >
                        {checked && <Check size={13} aria-hidden="true" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium text-text">
                          {item.label}
                        </div>
                        <div className="text-[11.5px] text-text-muted">{item.reason}</div>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="space-y-2">
                <p className="text-[12px] font-semibold text-text-muted">
                  Comparação Antes → Depois
                </p>
                {diffs.length === 0 ? (
                  <p className="rounded-[10px] border border-border bg-bg px-3 py-2.5 text-[12.5px] text-text-muted">
                    Nenhuma alteração selecionada.
                  </p>
                ) : (
                  <div className="space-y-2" data-testid="normalize-diff-list">
                    {diffs.map((diff) => (
                      <div
                        key={diff.field}
                        data-testid={`normalize-diff-${diff.field}`}
                        className="rounded-[10px] border border-border bg-bg p-2.5"
                      >
                        <div className="mb-1 text-[11px] font-semibold text-text-muted">
                          {diff.label}
                        </div>
                        <div className="flex flex-col gap-1 text-[13px]">
                          <span className="truncate text-text-muted line-through">
                            {diff.before}
                          </span>
                          <span className="flex items-center gap-1.5 font-medium text-text">
                            <ArrowRight size={13} className="shrink-0 text-accent" aria-hidden="true" />
                            <span className="truncate">{diff.after}</span>
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {rustPreview &&
                (rustPreview.featuredArtists.length > 0 ||
                  rustPreview.producers.length > 0 ||
                  rustPreview.versions.length > 0 ||
                  Boolean(rustPreview.suggestedArtist && rustPreview.suggestedTitle)) && (
                  <div
                    data-testid="rust-parser-preview"
                    className="rounded-[10px] border border-border bg-bg p-2.5 text-[12px] text-text-muted space-y-1"
                  >
                    <div className="font-semibold text-text">Análise do título</div>
                    {rustPreview.displayTitle && rustPreview.displayTitle !== track?.title && (
                      <div className="truncate">
                        Prévia: <strong className="text-text">{rustPreview.displayTitle}</strong>
                      </div>
                    )}
                    {rustPreview.featuredArtists.length > 0 && (
                      <div>Participações: {rustPreview.featuredArtists.join(", ")}</div>
                    )}
                    {rustPreview.producers.length > 0 && (
                      <div>Produção: {rustPreview.producers.join(", ")}</div>
                    )}
                    {rustPreview.versions.length > 0 && (
                      <div>Versões: {rustPreview.versions.map((v) => v.raw).join(", ")}</div>
                    )}
                    {rustPreview.suggestedArtist && rustPreview.suggestedTitle && (
                      <div>
                        Sugestão artista/título: {rustPreview.suggestedArtist} — {rustPreview.suggestedTitle}
                      </div>
                    )}
                  </div>
                )}

              {error && (
                <p className="field-error m-0 text-[12.5px]" role="alert">
                  {error}
                </p>
              )}

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={applying}
                  className="secondary-button min-h-[44px] flex-1 text-[13px]"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={diffs.length === 0 || applying}
                  onClick={() => void handleConfirm()}
                  data-testid="normalize-apply-btn"
                  className="min-h-[44px] flex-1 rounded-[10px] bg-accent px-4 text-[13px] font-semibold text-on-accent disabled:opacity-45"
                >
                  {applying ? "Aplicando..." : "Aplicar"}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </MobileSheet>
  );
}
