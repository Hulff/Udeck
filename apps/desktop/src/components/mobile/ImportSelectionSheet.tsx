import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import type { SearchResult, Track } from "@udeck/contracts";
import { Check, Download, FileUp, Loader2, Search } from "lucide-react";
import { MobileSheet } from "./MobileSheet";
import {
  isFolderRecoveryCancelledError,
  isMusicFolderRequiredError,
} from "../../lib/musicFolderError";
import {
  matchUdeckTracksAgainstLibrary,
  parseUdeckSelection,
  type MatchedUdeckTrack,
  type UdeckSelection,
  type UdeckTrackEntry,
} from "../../utils/udeckSelection";

export interface ImportDownloadPayload {
  videoId: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
}

export interface ImportSelectionSheetProps {
  open: boolean;
  onClose: () => void;
  existingTracks: Track[];
  onSearchTrack?: (entry: UdeckTrackEntry) => Promise<SearchResult[]>;
  onStartDownload?: (payload: ImportDownloadPayload) => Promise<unknown>;
}

interface PendingSearchConfirmation {
  index: number;
  entry: UdeckTrackEntry;
  candidates: SearchResult[];
  selectedCandidateId: string;
}

function formatSec(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "";
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}:${rem.toString().padStart(2, "0")}`;
}

function pickBestCandidate(candidates: SearchResult[], targetDurationSec: number): string {
  if (candidates.length === 0) return "";
  if (targetDurationSec <= 0) return candidates[0].candidate_id || candidates[0].id;
  let best = candidates[0];
  let bestDiff = Math.abs((best.duration_sec ?? targetDurationSec) - targetDurationSec);
  for (const cand of candidates.slice(1)) {
    const diff = Math.abs((cand.duration_sec ?? targetDurationSec) - targetDurationSec);
    if (diff < bestDiff) {
      best = cand;
      bestDiff = diff;
    }
  }
  return best.candidate_id || best.id;
}

export function ImportSelectionSheet({
  open,
  onClose,
  existingTracks,
  onSearchTrack,
  onStartDownload,
}: ImportSelectionSheetProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selection, setSelection] = useState<UdeckSelection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [startedCount, setStartedCount] = useState(0);
  const [pendingConfirmations, setPendingConfirmations] = useState<PendingSearchConfirmation[]>([]);

  const matchedTracks: MatchedUdeckTrack[] = useMemo(() => {
    if (!selection) return [];
    return matchUdeckTracksAgainstLibrary(selection.tracks, existingTracks);
  }, [selection, existingTracks]);

  useEffect(() => {
    if (!open) {
      setSelection(null);
      setError(null);
      setSelectedIndices(new Set());
      setBusy(false);
      setStartedCount(0);
      setPendingConfirmations([]);
    }
  }, [open]);

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);
    setPendingConfirmations([]);
    setStartedCount(0);

    try {
      const text = await file.text();
      const parsed = parseUdeckSelection(text);
      const matched = matchUdeckTracksAgainstLibrary(parsed.tracks, existingTracks);
      setSelection(parsed);
      setSelectedIndices(
        new Set(matched.filter((m) => !m.alreadyInLibrary).map((m) => m.index)),
      );
    } catch (err) {
      setSelection(null);
      setSelectedIndices(new Set());
      setError(err instanceof Error ? err.message : "Não foi possível ler o arquivo .udeck.");
    }
  };

  const toggleIndex = (index: number) => {
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  const handleDownloadSelected = async () => {
    if (!selection || !onStartDownload) return;
    const chosen = matchedTracks.filter((m) => selectedIndices.has(m.index));
    if (chosen.length === 0) return;

    setBusy(true);
    setError(null);
    const needSearch: MatchedUdeckTrack[] = [];
    let queued = 0;

    try {
      for (const item of chosen) {
        if (item.entry.videoId) {
          try {
            await onStartDownload({
              videoId: item.entry.videoId,
              title: item.entry.title,
              artist: item.entry.artist,
              album: item.entry.album,
              durationSec: item.entry.durationSec,
            });
            queued += 1;
          } catch (itemErr) {
            if (isMusicFolderRequiredError(itemErr) || isFolderRecoveryCancelledError(itemErr)) {
              throw itemErr;
            }
            needSearch.push(item);
          }
        } else {
          needSearch.push(item);
        }
      }
      setStartedCount((prev) => prev + queued);

      if (needSearch.length > 0 && onSearchTrack) {
        const confirmations: PendingSearchConfirmation[] = [];
        for (const item of needSearch) {
          const candidates = await onSearchTrack(item.entry);
          if (candidates.length > 0) {
            confirmations.push({
              index: item.index,
              entry: item.entry,
              candidates,
              selectedCandidateId: pickBestCandidate(candidates, item.entry.durationSec),
            });
          }
        }
        setPendingConfirmations(confirmations);
      } else if (queued > 0 && needSearch.length === 0) {
        onClose();
      }
    } catch (err) {
      if (!isFolderRecoveryCancelledError(err)) {
        setError(err instanceof Error ? err.message : "Erro ao iniciar downloads.");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmFallback = async (item: PendingSearchConfirmation) => {
    if (!onStartDownload || !item.selectedCandidateId) return;
    setBusy(true);
    try {
      await onStartDownload({
        videoId: item.selectedCandidateId,
        title: item.entry.title,
        artist: item.entry.artist,
        album: item.entry.album,
        durationSec: item.entry.durationSec,
      });
      setStartedCount((prev) => prev + 1);
      setPendingConfirmations((prev) => prev.filter((p) => p.index !== item.index));
    } catch (err) {
      if (!isFolderRecoveryCancelledError(err)) {
        setError(err instanceof Error ? err.message : "Erro ao confirmar download.");
      }
    } finally {
      setBusy(false);
    }
  };

  const duplicateCount = matchedTracks.filter((m) => m.alreadyInLibrary).length;

  return (
    <MobileSheet
      open={open}
      onClose={onClose}
      title="Importar seleção .udeck"
      subtitle="Escolha um arquivo .udeck para baixar faixas faltantes"
      testId="import-selection-sheet"
    >
      <div className="flex flex-col gap-3 pb-4">
        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".udeck,.json"
            aria-label="Selecionar arquivo .udeck"
            onChange={(e) => void handleFileChange(e)}
            className="sr-only"
          />
          <button
            type="button"
            className="secondary-button inline-flex min-h-[44px] w-full items-center justify-center gap-2 px-4 text-[13px] font-medium"
            onClick={() => fileInputRef.current?.click()}
          >
            <FileUp size={16} aria-hidden="true" />
            <span>{selection ? "Trocar arquivo .udeck" : "Escolher arquivo .udeck"}</span>
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-[10px] border border-danger/40 bg-danger/10 px-3 py-2 text-[12.5px] text-danger"
          >
            {error}
          </div>
        )}

        {startedCount > 0 && (
          <div className="rounded-[10px] border border-accent/40 bg-accent/10 px-3 py-2 text-[12.5px] text-text">
            {startedCount} {startedCount === 1 ? "download enfileirado" : "downloads enfileirados"}.
          </div>
        )}

        {selection && (
          <>
            <div className="flex items-center justify-between text-[12.5px] text-text-muted">
              <strong className="text-text">{selection.name || "Seleção importada"}</strong>
              <span>
                {matchedTracks.length} faixas · {duplicateCount} já na biblioteca
              </span>
            </div>

            <div className="flex max-h-[42vh] flex-col gap-1.5 overflow-y-auto pr-1">
              {matchedTracks.map((item) => {
                const checked = selectedIndices.has(item.index);
                return (
                  <label
                    key={`${item.index}-${item.entry.title}`}
                    className="flex min-h-[48px] cursor-pointer items-center justify-between gap-2.5 rounded-[10px] border border-border bg-surface px-3 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        aria-label={`Selecionar ${item.entry.title}`}
                        onChange={() => toggleIndex(item.index)}
                        className="h-4 w-4 shrink-0 accent-accent"
                      />
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-text">
                          {item.entry.title}
                        </div>
                        <div className="truncate text-[11.5px] text-text-muted">
                          {item.entry.artist || "Artista desconhecido"}
                          {item.entry.album ? ` · ${item.entry.album}` : ""}
                          {item.entry.durationSec > 0 ? ` · ${formatSec(item.entry.durationSec)}` : ""}
                        </div>
                      </div>
                    </div>
                    {item.alreadyInLibrary ? (
                      <span className="shrink-0 rounded-full bg-surface-raised px-2 py-0.5 text-[11px] font-medium text-text-muted">
                        Já na biblioteca
                      </span>
                    ) : !item.entry.videoId ? (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[11px] text-text-muted">
                        <Search size={11} aria-hidden="true" />
                        <span>Buscar</span>
                      </span>
                    ) : null}
                  </label>
                );
              })}
            </div>

            {pendingConfirmations.length > 0 && (
              <div className="flex flex-col gap-2 rounded-[12px] border border-border bg-surface-raised p-3">
                <strong className="text-[12.5px] text-text">
                  Confirmar correspondência por busca
                </strong>
                {pendingConfirmations.map((item) => {
                  const chosen =
                    item.candidates.find(
                      (c) => (c.candidate_id || c.id) === item.selectedCandidateId,
                    ) ?? item.candidates[0];
                  return (
                    <div
                      key={`confirm-${item.index}`}
                      className="flex items-center justify-between gap-2 rounded-[8px] border border-border bg-surface px-2.5 py-2"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[12.5px] font-medium text-text">
                          {chosen.title}
                        </div>
                        <div className="truncate text-[11px] text-text-muted">
                          {chosen.channel}
                          {chosen.duration_sec ? ` · ${formatSec(chosen.duration_sec)}` : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleConfirmFallback(item)}
                        className="primary-button inline-flex min-h-[36px] shrink-0 items-center gap-1 px-3 text-[12px]"
                      >
                        <Check size={14} aria-hidden="true" />
                        <span>Confirmar</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              disabled={busy || selectedIndices.size === 0}
              onClick={() => void handleDownloadSelected()}
              className="primary-button inline-flex min-h-[44px] w-full items-center justify-center gap-2 px-4 text-[13px] font-semibold"
            >
              {busy ? (
                <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              ) : (
                <Download size={16} aria-hidden="true" />
              )}
              <span>Baixar selecionadas ({selectedIndices.size})</span>
            </button>
          </>
        )}
      </div>
    </MobileSheet>
  );
}
