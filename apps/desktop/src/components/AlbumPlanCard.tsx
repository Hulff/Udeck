import { useEffect, useState } from "react";
import { Check, ChevronDown, ChevronUp, Disc3, Filter, Music2, ShieldCheck, Sparkles, X } from "lucide-react";
import type { AlbumEdition, AlbumPlanResponse, AlbumTrackItem, ArtistCandidate } from "@udeck/contracts";
import { acquireOverlay, releaseOverlay } from "../lib/overlayState";
import { useIsMobile } from "../hooks/useIsMobile";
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
  candidateOverrides?: Record<number, string>;
  embedCover?: boolean;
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
  onPickSource?: (position: number, sourceId: string) => void;
  onToggleEmbedCover?: (embed: boolean) => void;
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

type PlanTrack = AlbumPlanResponse["tracks"][number];

type RichEdition = AlbumEdition & {
  is_standard?: boolean;
  track_count?: number;
};

function formatEditionOptionLabel(ed: RichEdition, index: number, hasExplicitStandard: boolean): string {
  const isStandard = hasExplicitStandard ? Boolean(ed.is_standard) : index === 0;
  const baseLabel = (ed.edition_label || ed.title || "Edição").trim();
  const parts: string[] = [];
  if (isStandard && !/padr[aã]o|standard/i.test(baseLabel)) {
    parts.push("Padrão");
  }
  if (typeof ed.track_count === "number" && ed.track_count > 0) {
    parts.push(`${ed.track_count} ${ed.track_count === 1 ? "faixa" : "faixas"}`);
  }
  const datePart = ed.date ? formatPtBrDate(ed.date) : ed.year ? String(ed.year) : "";
  if (datePart) parts.push(datePart);
  if (ed.country) parts.push(ed.country);
  if (ed.disambiguation) parts.push(ed.disambiguation);
  return parts.length > 0 ? `${baseLabel} · ${parts.join(" · ")}` : baseLabel;
}

function sourceStatus(track: PlanTrack, overridden: boolean): { label: string; tone: "ok" | "warn" | "bad" } {
  if (overridden) return { label: "Fonte escolhida", tone: "ok" };
  if (track.match_status === "error") return { label: "Falha na busca", tone: "bad" };
  if (track.match_status === "low_confidence") return { label: "Pendente · baixa confiança", tone: "warn" };
  if (track.selected_source) return { label: "Fonte OK", tone: "ok" };
  return { label: "Sem fonte", tone: "bad" };
}

