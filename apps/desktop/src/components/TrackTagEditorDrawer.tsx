import { useEffect, useMemo, useState } from "react";
import {
  normalizeLabelsList,
  validateTrackTagsPatch,
  type BulkEditPlan,
  type MetadataSuggestField,
  type Track,
  type TrackTagsPatch,
} from "@udeck/contracts";
import { ImagePlus, Plus, X } from "lucide-react";

interface TrackTagEditorDrawerProps {
  tracks: Track[];
  suggestMetadata: (field: MetadataSuggestField, query: string) => Promise<string[]>;
  onClose: () => void;
  onSaveSingle: (trackId: string, patch: TrackTagsPatch) => Promise<void>;
  onRequestBulkConfirm: (plan: BulkEditPlan, tracks: Track[]) => void;
}

function resolveSharedValue<T>(items: Track[], getter: (t: Track) => T): { mixed: boolean; value: T | undefined } {
  if (items.length === 0) return { mixed: false, value: undefined };
  const first = getter(items[0]);
  const allSame = items.every((t) => getter(t) === first);
  return allSame ? { mixed: false, value: first } : { mixed: true, value: undefined };
}

export function TrackTagEditorDrawer({
  tracks,
  suggestMetadata,
  onClose,
  onSaveSingle,
  onRequestBulkConfirm,
}: TrackTagEditorDrawerProps) {
  const isBulk = tracks.length > 1;
  const single = tracks[0];

  const sharedTitle = useMemo(() => resolveSharedValue(tracks, (t) => t.title), [tracks]);
  const sharedArtist = useMemo(() => resolveSharedValue(tracks, (t) => t.artist), [tracks]);
  const sharedAlbumArtist = useMemo(
    () => resolveSharedValue(tracks, (t) => t.albumArtist ?? t.album_artist ?? ""),
    [tracks]
  );
  const sharedAlbum = useMemo(() => resolveSharedValue(tracks, (t) => t.album), [tracks]);
  const sharedYear = useMemo(() => resolveSharedValue(tracks, (t) => t.year ?? null), [tracks]);
  const sharedTrackNum = useMemo(
    () => resolveSharedValue(tracks, (t) => t.trackNumber ?? t.track_number ?? null),
    [tracks]
  );
  const sharedGenre = useMemo(() => resolveSharedValue(tracks, (t) => t.genre ?? ""), [tracks]);

  const [title, setTitle] = useState<string>(() => (sharedTitle.mixed ? "" : sharedTitle.value ?? ""));
  const [artist, setArtist] = useState<string>(() => (sharedArtist.mixed ? "" : sharedArtist.value ?? ""));
  const [albumArtist, setAlbumArtist] = useState<string>(() =>
    sharedAlbumArtist.mixed ? "" : sharedAlbumArtist.value ?? ""
  );
  const [album, setAlbum] = useState<string>(() => (sharedAlbum.mixed ? "" : sharedAlbum.value ?? ""));
  const [yearText, setYearText] = useState<string>(() =>
    sharedYear.mixed || sharedYear.value === null || sharedYear.value === undefined ? "" : String(sharedYear.value)
  );
  const [trackNumText, setTrackNumText] = useState<string>(() =>
    sharedTrackNum.mixed || sharedTrackNum.value === null || sharedTrackNum.value === undefined
      ? ""
      : String(sharedTrackNum.value)
  );
  const [genre, setGenre] = useState<string>(() => (sharedGenre.mixed ? "" : sharedGenre.value ?? ""));
  const [labels, setLabels] = useState<string[]>(() => (isBulk ? [] : [...(single?.labels ?? [])]));
  const [addLabels, setAddLabels] = useState<string[]>([]);
  const [labelDraft, setLabelDraft] = useState<string>("");
  const [coverRef, setCoverRef] = useState<string | null>(null);
  const [dirtyFields, setDirtyFields] = useState<Set<string>>(() => new Set());
  const [errors, setErrors] = useState<Partial<Record<keyof TrackTagsPatch, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [artistSuggestions, setArtistSuggestions] = useState<string[]>([]);
  const [albumSuggestions, setAlbumSuggestions] = useState<string[]>([]);
  const [genreSuggestions, setGenreSuggestions] = useState<string[]>([]);
  const [labelSuggestions, setLabelSuggestions] = useState<string[]>([]);

  useEffect(() => {
    void suggestMetadata("artist", artist).then(setArtistSuggestions).catch(() => undefined);
  }, [artist, suggestMetadata]);

  useEffect(() => {
    void suggestMetadata("album", album).then(setAlbumSuggestions).catch(() => undefined);
  }, [album, suggestMetadata]);

  useEffect(() => {
    void suggestMetadata("genre", genre).then(setGenreSuggestions).catch(() => undefined);
  }, [genre, suggestMetadata]);

  useEffect(() => {
    void suggestMetadata("label", labelDraft).then(setLabelSuggestions).catch(() => undefined);
  }, [labelDraft, suggestMetadata]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const markDirty = (field: string) => {
    setDirtyFields((prev) => {
      if (prev.has(field)) return prev;
      const next = new Set(prev);
      next.add(field);
      return next;
    });
  };

  const handleAddLabel = () => {
    const clean = labelDraft.trim();
    if (!clean) return;
    if (isBulk) {
      setAddLabels((prev) => normalizeLabelsList([...prev, clean]));
    } else {
      setLabels((prev) => normalizeLabelsList([...prev, clean]));
    }
    setLabelDraft("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    const parsedYear = yearText.trim() === "" ? null : Number(yearText.trim());
    const parsedTrackNum = trackNumText.trim() === "" ? null : Number(trackNumText.trim());

    const localErrors: Partial<Record<keyof TrackTagsPatch, string>> = {};
    if (yearText.trim() !== "" && (!Number.isInteger(parsedYear) || Number.isNaN(parsedYear))) {
      localErrors.year = "Ano inválido.";
    }
    if (trackNumText.trim() !== "" && (!Number.isInteger(parsedTrackNum) || Number.isNaN(parsedTrackNum))) {
      localErrors.trackNumber = "Número da faixa inválido.";
    }

    const patch: TrackTagsPatch = {};
    if (!isBulk || dirtyFields.has("title")) patch.title = title;
    if (!isBulk || dirtyFields.has("artist")) patch.artist = artist;
    if (!isBulk || dirtyFields.has("albumArtist")) patch.albumArtist = albumArtist;
    if (!isBulk || dirtyFields.has("album")) patch.album = album;
    if (!isBulk || dirtyFields.has("year")) patch.year = parsedYear;
    if (!isBulk || dirtyFields.has("trackNumber")) patch.trackNumber = parsedTrackNum;
    if (!isBulk || dirtyFields.has("genre")) patch.genre = genre;
    if (coverRef !== null) patch.coverRef = coverRef;
    if (!isBulk) patch.labels = labels;

    const validation = validateTrackTagsPatch(patch);
    const mergedErrors = { ...validation.errors, ...localErrors };
    if (Object.keys(mergedErrors).length > 0) {
      setErrors(mergedErrors);
      return;
    }
    setErrors({});

    if (isBulk) {
      onRequestBulkConfirm(
        {
          trackIds: tracks.map((t) => t.id),
          patch,
          ...(addLabels.length > 0 ? { addLabels } : {}),
        },
        tracks
      );
      return;
    }

    setSaving(true);
    try {
      await onSaveSingle(single.id, patch);
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Não foi possível salvar as tags.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside
        className="tag-editor-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={isBulk ? `Editar ${tracks.length} faixas` : "Editar tags"}
      >
        <header className="popover-header">
          <div>
            <strong>{isBulk ? `Editar ${tracks.length} faixas` : "Editar tags"}</strong>
            {!isBulk && single && (
              <p className="text-[11px] text-text-muted m-0 truncate">{single.path}</p>
            )}
          </div>
          <button type="button" className="icon-button popover-close-btn" aria-label="Fechar editor" onClick={onClose}>
            <X size={18} />
          </button>
        </header>

        <form className="tag-editor-form" onSubmit={(e) => void handleSubmit(e)}>
          <div className="tag-editor-fields">
            <label className="tag-field">
              <span>Título</span>
              <input
                type="text"
                value={title}
                placeholder={isBulk && sharedTitle.mixed ? "Vários valores" : "Título da faixa"}
                onChange={(e) => {
                  markDirty("title");
                  setTitle(e.target.value);
                }}
              />
              {errors.title && <small className="field-error">{errors.title}</small>}
            </label>

            <label className="tag-field">
              <span>Artista</span>
              <input
                type="text"
                list="suggest-artist"
                value={artist}
                placeholder={isBulk && sharedArtist.mixed ? "Vários valores" : "Nome do artista"}
                onChange={(e) => {
                  markDirty("artist");
                  setArtist(e.target.value);
                }}
              />
              <datalist id="suggest-artist">
                {artistSuggestions.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </label>

            <label className="tag-field">
              <span>Artista do álbum</span>
              <input
                type="text"
                value={albumArtist}
                placeholder={isBulk && sharedAlbumArtist.mixed ? "Vários valores" : "Artista principal do álbum"}
                onChange={(e) => {
                  markDirty("albumArtist");
                  setAlbumArtist(e.target.value);
                }}
              />
            </label>

            <label className="tag-field">
              <span>Álbum</span>
              <input
                type="text"
                list="suggest-album"
                value={album}
                placeholder={isBulk && sharedAlbum.mixed ? "Vários valores" : "Nome do álbum"}
                onChange={(e) => {
                  markDirty("album");
                  setAlbum(e.target.value);
                }}
              />
              <datalist id="suggest-album">
                {albumSuggestions.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </label>

            <div className="filter-range-row">
              <label className="tag-field">
                <span>Ano</span>
                <input
                  type="number"
                  value={yearText}
                  placeholder={isBulk && sharedYear.mixed ? "Vários valores" : "2024"}
                  onChange={(e) => {
                    markDirty("year");
                    setYearText(e.target.value);
                  }}
                />
                {errors.year && <small className="field-error">{errors.year}</small>}
              </label>

              <label className="tag-field">
                <span>Faixa</span>
                <input
                  type="number"
                  value={trackNumText}
                  placeholder={isBulk && sharedTrackNum.mixed ? "Vários valores" : "1"}
                  onChange={(e) => {
                    markDirty("trackNumber");
                    setTrackNumText(e.target.value);
                  }}
                />
                {errors.trackNumber && <small className="field-error">{errors.trackNumber}</small>}
              </label>
            </div>

            <label className="tag-field">
              <span>Gênero</span>
              <input
                type="text"
                list="suggest-genre"
                value={genre}
                placeholder={isBulk && sharedGenre.mixed ? "Vários valores" : "Ex.: Rock, Jazz"}
                onChange={(e) => {
                  markDirty("genre");
                  setGenre(e.target.value);
                }}
              />
              <datalist id="suggest-genre">
                {genreSuggestions.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </label>

            <div className="tag-field">
              <span>{isBulk ? "Adicionar etiquetas (somente biblioteca)" : "Etiquetas (somente biblioteca)"}</span>
              <div className="flex gap-2">
                <input
                  type="text"
                  list="suggest-label"
                  value={labelDraft}
                  placeholder="Nova etiqueta..."
                  aria-label="Nova etiqueta"
                  onChange={(e) => setLabelDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddLabel();
                    }
                  }}
                />
                <button
                  type="button"
                  className="secondary-button min-h-[44px] px-3 shrink-0"
                  onClick={handleAddLabel}
                  aria-label="Adicionar etiqueta"
                >
                  <Plus size={16} />
                </button>
              </div>
              <datalist id="suggest-label">
                {labelSuggestions.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
              <div className="flex flex-wrap gap-1.5 mt-1">
                {(isBulk ? addLabels : labels).map((lbl) => (
                  <button
                    key={lbl}
                    type="button"
                    className="active-filter-chip"
                    aria-label={`Remover etiqueta ${lbl}`}
                    onClick={() => {
                      if (isBulk) setAddLabels((prev) => prev.filter((x) => x !== lbl));
                      else setLabels((prev) => prev.filter((x) => x !== lbl));
                    }}
                  >
                    <span>{lbl}</span>
                    <X size={13} />
                  </button>
                ))}
              </div>
            </div>

            <div className="tag-field">
              <span>Capa</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="secondary-button min-h-[44px] px-3 inline-flex items-center gap-2"
                  onClick={() => setCoverRef(`cover://custom-${Date.now()}`)}
                >
                  <ImagePlus size={16} />
                  <span>{coverRef ? "Capa selecionada" : "Substituir capa"}</span>
                </button>
                {coverRef && <span className="text-[11px] text-accent">Pronta para salvar</span>}
              </div>
            </div>

            {submitError && <p className="field-error m-0">{submitError}</p>}
          </div>

          <footer className="popover-footer">
            <button type="button" className="secondary-button" onClick={onClose} disabled={saving}>
              Cancelar
            </button>
            <button type="submit" className="primary-button" disabled={saving}>
              {saving ? "Salvando..." : "Salvar"}
            </button>
          </footer>
        </form>
      </aside>
    </div>
  );
}
