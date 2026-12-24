import { useEffect, useState } from "react";
import { Check, Music2, Sparkles, X } from "lucide-react";
import type { AlbumEdition, AlbumPlanResponse, AlbumTrackItem, ArtistCandidate } from "@udeck/contracts";
import { acquireOverlay, releaseOverlay } from "../lib/overlayState";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { formatScorePercent } from "../lib/score";

export interface AlbumPlanState {
  mode: "album" | "latest";
  plan: AlbumPlanResponse;
  editions: AlbumEdition[];
  inferredSlots: string[];
  proposalSource?: "mode" | "rules" | "llm" | "default";
  selectedPositions: number[];
  manualPositions: Record<number, boolean>;
  candidateOverrides?: Record<number, string>;
  artistInfo?: ArtistCandidate;
  latestKind?: "release" | "tracks";
  latestCount?: number;
  catalogNote?: string;
  youtubeFallbackQuery?: string;
}

interface AlbumPlanCardProps {
  state: AlbumPlanState;
  busy: boolean;
  onChangeEdition: (releaseId: string) => void;
  onUpdateSlots: (patch: { artist?: string; album?: string; latestKind?: "release" | "tracks"; latestCount?: number }) => void;
  onToggleTrack: (position: number, checked: boolean) => void;
  onSelectMissing?: () => void;
  onSelectAll: () => void;
  onClearAll: () => void;
  onApplyTextEdit: (command: string) => Promise<void>;
  onYoutubeFallback?: (query: string) => void;
  onRetryFailedTracks?: (positions: number[]) => void;
  onConfirm: () => void;
  onClose: () => void;
}