const TONE_CLASS: Record<"ok" | "warn" | "bad", string> = {
  ok: "border-accent/40 bg-accent/10 text-accent",
  warn: "border-warning/50 bg-warning/10 text-warning",
  bad: "border-border-strong bg-surface-raised text-text-muted",
};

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
  onPickSource,
  onToggleEmbedCover,
  onConfirm,
  onClose,
}: AlbumPlanCardProps) {
  const { plan, editions, inferredSlots, proposalSource, selectedPositions, artistInfo, latestKind, latestCount, catalogNote, youtubeFallbackQuery } = state;
  const overrides = state.candidateOverrides ?? {};
  const embedCover = state.embedCover ?? true;
  const isMobile = useIsMobile();
  const effectiveKind = latestKind ?? "release";
  const [artistDraft, setArtistDraft] = useState(plan.artist);
  const [albumDraft, setAlbumDraft] = useState(plan.title);
  const [countDraft, setCountDraft] = useState(String(effectiveKind === "tracks" ? (latestCount ?? 5) : 5));
  const [selectionCommand, setSelectionCommand] = useState("");
  const [coverFailed, setCoverFailed] = useState(false);
  const [metaOpen, setMetaOpen] = useState(!isMobile);
  const [filterOpen, setFilterOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [pickerPosition, setPickerPosition] = useState<number | null>(null);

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
    setPickerPosition(null);
  }, [plan.plan_id, plan.artist, plan.title, plan.release_id, effectiveKind, latestCount]);

  const selectedSet = new Set(selectedPositions);
  const selectedTracks = plan.tracks.filter((t) => selectedSet.has(t.position));
  const totalTrackCount = plan.tracks.length;
  const missingTracks = plan.tracks.filter((t) => !t.in_library);
  const libraryTracks = plan.tracks.filter((t) => t.in_library);
  const albumComplete = totalTrackCount > 0 && missingTracks.length === 0;
  const hasLibraryGroup = libraryTracks.length > 0 && missingTracks.length > 0;
  const failedPositions = plan.tracks
    .filter((t) => t.match_status === "error" || t.match_status === "not_found")
    .map((t) => t.position);
  const selectedDurationMs = selectedTracks.reduce((sum, t) => sum + (t.duration_ms ?? 0), 0);
  const totalMinutes = Math.max(1, Math.round(selectedDurationMs / 60000));
  const withoutSource = selectedTracks.filter((t) => !overrides[t.position] && !t.selected_source).length;
  const coverUrl = plan.release_id && !coverFailed ? `https://coverartarchive.org/release/${encodeURIComponent(plan.release_id)}/front-250` : null;
  const artistMeta = [artistInfo?.country, artistInfo?.begin_year ? String(artistInfo.begin_year) : null, artistInfo?.disambiguation].filter(Boolean).join(" · ");
  const headerDateText = (() => {
    const firstDate = plan.tracks[0]?.release_date;
    if (firstDate && plan.tracks.every((t) => !t.release_date || t.release_date === firstDate)) {
      return formatPtBrDate(firstDate, plan.tracks[0]?.date_precision);
    }
    return plan.year ? String(plan.year) : "";
  })();
  const currentEdition = editions.find((ed) => ed.release_id === plan.release_id);
  const richEditions = editions as RichEdition[];
  const hasExplicitStandard = richEditions.some((ed) => ed.is_standard === true);

  function renderRow(tr: PlanTrack) {
    const checked = selectedSet.has(tr.position);
    const overridden = Boolean(overrides[tr.position]);
    const status = sourceStatus(tr, overridden);
    const alternatives = tr.alternatives ?? [];
    const pickerOpen = pickerPosition === tr.position;
    const currentSourceId = overrides[tr.position] ?? tr.selected_source?.source_id ?? null;
    const pickable = [
      ...(tr.selected_source ? [tr.selected_source] : []),
      ...alternatives,
    ];
    return (
      <div key={`${tr.disc}-${tr.position}`} className="min-w-0">
        <label
          className={`plan-track min-h-[58px]${tr.in_library ? " in-lib" : ""}${checked ? " checked" : ""}`}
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
            <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-text-muted">
              <span className="truncate">
                {tr.album_title ? `${tr.album_title} · ` : ""}
                {tr.release_date ? formatPtBrDate(tr.release_date, tr.date_precision) : tr.artist}
              </span>
              {tr.in_library && (
                <span className="lib-tag shrink-0">
                  <Check size={11} aria-hidden="true" />
                  <span>Na biblioteca</span>
                </span>
              )}
              {tr.is_bonus && <Badge variant="warning">Faixa bônus</Badge>}
            </div>
            {!tr.in_library && (
              <button
                type="button"
                data-testid={`source-status-${tr.position}`}
                aria-expanded={pickerOpen}
                aria-label={`Fonte da faixa ${tr.position}: ${status.label}`}
                title={tr.search_error ?? undefined}
                disabled={busy}
                className={`mt-1 inline-flex min-h-[28px] max-w-full items-center gap-1 rounded-full border px-2 text-[11px] font-medium ${TONE_CLASS[status.tone]}`}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setPickerPosition(pickerOpen ? null : tr.position);
                }}
              >
                <span className="truncate">{status.label}</span>
                {pickerOpen ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
              </button>
            )}
          </div>
          <span className="text-[12px] text-text-muted tabular-nums text-right">{formatMs(tr.duration_ms)}</span>
        </label>
        {pickerOpen && (
          <div
            data-testid={`source-picker-${tr.position}`}
            className="mx-3 mb-2 grid gap-1 rounded-[12px] border border-border bg-bg p-2"
          >
            {pickable.length === 0 ? (
              <p className="m-0 px-1 py-2 text-[12px] text-text-muted">Nenhuma alternativa encontrada para esta faixa.</p>
            ) : (
              pickable.map((src) => {
                const isCurrent = src.source_id === currentSourceId;
                return (
                  <button
                    key={src.source_id}
                    type="button"
                    disabled={busy}
                    className={`flex min-h-[44px] w-full min-w-0 items-center gap-2 rounded-[10px] border px-2.5 text-left ${
                      isCurrent ? "border-accent/50 bg-accent/10" : "border-border bg-surface"
                    }`}
                    onClick={() => {
                      onPickSource?.(tr.position, src.source_id);
                      setPickerPosition(null);
                    }}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-medium text-text">{src.title}</span>
                      <span className="block truncate text-[11px] text-text-muted">{src.artist || "Canal desconhecido"}</span>
                    </span>
                    <span className="shrink-0 text-[11.5px] tabular-nums text-text-muted">{formatMs(src.duration_ms)}</span>
                    {isCurrent && <Check size={14} className="shrink-0 text-accent" aria-hidden="true" />}
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>
    );
  }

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
        className={`plan-modal flex flex-col text-text overflow-hidden ${
          isMobile ? "w-full max-h-[calc(100dvh-18px)] mt-auto rounded-t-[22px]" : "w-[min(660px,100%)] max-h-[90vh]"
        }`}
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

        <div className="min-h-0 flex-1 overflow-y-auto">
          {richEditions.length > 1 && (
            <div className="mx-3 mt-2.5 flex flex-col gap-1 rounded-[12px] border border-border bg-surface px-3 py-2">
              <label
                htmlFor="album-plan-edition-select"
                className="flex items-center justify-between gap-2 text-[11.5px] font-medium text-text-muted"
              >
                <span>Edição do álbum</span>
                {(plan as AlbumPlanResponse & { fallback_edition_used?: boolean }).fallback_edition_used && (
                  <Badge variant="warning">Edição alternativa</Badge>
                )}
              </label>
              <select
                id="album-plan-edition-select"
                aria-label="Edição do álbum"
                className="glass-control min-h-[40px] w-full min-w-0"
                value={plan.release_id ?? ""}
                disabled={busy}
                onChange={(e) => onChangeEdition(e.target.value)}
              >
                {richEditions.map((ed, idx) => (
                  <option key={ed.release_id} value={ed.release_id}>
                    {formatEditionOptionLabel(ed, idx, hasExplicitStandard)}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="meta-strip">
            <button
              type="button"
              className="flex min-h-[48px] w-full items-center justify-between gap-2 text-left text-[12.5px]"
              aria-expanded={metaOpen}
              onClick={() => setMetaOpen((open) => !open)}
            >
              <span className="flex min-w-0 items-center gap-2 text-text-muted">
                <Disc3 size={15} aria-hidden="true" />
                <span className="truncate">
                  <strong className="font-semibold text-text">Metadados &amp; Edição</strong>
                  {currentEdition ? ` · ${currentEdition.edition_label}` : ""}
                </span>
                {proposalSource === "llm" && <Badge variant="muted">modelo local</Badge>}
              </span>
              {metaOpen ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
            </button>
            {metaOpen && (
              <div className="grid gap-2.5 pb-3">
                {artistMeta && <span className="text-[11px] text-text-muted">{artistMeta}</span>}
                <div className="meta-grid grid-cols-1">
                  <div className="meta-field min-w-0">
                    <label htmlFor="album-plan-artist-input">
                      <span>Artista</span>
                      {inferredSlots.includes("artist") && <Badge variant="muted">inferido</Badge>}
                    </label>
                    <input
                      id="album-plan-artist-input"
                      aria-label="Artista interpretado"
                      className="glass-control min-w-0"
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
                    <div className="meta-field min-w-0">
                      <label htmlFor="album-plan-album-input">
                        <span>Álbum</span>
                      </label>
                      <input
                        id="album-plan-album-input"
                        aria-label="Álbum interpretado"
                        className="glass-control min-w-0"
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
                      <div className="meta-field min-w-0">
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
                        <div className="meta-field min-w-0">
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
                </div>
                {state.mode === "album" && (
                  <label className="relative flex min-h-[46px] cursor-pointer items-center gap-2.5 rounded-[11px] border border-border px-3 text-[13px]">
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={embedCover}
                      disabled={busy}
                      onChange={(e) => onToggleEmbedCover?.(e.target.checked)}
                    />
                    <span className="plan-cb" aria-hidden="true">
                      {embedCover && <Check size={12} strokeWidth={3} />}
                    </span>
                    <span>Embutir capa nos arquivos baixados</span>
                  </label>
                )}
              </div>
            )}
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

          {albumComplete && (
            <div
              data-testid="album-complete-banner"
              className="mx-5 mt-3 flex items-center gap-2 rounded-[12px] border border-accent/40 bg-accent/10 px-3 py-2.5 text-[12.5px] text-accent"
            >
              <Check size={15} aria-hidden="true" />
              <span>Álbum já completo na biblioteca. Nenhuma faixa marcada.</span>
            </div>
          )}

          <div className="tracks-toolbar">
            <div className="flex items-center gap-1.5 flex-wrap">
              {onSelectMissing && hasLibraryGroup && (
                <button type="button" className="mini-chip glass-control min-h-[44px]" onClick={onSelectMissing} disabled={busy}>
                  Só faltantes ({missingTracks.length})
                </button>
              )}
              <button type="button" className="mini-chip glass-control min-h-[44px]" onClick={onSelectAll} disabled={busy}>
                Todas
              </button>
              <button type="button" className="mini-chip glass-control min-h-[44px]" onClick={onClearAll} disabled={busy}>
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
              <button
                type="button"
                aria-pressed={filterOpen}
                className={`mini-chip glass-control min-h-[44px] inline-flex items-center gap-1 ${filterOpen ? "border-accent text-accent" : ""}`}
                onClick={() => setFilterOpen((open) => !open)}
              >
                <Filter size={13} aria-hidden="true" /> Filtro
              </button>
            </div>
          </div>

          {filterOpen && (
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
                  placeholder="Ex.: tira a 6, só as 5 primeiras, faltantes…"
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
          )}

          <div className="tracks-scroll grid gap-2 px-3 pb-3">
            {hasLibraryGroup ? (
              <>
                <div className="overflow-hidden rounded-[14px] border border-border bg-surface">
                  <div className="flex min-h-[44px] items-center justify-between px-3 text-[12px] font-semibold text-accent">
                    <span>Para baixar ({missingTracks.length})</span>
                    <span className="tabular-nums">
                      {missingTracks.filter((t) => selectedSet.has(t.position)).length}/{missingTracks.length}
                    </span>
                  </div>
                  {missingTracks.map(renderRow)}
                </div>
                <div className="overflow-hidden rounded-[14px] border border-border bg-surface">
                  <button
                    type="button"
                    aria-expanded={libraryOpen}
                    className="flex min-h-[44px] w-full items-center justify-between px-3 text-[12px] font-semibold text-text-muted"
                    onClick={() => setLibraryOpen((open) => !open)}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Check size={14} aria-hidden="true" /> Já na biblioteca ({libraryTracks.length})
                    </span>
                    {libraryOpen ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
                  </button>
                  {libraryOpen && libraryTracks.map(renderRow)}
                </div>
              </>
            ) : (
              <div className="overflow-hidden rounded-[14px] border border-border bg-surface">
                {plan.tracks.map((tr: AlbumTrackItem) => renderRow(tr as PlanTrack))}
              </div>
            )}
          </div>
        </div>

        <div className="plan-footer">
          <div className="flex min-w-0 flex-col">
            <small className="inline-flex items-center gap-1 text-[12px] text-text-muted">
              <ShieldCheck size={13} aria-hidden="true" /> Nada inicia antes de confirmar
            </small>
            <small className="text-[11.5px] text-text-muted tabular-nums" data-testid="plan-footer-summary">
              {selectedTracks.length} de {totalTrackCount} {totalTrackCount === 1 ? "faixa" : "faixas"} · {selectedDurationMs > 0 ? `${totalMinutes} min` : "duração indefinida"}
              {withoutSource > 0 ? ` · ${withoutSource} sem fonte serão ignoradas` : ""}
            </small>
          </div>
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
                  ? `Baixar ${selectedTracks.length} ${selectedTracks.length === 1 ? "faixa" : "faixas"}`
                  : "Selecione ao menos 1 faixa"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
