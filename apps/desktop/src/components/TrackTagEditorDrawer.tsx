import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  normalizeLabelsList,
  normalizeTagText,
  validateTrackTagsPatch,
  type BulkEditPlan,
  type MetadataSuggestField,
  type MusicBrainzMetadataSuggestion,
  type Track,
  type TrackTagsPatch,
} from "@udeck/contracts";
import { Disc3, ImagePlus, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TagSuggestionInput } from "@/components/TagSuggestionInput";
import { useMediaQuery } from "@/hooks/useMediaQuery";

interface TrackTagEditorDrawerProps {
  tracks: Track[];
  suggestMetadata: (field: MetadataSuggestField, query: string) => Promise<string[]>;
  onClose: () => void;
  onSaveSingle: (trackId: string, patch: TrackTagsPatch) => Promise<void>;
  suggestMusicBrainzMetadata?: (trackId: string) => Promise<MusicBrainzMetadataSuggestion>;
  onRequestBulkConfirm: (plan: BulkEditPlan, tracks: Track[]) => void;
}

function resolveSharedValue<T>(items: Track[], getter: (t: Track) => T): { mixed: boolean; value: T | undefined } {
  if (items.length === 0) return { mixed: false, value: undefined };
  const first = getter(items[0]);
  const allSame = items.every((t) => getter(t) === first);
  return allSame ? { mixed: false, value: first } : { mixed: true, value: undefined };
}