function formatMs(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return "--:--";
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatPtBrDate(dateStr?: string | null, precision?: string): string {
  const val = (dateStr ?? "").trim();
  if (!val) return "";
  const full = val.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (full) return `${full[3]}/${full[2]}/${full[1]}`;
  const month = val.match(/^(\d{4})-(\d{2})$/);
  if (month) return `${month[2]}/${month[1]}`;
  const year = val.match(/^(\d{4})$/);
  if (year) return precision === "year" ? `${year[1]} (apenas ano)` : year[1];
  return val;
}

export function AlbumPlanCard({
  state,
  busy,
  onChangeEdition,
  onUpdateSlots,
  onToggleTrack,
  onSelectMissing,
  onSelectAll,
  onClearAll,
  onApplyTextEdit,
  onYoutubeFallback,
  onRetryFailedTracks,
  onConfirm,
  onClose,
}: AlbumPlanCardProps) {
  const { plan, editions, inferredSlots, proposalSource, selectedPositions, artistInfo, latestKind, latestCount, catalogNote, youtubeFallbackQuery } = state;
  const effectiveKind = latestKind ?? "release";
  const [artistDraft, setArtistDraft] = useState(plan.artist);
  const [albumDraft, setAlbumDraft] = useState(plan.title);
  const [countDraft, setCountDraft] = useState(String(effectiveKind === "tracks" ? (latestCount ?? 5) : 5));
  const [selectionCommand, setSelectionCommand] = useState("");
  const [coverFailed, setCoverFailed] = useState(false);

  useEffect(() => {
    acquireOverlay();
    return () => releaseOverlay();
  }, []);

  useEffect(() => {
    setArtistDraft(plan.artist);
    setAlbumDraft(plan.title);
    if (effectiveKind === "tracks") {
      setCountDraft(String(latestCount ?? 5));
    }
    setCoverFailed(false);
  }, [plan.plan_id, plan.artist, plan.title, plan.release_id, effectiveKind, latestCount]);

  const selectedSet = new Set(selectedPositions);
  const selectedTracks = plan.tracks.filter((t) => selectedSet.has(t.position));
  const totalTrackCount = plan.tracks.length;
  const failedPositions = plan.tracks
    .filter((t) => t.match_status === "error" || t.match_status === "not_found")
    .map((t) => t.position);
  const selectedDurationMs = selectedTracks.reduce((sum, t) => sum + (t.duration_ms ?? 0), 0);
  const totalMinutes = Math.max(1, Math.round(selectedDurationMs / 60000));
  const coverUrl = plan.release_id && !coverFailed ? `https://coverartarchive.org/release/${encodeURIComponent(plan.release_id)}/front-250` : null;
  const artistMeta = [artistInfo?.country, artistInfo?.begin_year ? String(artistInfo.begin_year) : null, artistInfo?.disambiguation].filter(Boolean).join(" · ");
  const headerDateText = (() => {
    const firstDate = plan.tracks[0]?.release_date;
    if (firstDate && plan.tracks.every((t) => !t.release_date || t.release_date === firstDate)) {
      return formatPtBrDate(firstDate, plan.tracks[0]?.date_precision);
    }
    return plan.year ? String(plan.year) : "";
  })();

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        tabIndex={-1}
        className="plan-modal w-[min(660px,100%)] max-h-[90vh] flex flex-col text-text overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="album-plan-title"
      >
        <div className="plan-head">
          <div className="min-w-0 flex-1">
            <div className="plan-kicker">{state.mode === "latest" ? "Plano · Baixar músicas" : "Plano · Baixar álbum"}</div>
            <div className="plan-album-row">
              <div className="plan-cover">
                {coverUrl ? (
                  <img
                    src={coverUrl}
                    alt={`Capa de ${plan.title}`}
                    loading="lazy"
                    className="w-full h-full object-cover"
                    onError={() => setCoverFailed(true)}
                  />
                ) : (
                  <Music2 size={22} className="text-text-muted" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <h2 id="album-plan-title" className="text-[19px] font-bold leading-tight tracking-tight truncate">
                  {plan.title}
                </h2>
                <p className="text-[13px] text-text-muted mt-0.5 truncate tabular-nums">
                  {plan.artist || "Artista desconhecido"}
                  {headerDateText ? ` · ${headerDateText}` : ""}
                  {` · ${plan.total_count} ${plan.total_count === 1 ? "faixa" : "faixas"}`}
                </p>
              </div>
            </div>
            <div className="mt-3 space-y-2">
              {plan.tracks.map((track) => (
                <div key={track.position} className="text-xs text-text-muted">
                  <span>{track.position}. {track.title}</span>
                  {track.found !== false && track.selected_source ? (
                    <span className="ml-2">Fonte: {track.selected_source.title} · {track.selected_source.artist} · {formatScorePercent(track.selected_source.score) ?? "0%"}</span>
                  ) : <span className="ml-2">Nenhuma fonte encontrada</span>}
                  {(track.alternatives ?? []).length > 0 && (
                    <span className="ml-2">Alternativas: {track.alternatives.map((source) => source.title).join(", ")}</span>
                  )}
                </div>
              ))}
            </div>
          </div>
          <button
            type="button"
            className="icon-button w-[44px] h-[44px] shrink-0"
            aria-label="Cancelar"
            onClick={onClose}
            disabled={busy}
          >
            <X size={18} />
          </button>
        </div>

        <div className="meta-strip">
          <div className="meta-label-bar">
            <span className="flex items-center gap-2 text-[12px] text-text-muted">
              Entendi:
              {proposalSource === "llm" && <Badge variant="muted">modelo local</Badge>}
            </span>
            {artistMeta && <span className="text-[11px] text-text-muted">{artistMeta}</span>}
          </div>
          <div className={`meta-grid ${state.mode === "album" && editions.length > 1 ? "grid-cols-1 sm:grid-cols-3" : "grid-cols-1 sm:grid-cols-2"}`}>
            <div className="meta-field">
              <label htmlFor="album-plan-artist-input">
                <span>Artista</span>
                {inferredSlots.includes("artist") && <Badge variant="muted">inferido</Badge>}
              </label>
              <input
                id="album-plan-artist-input"
                aria-label="Artista interpretado"
                className="glass-control"
                value={artistDraft}
                onChange={(e) => setArtistDraft(e.target.value)}
                onBlur={() => {
                  if (artistDraft.trim() && artistDraft.trim() !== plan.artist) {
                    onUpdateSlots({ artist: artistDraft.trim() });
                  }
                }}
              />
            </div>

            {state.mode === "album" ? (
              <div className="meta-field">
                <label htmlFor="album-plan-album-input">
                  <span>Álbum</span>
                </label>
                <input
                  id="album-plan-album-input"
                  aria-label="Álbum interpretado"
                  className="glass-control"
                  value={albumDraft}
                  onChange={(e) => setAlbumDraft(e.target.value)}
                  onBlur={() => {
                    if (albumDraft.trim() && albumDraft.trim() !== plan.title) {
                      onUpdateSlots({ album: albumDraft.trim() });
                    }
                  }}
                />
              </div>
            ) : (
              <div className={effectiveKind === "tracks" ? "grid grid-cols-2 gap-2" : "grid grid-cols-1 gap-2"}>
                <div className="meta-field">
                  <label htmlFor="album-plan-kind-select">
                    <span>Tipo</span>
                    {inferredSlots.includes("kind") && <Badge variant="muted">inferido</Badge>}
                  </label>
                  <select
                    id="album-plan-kind-select"
                    aria-label="Tipo de lançamento"
                    className="glass-control"
                    value={effectiveKind}
                    disabled={busy}
                    onChange={(e) => onUpdateSlots({ latestKind: e.target.value as "release" | "tracks" })}
                  >
                    <option value="release">Último lançamento</option>
                    <option value="tracks">Últimas faixas</option>
                  </select>
                </div>
                {effectiveKind === "tracks" && (
                  <div className="meta-field">
                    <label htmlFor="album-plan-count-input">
                      <span>Qtd.</span>
                      {inferredSlots.includes("count") && <Badge variant="muted">inferido</Badge>}
                    </label>
                    <input
                      id="album-plan-count-input"
                      type="number"
                      min={1}
                      max={25}
                      aria-label="Quantidade de faixas"
                      className="glass-control"
                      value={countDraft}
                      onChange={(e) => setCountDraft(e.target.value)}
                      onBlur={() => {
                        const num = Math.max(1, Math.min(25, Number(countDraft) || 1));
                        if (num !== latestCount) onUpdateSlots({ latestCount: num, latestKind: "tracks" });
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            {editions.length > 1 && (
              <div className="meta-field">
                <label htmlFor="album-plan-edition-select">
                  <span>Edição</span>
                </label>
                <select
                  id="album-plan-edition-select"
                  aria-label="Edição do álbum"
                  className="glass-control"
                  value={plan.release_id ?? ""}
                  disabled={busy}
                  onChange={(e) => onChangeEdition(e.target.value)}
                >
                  {editions.map((ed) => (
                    <option key={ed.release_id} value={ed.release_id}>
                      {ed.edition_label}{ed.date ? ` (${formatPtBrDate(ed.date)})` : ed.year ? ` (${ed.year})` : ""}{ed.country ? ` · ${ed.country}` : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </div>

        {catalogNote && (
          <div className="flex items-center justify-between gap-2 mx-5 mt-3 rounded-[12px] border border-border bg-bg/50 px-3 py-2 text-[12px] text-text-muted">
            <span>{catalogNote}</span>
            {youtubeFallbackQuery && onYoutubeFallback && (
              <Button variant="secondary" className="shrink-0 text-[12px]" onClick={() => onYoutubeFallback(youtubeFallbackQuery)}>
                Buscar no YouTube
              </Button>
            )}
          </div>
        )}

        <div className="tracks-toolbar">
          <div className="flex items-center gap-1.5 flex-wrap">
            {onSelectMissing && plan.tracks.some((t) => t.in_library) && (
              <button
                type="button"
                className="mini-chip glass-control min-h-[44px]"
                onClick={onSelectMissing}
                disabled={busy}
              >
                Só faltantes
              </button>
            )}
            <button
              type="button"
              className="mini-chip glass-control min-h-[44px]"
              onClick={onSelectAll}
              disabled={busy}
            >
              Selecionar tudo
            </button>
            <button
              type="button"
              className="mini-chip glass-control min-h-[44px]"
              onClick={onClearAll}
              disabled={busy}
            >
              Limpar
            </button>
            {failedPositions.length > 0 && onRetryFailedTracks && (
              <button
                type="button"
                data-testid="album-plan-retry-failed"
                className="mini-chip glass-control min-h-[44px] border-warning/40 text-warning"
                onClick={() => onRetryFailedTracks(failedPositions)}
                disabled={busy}
              >
                Tentar novamente ({failedPositions.length})
              </button>
            )}
          </div>
          <span className="text-[12px] text-text-muted tabular-nums">
            {selectedTracks.length} de {totalTrackCount} {totalTrackCount === 1 ? "faixa" : "faixas"} · {selectedDurationMs > 0 ? `${totalMinutes} min` : "duração indefinida"}
          </span>
        </div>

        <div className="tracks-scroll">
          {plan.tracks.map((tr: AlbumTrackItem) => {
            const checked = selectedSet.has(tr.position);
            return (
              <label
                key={`${tr.disc}-${tr.position}`}
                className={`plan-track min-h-[44px]${tr.in_library ? " in-lib" : ""}${checked ? " checked" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={busy}
                  onChange={(e) => onToggleTrack(tr.position, e.target.checked)}
                  className="sr-only"
                />
                <span className="plan-cb" aria-hidden="true">
                  {checked && <Check size={12} strokeWidth={3} />}
                </span>
                <span className="text-[12px] text-text-muted tabular-nums">{tr.position}</span>
                <div className="min-w-0">
                  <div className={`text-[13px] truncate ${checked ? "font-semibold text-text" : "font-medium text-text/90"}`}>
                    {tr.title}
                  </div>
                  <div className="text-[11.5px] text-text-muted truncate">
                    {tr.album_title ? `${tr.album_title} · ` : ""}
                    {tr.release_date ? formatPtBrDate(tr.release_date, tr.date_precision) : tr.artist}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {tr.in_library && (
                    <span className="lib-tag">
                      <Check size={11} aria-hidden="true" />
                      <span>Já na biblioteca</span>
                    </span>
                  )}
                  {tr.is_bonus && <Badge variant="warning">Faixa bônus</Badge>}
                  {(tr.match_status === "error" || tr.match_status === "not_found") && (
                    <Badge variant="warning" title={tr.search_error ?? undefined}>
                      {tr.match_status === "error" ? "Falha na busca" : "Não encontrada"}
                    </Badge>
                  )}
                </div>
                <span className="text-[12px] text-text-muted tabular-nums text-right">
                  {formatMs(tr.duration_ms)}
                </span>
              </label>
            );
          })}
        </div>

        <div className="plan-cmd-wrap">
          <form
            className="inline-cmd glass-control"
            onSubmit={(e) => {
              e.preventDefault();
              const cmd = selectionCommand.trim();
              if (!cmd) return;
              void onApplyTextEdit(cmd).then(() => setSelectionCommand(""));
            }}
          >
            <Sparkles size={14} className="text-accent shrink-0" aria-hidden="true" />
            <input
              aria-label="Ajustar seleção por texto"
              placeholder="Ex.: tira a 3 e a 7, só as 5 primeiras…"
              value={selectionCommand}
              onChange={(e) => setSelectionCommand(e.target.value)}
            />
            <button
              type="submit"
              className={`min-h-[44px]${selectionCommand.trim() ? " ready" : ""}`}
              disabled={busy || !selectionCommand.trim()}
            >
              Aplicar
            </button>
          </form>
        </div>

        <div className="plan-footer">
          <small className="text-[12px] text-text-muted">Nenhum download inicia antes de confirmar.</small>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn-ghost-sm glass-control min-h-[44px] px-4"
              onClick={onClose}
              disabled={busy}
            >
              Cancelar
            </button>
            <button
              type="button"
              aria-label="Confirmar"
              className="btn-solid min-h-[44px]"
              onClick={onConfirm}
              disabled={busy || selectedTracks.length === 0}
            >
              {busy
                ? "Enfileirando…"
                : selectedTracks.length > 0
                  ? `Confirmar · ${selectedTracks.length} ${selectedTracks.length === 1 ? "faixa" : "faixas"}`
                  : "Confirmar"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
