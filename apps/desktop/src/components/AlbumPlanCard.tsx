import { useEffect, useState } from "react";
import { Music2, X } from "lucide-react";
import type { AlbumEdition, AlbumPlanResponse, AlbumTrackItem, ArtistCandidate } from "@udeck/contracts";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

export interface AlbumPlanState {
  mode: "album" | "latest";
  plan: AlbumPlanResponse;
  editions: AlbumEdition[];
  inferredSlots: string[];
  proposalSource?: "mode" | "rules" | "llm" | "default";
  selectedPositions: number[];
  manualPositions: Record<number, boolean>;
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
  onSelectAll: () => void;
  onClearAll: () => void;
  onApplyTextEdit: (command: string) => Promise<void>;
  onYoutubeFallback?: (query: string) => void;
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
  onSelectAll,
  onClearAll,
  onApplyTextEdit,
  onYoutubeFallback,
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
    setArtistDraft(plan.artist);
    setAlbumDraft(plan.title);
    if (effectiveKind === "tracks") {
      setCountDraft(String(latestCount ?? 5));
    }
    setCoverFailed(false);
  }, [plan.plan_id, plan.artist, plan.title, plan.release_id, effectiveKind, latestCount]);

  const selectedSet = new Set(selectedPositions);
  const selectedTracks = plan.tracks.filter((t) => selectedSet.has(t.position));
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
        className="w-[min(640px,100%)] max-h-[90vh] flex flex-col bg-surface border border-accent rounded-[12px] p-5 text-text overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="album-plan-title"
      >
        <div className="flex items-center justify-between text-accent text-[11px] font-bold tracking-[0.09em]">
          <span>{state.mode === "latest" ? "PLANO · BAIXAR MÚSICAS" : "PLANO · BAIXAR ÁLBUM"}</span>
          <button
            type="button"
            className="icon-button w-[44px] h-[44px]"
            aria-label="Cancelar"
            onClick={onClose}
            disabled={busy}
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex items-center gap-3.5 mt-2 mb-3">
          <div className="w-14 h-14 flex-none rounded-[9px] bg-surface-raised border border-border overflow-hidden grid place-items-center text-text-muted">
            {coverUrl ? (
              <img
                src={coverUrl}
                alt={`Capa de ${plan.title}`}
                loading="lazy"
                className="w-full h-full object-cover"
                onError={() => setCoverFailed(true)}
              />
            ) : (
              <Music2 size={22} />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="album-plan-title" className="text-[18px] font-semibold leading-tight truncate">
              {plan.title}
            </h2>
            <p className="text-[13px] text-text-muted mt-0.5 truncate">
              {plan.artist || "Artista desconhecido"}
              {headerDateText ? ` · ${headerDateText}` : ""}
            </p>
          </div>
        </div>

        <div className="rounded-[10px] border border-border bg-bg p-3 mb-3 grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-[12px] font-semibold text-text">
              Entendi:
              {proposalSource === "llm" && <Badge variant="muted">modelo local</Badge>}
            </span>
            {artistMeta && <span className="text-[11px] text-text-muted">{artistMeta}</span>}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="grid gap-1 text-[11px] text-text-muted">
              <span className="flex items-center gap-1.5">
                Artista
                {inferredSlots.includes("artist") && <Badge variant="muted">inferido</Badge>}
              </span>
              <input
                aria-label="Artista interpretado"
                className="min-h-[44px] px-2.5 rounded-[8px] bg-surface border border-border-strong text-text text-[13px]"
                value={artistDraft}
                onChange={(e) => setArtistDraft(e.target.value)}
                onBlur={() => {
                  if (artistDraft.trim() && artistDraft.trim() !== plan.artist) {
                    onUpdateSlots({ artist: artistDraft.trim() });
                  }
                }}
              />
            </label>

            {state.mode === "album" ? (
              <label className="grid gap-1 text-[11px] text-text-muted">
                <span>Álbum</span>
                <input
                  aria-label="Álbum interpretado"
                  className="min-h-[44px] px-2.5 rounded-[8px] bg-surface border border-border-strong text-text text-[13px]"
                  value={albumDraft}
                  onChange={(e) => setAlbumDraft(e.target.value)}
                  onBlur={() => {
                    if (albumDraft.trim() && albumDraft.trim() !== plan.title) {
                      onUpdateSlots({ album: albumDraft.trim() });
                    }
                  }}
                />
              </label>
            ) : (
              <div className={effectiveKind === "tracks" ? "grid grid-cols-2 gap-2" : "grid grid-cols-1 gap-2"}>
                <label className="grid gap-1 text-[11px] text-text-muted">
                  <span className="flex items-center gap-1.5">
                    Tipo
                    {inferredSlots.includes("kind") && <Badge variant="muted">inferido</Badge>}
                  </span>
                  <select
                    aria-label="Tipo de lançamento"
                    className="min-h-[44px] px-2 rounded-[8px] bg-surface border border-border-strong text-text text-[13px]"
                    value={effectiveKind}
                    disabled={busy}
                    onChange={(e) => onUpdateSlots({ latestKind: e.target.value as "release" | "tracks" })}
                  >
                    <option value="release">Último lançamento</option>
                    <option value="tracks">Últimas faixas</option>
                  </select>
                </label>
                {effectiveKind === "tracks" && (
                  <label className="grid gap-1 text-[11px] text-text-muted">
                    <span className="flex items-center gap-1.5">
                      Qtd.
                      {inferredSlots.includes("count") && <Badge variant="muted">inferido</Badge>}
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={25}
                      aria-label="Quantidade de faixas"
                      className="min-h-[44px] px-2.5 rounded-[8px] bg-surface border border-border-strong text-text text-[13px]"
                      value={countDraft}
                      onChange={(e) => setCountDraft(e.target.value)}
                      onBlur={() => {
                        const num = Math.max(1, Math.min(25, Number(countDraft) || 1));
                        if (num !== latestCount) onUpdateSlots({ latestCount: num, latestKind: "tracks" });
                      }}
                    />
                  </label>
                )}
              </div>
            )}
          </div>

          {editions.length > 1 && (
            <label className="grid gap-1 text-[11px] text-text-muted">
              <span>Edição</span>
              <select
                aria-label="Edição do álbum"
                className="min-h-[44px] px-2.5 rounded-[8px] bg-surface border border-border-strong text-text text-[13px]"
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
            </label>
          )}
        </div>

        {catalogNote && (
          <div className="flex items-center justify-between gap-2 rounded-[10px] border border-border bg-bg px-3 py-2 mb-3 text-[12px] text-text-muted">
            <span>{catalogNote}</span>
            {youtubeFallbackQuery && onYoutubeFallback && (
              <Button variant="secondary" className="shrink-0 text-[12px]" onClick={() => onYoutubeFallback(youtubeFallbackQuery)}>
                Buscar no YouTube
              </Button>
            )}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
          <div className="flex items-center gap-2">
            <Button variant="secondary" className="text-[12px]" onClick={onSelectAll} disabled={busy}>
              Selecionar tudo
            </Button>
            <Button variant="secondary" className="text-[12px]" onClick={onClearAll} disabled={busy}>
              Limpar
            </Button>
          </div>
          <span className="text-[12px] text-text-muted">
            {selectedTracks.length} de {plan.total_count} {plan.total_count === 1 ? "faixa" : "faixas"} · {selectedDurationMs > 0 ? `${totalMinutes} min` : "duração indefinida"}
          </span>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto border border-border rounded-[10px] bg-bg divide-y divide-border">
          {plan.tracks.map((tr: AlbumTrackItem) => {
            const checked = selectedSet.has(tr.position);
            return (
              <label
                key={`${tr.disc}-${tr.position}`}
                className="flex items-center gap-3 min-h-[44px] px-3 py-2 cursor-pointer hover:bg-surface-raised/60"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={busy}
                  onChange={(e) => onToggleTrack(tr.position, e.target.checked)}
                  className="w-4 h-4 accent-[#3DD6B0] shrink-0"
                />
                <span className="w-6 text-[12px] text-text-muted tabular-nums shrink-0">{tr.position}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-text truncate">{tr.title}</div>
                  <div className="text-[11px] text-text-muted truncate">
                    {tr.album_title ? `${tr.album_title} · ` : ""}
                    {tr.release_date ? formatPtBrDate(tr.release_date, tr.date_precision) : tr.artist}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {tr.in_library && <Badge variant="muted">Já na biblioteca</Badge>}
                  {tr.is_bonus && <Badge variant="warning">Faixa bônus</Badge>}
                  <span className="text-[12px] text-text-muted tabular-nums w-11 text-right">
                    {formatMs(tr.duration_ms)}
                  </span>
                </div>
              </label>
            );
          })}
        </div>

        <form
          className="flex items-center gap-2 mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            const cmd = selectionCommand.trim();
            if (!cmd) return;
            void onApplyTextEdit(cmd).then(() => setSelectionCommand(""));
          }}
        >
          <input
            aria-label="Ajustar seleção por texto"
            placeholder="Ex.: tira a 3 e a 7, só as 5 primeiras…"
            value={selectionCommand}
            onChange={(e) => setSelectionCommand(e.target.value)}
            className="flex-1 min-h-[44px] px-3 rounded-[10px] bg-bg border border-border-strong text-text text-[13px] placeholder:text-text-muted"
          />
          <Button variant="secondary" type="submit" disabled={busy || !selectionCommand.trim()}>
            Aplicar
          </Button>
        </form>

        <div className="flex items-center justify-between gap-2 mt-4 pt-3 border-t border-border">
          <small className="text-[11px] text-text-muted">Nenhum download inicia antes de confirmar.</small>
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              Cancelar
            </Button>
            <Button variant="primary" onClick={onConfirm} disabled={busy || selectedTracks.length === 0}>
              {busy ? "Enfileirando…" : "Confirmar"}
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
