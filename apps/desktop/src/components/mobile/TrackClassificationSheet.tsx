import { useEffect, useMemo, useState } from "react";
import type { Track, TrackTagsPatch } from "@udeck/contracts";
import { Plus, Tag, X } from "lucide-react";
import { MobileSheet } from "./MobileSheet";

function dedupeSuggestions(items: string[] | undefined): string[] {
  if (!items || items.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export interface TrackClassificationSheetProps {
  track: Track | null;
  existingGenres?: string[];
  existingLabels?: string[];
  onClose: () => void;
  onSave: (trackId: string, patch: TrackTagsPatch) => Promise<void>;
}

export function TrackClassificationSheet({
  track,
  existingGenres,
  existingLabels,
  onClose,
  onSave,
}: TrackClassificationSheetProps) {
  const [genre, setGenre] = useState("");
  const [labels, setLabels] = useState<string[]>([]);
  const [labelInput, setLabelInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const genreSuggestions = useMemo(() => {
    const currentKey = genre.trim().toLowerCase();
    return dedupeSuggestions(existingGenres).filter((g) => g.toLowerCase() !== currentKey);
  }, [existingGenres, genre]);

  const labelSuggestions = useMemo(() => {
    const selected = new Set(labels.map((l) => l.trim().toLowerCase()));
    return dedupeSuggestions(existingLabels).filter((l) => !selected.has(l.toLowerCase()));
  }, [existingLabels, labels]);

  useEffect(() => {
    if (!track) return;
    setGenre(track.genre ?? "");
    setLabels([...(track.labels ?? [])]);
    setLabelInput("");
    setSaving(false);
    setError(null);
  }, [track?.id]);

  const addLabel = (value?: string) => {
    const clean = (value ?? labelInput).trim();
    if (!clean) return;
    if (!labels.some((l) => l.toLowerCase() === clean.toLowerCase())) {
      setLabels((cur) => [...cur, clean]);
    }
    if (value === undefined) setLabelInput("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!track || saving) return;
    const pending = labelInput.trim();
    const finalLabels =
      pending && !labels.some((l) => l.toLowerCase() === pending.toLowerCase())
        ? [...labels, pending]
        : labels;
    setSaving(true);
    setError(null);
    try {
      await onSave(track.id, {
        genre: genre.trim(),
        labels: finalLabels,
      });
      if (pending) {
        setLabels(finalLabels);
        setLabelInput("");
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível salvar.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <MobileSheet
      open={track !== null}
      onClose={() => {
        if (!saving) onClose();
      }}
      title="Classificação e etiquetas"
      testId="track-classification-sheet"
    >
      {track && (
        <form className="flex flex-col gap-3 px-4 pt-2 pb-6" onSubmit={(e) => void handleSubmit(e)}>
          <div className="min-w-0">
            <p className="m-0 truncate text-[13px] font-semibold text-text">{track.title}</p>
            <p className="m-0 truncate text-[12px] text-text-muted">{track.artist || "Artista desconhecido"}</p>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="track-class-genre" className="text-[11.5px] font-medium text-text-muted">
              Gênero
            </label>
            <input
              id="track-class-genre"
              aria-label="Gênero"
              value={genre}
              onChange={(e) => setGenre(e.target.value)}
              placeholder="Ex.: Rock, Indie, Eletrônica"
              className="min-h-[44px] w-full rounded-[10px] border border-border-strong bg-bg px-3 text-[13px] text-text outline-none focus:border-accent"
            />
            {genreSuggestions.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1" aria-label="Sugestões de gênero">
                {genreSuggestions.slice(0, 12).map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    data-testid={`genre-suggestion-${suggestion.toLowerCase().replace(/\s+/g, "-")}`}
                    onClick={() => setGenre(suggestion)}
                    className="inline-flex min-h-[32px] items-center rounded-full border border-border-strong bg-surface-raised px-2.5 text-[12px] text-text hover:border-accent hover:text-accent"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="track-class-label-in" className="text-[11.5px] font-medium text-text-muted">
              Etiquetas (só biblioteca)
            </label>
            <div className="flex items-center gap-2">
              <input
                id="track-class-label-in"
                aria-label="Nova etiqueta"
                value={labelInput}
                onChange={(e) => setLabelInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addLabel();
                  }
                }}
                placeholder="Adicionar etiqueta…"
                className="min-h-[44px] min-w-0 flex-1 rounded-[10px] border border-border bg-bg px-3 text-[13px] text-text outline-none focus:border-accent"
              />
              <button
                type="button"
                aria-label="Adicionar etiqueta"
                onClick={() => addLabel()}
                className="inline-grid h-[44px] w-[44px] shrink-0 place-items-center rounded-[10px] border border-border-strong bg-surface-raised text-text hover:border-accent"
              >
                <Plus size={16} aria-hidden="true" />
              </button>
            </div>
            {labelSuggestions.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1" aria-label="Sugestões de etiquetas">
                {labelSuggestions.slice(0, 16).map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    data-testid={`label-suggestion-${suggestion.toLowerCase().replace(/\s+/g, "-")}`}
                    onClick={() => addLabel(suggestion)}
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-full border border-border-strong bg-surface-raised px-2.5 text-[12px] text-text hover:border-accent hover:text-accent"
                  >
                    <Plus size={11} aria-hidden="true" />
                    <span>{suggestion}</span>
                  </button>
                ))}
              </div>
            )}
            {labels.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {labels.map((lbl) => (
                  <span
                    key={lbl}
                    className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-border bg-bg px-2.5 text-[12px] text-text"
                  >
                    <Tag size={11} className="text-accent" aria-hidden="true" />
                    <span>{lbl}</span>
                    <button
                      type="button"
                      aria-label={`Remover etiqueta ${lbl}`}
                      onClick={() => setLabels((cur) => cur.filter((x) => x !== lbl))}
                      className="ml-0.5 text-text-muted hover:text-text"
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {error && <p className="m-0 text-[12px] text-red-400">{error}</p>}

          <div className="flex gap-2 pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-border bg-surface px-4 text-[13px] text-text"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-[10px] bg-accent px-4 text-[13px] font-semibold text-on-accent disabled:opacity-50"
            >
              {saving ? "Salvando…" : "Salvar classificação"}
            </button>
          </div>
        </form>
      )}
    </MobileSheet>
  );
}