function useMetadataSuggestions(
  field: MetadataSuggestField,
  query: string,
  suggestMetadata: (field: MetadataSuggestField, query: string) => Promise<string[]>,
): string[] {
  const [baseSuggestions, setBaseSuggestions] = useState<string[]>([]);
  const [querySuggestions, setQuerySuggestions] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    void suggestMetadata(field, "")
      .then((items) => {
        if (!cancelled) setBaseSuggestions(items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [field, suggestMetadata]);

  useEffect(() => {
    let cancelled = false;
    if (!query.trim()) {
      setQuerySuggestions([]);
      return;
    }
    void suggestMetadata(field, query)
      .then((items) => {
        if (!cancelled) setQuerySuggestions(items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [field, query, suggestMetadata]);

  return useMemo(() => {
    const seen = new Set<string>();
    const merged: string[] = [];
    for (const item of [...querySuggestions, ...baseSuggestions]) {
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      merged.push(trimmed);
    }
    return merged;
  }, [baseSuggestions, querySuggestions]);
}

/** Format track path for display without ever exposing an absolute filesystem path. */
function formatSafeDisplayPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/").trim();
  if (!normalized) return "Faixa sem caminho";
  const isAbsolute = normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized);
  if (!isAbsolute) return normalized;
  const parts = normalized.split("/").filter(Boolean);
  return parts[parts.length - 1] || "Faixa";
}

export function TrackTagEditorDrawer({
  tracks,
  suggestMetadata,
  onClose,
  onSaveSingle,
  suggestMusicBrainzMetadata,
  onRequestBulkConfirm,
}: TrackTagEditorDrawerProps) {
  const isDesktop = useMediaQuery("(min-width: 768px)");
  const direction = isDesktop ? "right" : "bottom";
  const isBulk = tracks.length > 1;
  const single = tracks[0];

  const baseId = useId();
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  const sharedTitle = useMemo(() => resolveSharedValue(tracks, (t) => t.title), [tracks]);
  const sharedArtist = useMemo(() => resolveSharedValue(tracks, (t) => t.artist), [tracks]);
  const sharedAlbumArtist = useMemo(
    () => resolveSharedValue(tracks, (t) => t.albumArtist ?? t.album_artist ?? ""),
    [tracks],
  );
  const sharedAlbum = useMemo(() => resolveSharedValue(tracks, (t) => t.album), [tracks]);
  const sharedYear = useMemo(() => resolveSharedValue(tracks, (t) => t.year ?? null), [tracks]);
  const sharedTrackNum = useMemo(
    () => resolveSharedValue(tracks, (t) => t.trackNumber ?? t.track_number ?? null),
    [tracks],
  );
  const sharedGenre = useMemo(() => resolveSharedValue(tracks, (t) => t.genre ?? ""), [tracks]);

  const initialTitle = sharedTitle.mixed ? "" : sharedTitle.value ?? "";
  const initialArtist = sharedArtist.mixed ? "" : sharedArtist.value ?? "";
  const initialAlbumArtist = sharedAlbumArtist.mixed ? "" : sharedAlbumArtist.value ?? "";
  const initialAlbum = sharedAlbum.mixed ? "" : sharedAlbum.value ?? "";
  const initialYearText =
    sharedYear.mixed || sharedYear.value === null || sharedYear.value === undefined ? "" : String(sharedYear.value);
  const initialTrackNumText =
    sharedTrackNum.mixed || sharedTrackNum.value === null || sharedTrackNum.value === undefined
      ? ""
      : String(sharedTrackNum.value);
  const initialGenre = sharedGenre.mixed ? "" : sharedGenre.value ?? "";
  const initialLabels = useMemo(() => (isBulk ? [] : [...(single?.labels ?? [])]), [isBulk, single]);

  const [title, setTitle] = useState<string>(initialTitle);
  const [artist, setArtist] = useState<string>(initialArtist);
  const [albumArtist, setAlbumArtist] = useState<string>(initialAlbumArtist);
  const [album, setAlbum] = useState<string>(initialAlbum);
  const [yearText, setYearText] = useState<string>(initialYearText);
  const [trackNumText, setTrackNumText] = useState<string>(initialTrackNumText);
  const [genre, setGenre] = useState<string>(initialGenre);
  const [labels, setLabels] = useState<string[]>(initialLabels);
  const [addLabels, setAddLabels] = useState<string[]>([]);
  const [labelDraft, setLabelDraft] = useState<string>("");
  const [coverRef, setCoverRef] = useState<string | null>(null);
  const [dirtyFields, setDirtyFields] = useState<Set<string>>(() => new Set());
  const [errors, setErrors] = useState<Partial<Record<keyof TrackTagsPatch, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [musicBrainzSuggestion, setMusicBrainzSuggestion] = useState<MusicBrainzMetadataSuggestion | null>(null);
  const [musicBrainzBusy, setMusicBrainzBusy] = useState(false);

  const artistSuggestions = useMetadataSuggestions("artist", artist, suggestMetadata);
  const albumArtistSuggestions = useMetadataSuggestions("artist", albumArtist, suggestMetadata);
  const albumSuggestions = useMetadataSuggestions("album", album, suggestMetadata);
  const genreSuggestions = useMetadataSuggestions("genre", genre, suggestMetadata);
  const labelSuggestions = useMetadataSuggestions("label", labelDraft, suggestMetadata);

  const yearSuggestions = useMemo(() => {
    const trackYears = tracks
      .map((t) => t.year)
      .filter((y): y is number => typeof y === "number" && Number.isInteger(y))
      .sort((a, b) => b - a)
      .map((y) => String(y));
    const currentYear = new Date().getFullYear();
    const defaults = [
      String(currentYear),
      String(currentYear - 1),
      String(currentYear - 2),
      String(currentYear - 3),
      "2020",
      "2010",
    ];
    return Array.from(new Set([...trackYears, ...defaults])).slice(0, 8);
  }, [tracks]);

  const labelsDirty = isBulk
    ? addLabels.length > 0
    : labels.length !== initialLabels.length || labels.some((l, i) => l !== initialLabels[i]);

  const isDirty = useMemo(() => {
    if (coverRef !== null || labelsDirty) return true;
    if (isBulk) return dirtyFields.size > 0;
    return (
      title !== initialTitle ||
      artist !== initialArtist ||
      albumArtist !== initialAlbumArtist ||
      album !== initialAlbum ||
      yearText !== initialYearText ||
      trackNumText !== initialTrackNumText ||
      genre !== initialGenre
    );
  }, [
    coverRef,
    labelsDirty,
    isBulk,
    dirtyFields,
    title,
    initialTitle,
    artist,
    initialArtist,
    albumArtist,
    initialAlbumArtist,
    album,
    initialAlbum,
    yearText,
    initialYearText,
    trackNumText,
    initialTrackNumText,
    genre,
    initialGenre,
  ]);

  const markDirty = (field: string) => {
    setConfirmDiscardOpen(false);
    setDirtyFields((prev) => {
      if (prev.has(field)) return prev;
      const next = new Set(prev);
      next.add(field);
      return next;
    });
  };

  const requestClose = () => {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  };

  const addLabelValue = (raw: string) => {
    const clean = normalizeTagText(raw);
    if (!clean) return;
    setConfirmDiscardOpen(false);
    if (isBulk) {
      setAddLabels((prev) => normalizeLabelsList([...prev, clean]));
    } else {
      setLabels((prev) => normalizeLabelsList([...prev, clean]));
    }
    setLabelDraft("");
  };

  const submitForm = async () => {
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
        tracks,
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

  const descriptionText = isBulk
    ? `${tracks.length} faixas selecionadas`
    : formatSafeDisplayPath(single?.path ?? "");

  return (
    <Drawer
      open
      direction={direction}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) requestClose();
      }}
    >
      <DrawerContent
        aria-label={isBulk ? `Editar ${tracks.length} faixas` : "Editar tags"}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          titleInputRef.current?.focus();
        }}
        onEscapeKeyDown={(event) => {
          const target = event.target;
          const isComboboxOpen =
            target instanceof HTMLElement &&
            target.getAttribute("role") === "combobox" &&
            target.getAttribute("aria-expanded") === "true";
          if (isComboboxOpen || formRef.current?.querySelector('[role="listbox"]')) {
            event.preventDefault();
          }
        }}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
            event.preventDefault();
            if (isDirty && !saving) {
              void submitForm();
            }
          }
        }}
      >
        <DrawerHeader>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <DrawerTitle>Editar tags</DrawerTitle>
                {isDirty && (
                  <span className="text-[11px] font-medium text-warning">Alterações não salvas</span>
                )}
              </div>
              <DrawerDescription title={descriptionText}>{descriptionText}</DrawerDescription>
            </div>
            <button
              type="button"
              className="icon-button inline-grid min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-[10px] border-0"
              aria-label="Fechar editor"
              onClick={requestClose}
            >
              <X size={18} />
            </button>
          </div>
          {confirmDiscardOpen && (
            <div
              role="alert"
              className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-warning bg-bg px-3 py-2 text-[12px]"
            >
              <span className="text-text">Descartar alterações não salvas?</span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  className="min-h-[44px] px-2.5 text-[12px]"
                  onClick={() => setConfirmDiscardOpen(false)}
                >
                  Continuar editando
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  className="min-h-[44px] px-2.5 text-[12px]"
                  onClick={onClose}
                >
                  Descartar
                </Button>
              </div>
            </div>
          )}
        </DrawerHeader>

        {!isBulk && suggestMusicBrainzMetadata && (
          <section className="mx-4 mb-3 rounded-[12px] border border-border bg-surface p-3" aria-label="Sugestão do MusicBrainz">
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px] w-full"
              disabled={musicBrainzBusy || saving}
              onClick={async () => {
                setMusicBrainzBusy(true);
                setMusicBrainzSuggestion(null);
                setSubmitError(null);
                try {
                  setMusicBrainzSuggestion(await suggestMusicBrainzMetadata(single.id));
                } catch (err) {
                  setSubmitError(err instanceof Error ? err.message : "Não foi possível consultar o MusicBrainz.");
                } finally {
                  setMusicBrainzBusy(false);
                }
              }}
            >
              {musicBrainzBusy ? "Consultando MusicBrainz…" : "Buscar dados no MusicBrainz"}
            </Button>
            {musicBrainzSuggestion && !musicBrainzSuggestion.matched && (
              <p className="mt-2 text-sm text-text-muted">Não encontrei uma correspondência confiável para esta faixa.</p>
            )}
            {musicBrainzSuggestion?.matched && musicBrainzSuggestion.before && musicBrainzSuggestion.after && musicBrainzSuggestion.patch && (
              <div className="mt-3 space-y-2">
                <p className="text-sm font-medium text-text">Confira antes de aplicar</p>
                <div className="space-y-1 text-xs">
                  {([
                    ["title", "Título"], ["artist", "Artista"], ["albumArtist", "Artista do álbum"],
                    ["album", "Álbum"], ["year", "Ano"], ["trackNumber", "Faixa"], ["discNumber", "Disco"],
                  ] as const).filter(([key]) => musicBrainzSuggestion.before?.[key] !== musicBrainzSuggestion.after?.[key]).map(([key, label]) => (
                    <p key={key} className="break-words"><span className="font-medium">{label}:</span> {String(musicBrainzSuggestion.before?.[key] ?? "—")} → {String(musicBrainzSuggestion.after?.[key] ?? "—")}</p>
                  ))}
                  {musicBrainzSuggestion.patch.coverRef && (
                    <p><span className="font-medium">Capa:</span> {musicBrainzSuggestion.before.hasCover ? "substituir" : "adicionar"}</p>
                  )}
                </div>
                <Button
                  type="button"
                  className="min-h-[44px] w-full"
                  disabled={saving || musicBrainzBusy}
                  onClick={async () => {
                    setSaving(true);
                    setSubmitError(null);
                    try {
                      await onSaveSingle(single.id, musicBrainzSuggestion.patch!);
                      onClose();
                    } catch (err) {
                      setSubmitError(err instanceof Error ? err.message : "Não foi possível aplicar os dados.");
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  {saving ? "Aplicando…" : "Confirmar e aplicar"}
                </Button>
                <p className="text-xs text-text-muted">A alteração pode ser desfeita pelo aviso de confirmação.</p>
              </div>
            )}
          </section>
        )}

        <form
          ref={formRef}
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            void submitForm();
          }}
        >
          <div className="flex-1 space-y-5 overflow-y-auto p-4">
            <section className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="m-0 text-[12px] font-semibold tracking-normal text-text">Faixa</h3>
                <span className="text-[11px] text-text-muted">Gravado no arquivo</span>
              </div>

              <div>
                <Label htmlFor={`${baseId}-title`}>Título</Label>
                <Input
                  ref={titleInputRef}
                  id={`${baseId}-title`}
                  type="text"
                  value={title}
                  aria-invalid={Boolean(errors.title)}
                  placeholder={isBulk && sharedTitle.mixed ? "Vários valores" : "Título da faixa"}
                  onChange={(e) => {
                    markDirty("title");
                    setTitle(e.target.value);
                  }}
                />
                {errors.title && <small className="field-error mt-1 block">{errors.title}</small>}
              </div>

              <div>
                <Label htmlFor={`${baseId}-artist`}>Artista</Label>
                <TagSuggestionInput
                  id={`${baseId}-artist`}
                  value={artist}
                  suggestions={artistSuggestions}
                  placeholder={isBulk && sharedArtist.mixed ? "Vários valores" : "Nome do artista"}
                  onChange={(val) => {
                    markDirty("artist");
                    setArtist(val);
                  }}
                />
              </div>
            </section>

            <section className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="m-0 text-[12px] font-semibold tracking-normal text-text">Álbum</h3>
                <span className="text-[11px] text-text-muted">Gravado no arquivo</span>
              </div>

              <div>
                <Label htmlFor={`${baseId}-album-artist`}>Artista do álbum</Label>
                <TagSuggestionInput
                  id={`${baseId}-album-artist`}
                  value={albumArtist}
                  suggestions={albumArtistSuggestions}
                  placeholder={isBulk && sharedAlbumArtist.mixed ? "Vários valores" : "Artista principal do álbum"}
                  onChange={(val) => {
                    markDirty("albumArtist");
                    setAlbumArtist(val);
                  }}
                />
              </div>

              <div>
                <Label htmlFor={`${baseId}-album`}>Álbum</Label>
                <TagSuggestionInput
                  id={`${baseId}-album`}
                  value={album}
                  suggestions={albumSuggestions}
                  placeholder={isBulk && sharedAlbum.mixed ? "Vários valores" : "Nome do álbum"}
                  onChange={(val) => {
                    markDirty("album");
                    setAlbum(val);
                  }}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor={`${baseId}-year`}>Ano</Label>
                  <TagSuggestionInput
                    id={`${baseId}-year`}
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={yearText}
                    suggestions={yearSuggestions}
                    aria-invalid={Boolean(errors.year)}
                    placeholder={isBulk && sharedYear.mixed ? "Vários valores" : "2024"}
                    onChange={(val) => {
                      markDirty("year");
                      setYearText(val);
                    }}
                  />
                  {errors.year && <small className="field-error mt-1 block">{errors.year}</small>}
                </div>

                <div>
                  <Label htmlFor={`${baseId}-track-num`}>Faixa</Label>
                  <Input
                    id={`${baseId}-track-num`}
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={trackNumText}
                    aria-invalid={Boolean(errors.trackNumber)}
                    placeholder={isBulk && sharedTrackNum.mixed ? "Vários valores" : "1"}
                    onChange={(e) => {
                      markDirty("trackNumber");
                      setTrackNumText(e.target.value);
                    }}
                  />
                  {errors.trackNumber && <small className="field-error mt-1 block">{errors.trackNumber}</small>}
                </div>
              </div>
            </section>

            <section className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="m-0 text-[12px] font-semibold tracking-normal text-text">Classificação</h3>
                <span className="text-[11px] text-text-muted">Gravado no arquivo</span>
              </div>

              <div>
                <Label htmlFor={`${baseId}-genre`}>Gênero</Label>
                <TagSuggestionInput
                  id={`${baseId}-genre`}
                  value={genre}
                  suggestions={genreSuggestions}
                  placeholder={isBulk && sharedGenre.mixed ? "Vários valores" : "Ex.: Rock, Jazz"}
                  onChange={(val) => {
                    markDirty("genre");
                    setGenre(val);
                  }}
                />
              </div>
            </section>

            <section className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="m-0 text-[12px] font-semibold tracking-normal text-text">
                  Somente biblioteca
                </h3>
                <span className="text-[11px] text-text-muted">não altera o arquivo</span>
              </div>

              <div>
                <Label htmlFor={`${baseId}-label`}>Etiquetas</Label>
                <div className="flex gap-2">
                  <div className="min-w-0 flex-1">
                    <TagSuggestionInput
                      id={`${baseId}-label`}
                      value={labelDraft}
                      suggestions={labelSuggestions}
                      placeholder="Nova etiqueta..."
                      aria-label="Nova etiqueta"
                      onChange={(val) => {
                        if (val.includes(",")) {
                          const parts = val.split(",");
                          for (const p of parts.slice(0, -1)) addLabelValue(p);
                          setLabelDraft(parts[parts.length - 1] ?? "");
                        } else {
                          setLabelDraft(val);
                        }
                      }}
                      onSelectSuggestion={(val) => addLabelValue(val)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === ",") {
                          e.preventDefault();
                          addLabelValue(labelDraft);
                        }
                      }}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    className="h-11 min-h-[44px] shrink-0 px-3"
                    onClick={() => addLabelValue(labelDraft)}
                    aria-label="Adicionar etiqueta"
                  >
                    <Plus size={16} />
                  </Button>
                </div>
                {(isBulk ? addLabels : labels).length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {(isBulk ? addLabels : labels).map((lbl) => (
                      <button
                        key={lbl}
                        type="button"
                        className="active-filter-chip"
                        aria-label={`Remover etiqueta ${lbl}`}
                        onClick={() => {
                          setConfirmDiscardOpen(false);
                          if (isBulk) setAddLabels((prev) => prev.filter((x) => x !== lbl));
                          else setLabels((prev) => prev.filter((x) => x !== lbl));
                        }}
                      >
                        <span>{lbl}</span>
                        <X size={13} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <section className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="m-0 text-[12px] font-semibold tracking-normal text-text">Capa</h3>
                <span className="text-[11px] text-text-muted">Gravado no arquivo</span>
              </div>

              <div className="flex items-center gap-3">
                <div
                  className="grid h-24 w-24 shrink-0 place-items-center rounded-[10px] border border-border-strong bg-bg text-text-muted"
                  aria-label={coverRef || single?.has_cover ? "Capa presente" : "Sem capa"}
                >
                  <Disc3 size={28} className={coverRef || single?.has_cover ? "text-accent" : "text-text-muted"} />
                </div>
                <div className="grid gap-1.5">
                  <Button
                    type="button"
                    variant="secondary"
                    className="inline-flex items-center gap-2"
                    onClick={() => {
                      setConfirmDiscardOpen(false);
                      setCoverRef(`cover://custom-${Date.now()}`);
                    }}
                  >
                    <ImagePlus size={16} />
                    <span>Substituir capa</span>
                  </Button>
                  {coverRef && <span className="text-[11px] text-accent">Pronta para salvar</span>}
                </div>
              </div>
            </section>

            {submitError && <p className="field-error m-0">{submitError}</p>}
          </div>

          <DrawerFooter>
            <Button type="button" variant="secondary" onClick={requestClose} disabled={saving}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" disabled={!isDirty || saving}>
              {saving ? "Salvando..." : "Salvar"}
            </Button>
          </DrawerFooter>
        </form>
      </DrawerContent>
    </Drawer>
  );
}
