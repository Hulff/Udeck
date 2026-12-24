import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  normalizeLabelsList,
  normalizeTagText,
  validateTrackTagsPatch,
  type BulkEditPlan,
  type MetadataSuggestField,
  type MusicBrainzMetadataSuggestion,
  type MusicBrainzReleaseOption,
  type Track,
  type TrackTagsPatch,
} from "@udeck/contracts";
import { ArrowRight, Disc3, FolderOpen, Plus, Search, SlidersHorizontal, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ClearableInput } from "@/components/ui/ClearableInput";
import { CoverImage } from "@/components/CoverImage";
import { clearDecodedCoverCache } from "@/components/DeferredCover";
import { CoverSearchPanel } from "@/components/mobile/CoverSearchPanel";
import { MusicBrainzReleaseList } from "@/features/metadata/MusicBrainzReleaseList";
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
import { bumpCoverVersion, toCoverSizeUrl } from "@/lib/media";
import { isTauriRuntime, tauriInvoke } from "@/lib/tauriBridge";

interface TrackTagEditorDrawerProps {
  tracks: Track[];
  suggestMetadata: (field: MetadataSuggestField, query: string) => Promise<string[]>;
  onClose: () => void;
  onSaveSingle: (trackId: string, patch: TrackTagsPatch) => Promise<string | null | void>;
  onUndoSingle?: (activityId: string) => Promise<void>;
  suggestMusicBrainzMetadata?: (
    trackId: string,
    overrides?: { title?: string; artist?: string; album?: string; forceRefresh?: boolean },
  ) => Promise<MusicBrainzMetadataSuggestion>;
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

/** Format track path for display without ever exposing an absolute filesystem path or raw content:// URI. */
function formatSafeDisplayPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "Faixa sem caminho";
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    decoded = trimmed;
  }
  const normalized = decoded.replace(/\\/g, "/");
  if (normalized.startsWith("content://")) {
    const tail = normalized.split("/").filter(Boolean).pop() ?? "";
    const afterColon = tail.includes(":") ? tail.split(":").pop() ?? tail : tail;
    const leaf = afterColon.split("/").filter(Boolean).pop() ?? afterColon;
    return leaf || "Arquivo local";
  }
  const isAbsolute = normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized);
  if (!isAbsolute) return normalized;
  const parts = normalized.split("/").filter(Boolean);
  return parts[parts.length - 1] || "Faixa";
}

const MUSICBRAINZ_COMPARISON_FIELDS = [
  ["title", "Título"],
  ["artist", "Artista"],
  ["albumArtist", "Artista do álbum"],
  ["album", "Álbum"],
  ["year", "Ano"],
  ["trackNumber", "Faixa"],
  ["discNumber", "Disco"],
] as const;

function getMusicBrainzFieldChanges(suggestion: MusicBrainzMetadataSuggestion | null) {
  if (!suggestion?.matched || !suggestion.before || !suggestion.after || !suggestion.patch) return [];

  const changes: Array<{ key: string; label: string; before: unknown; after: unknown }> = MUSICBRAINZ_COMPARISON_FIELDS
    .filter(([key]) => suggestion.before?.[key] !== suggestion.after?.[key])
    .map(([key, label]) => ({
      key,
      label,
      before: suggestion.before?.[key],
      after: suggestion.after?.[key],
    }));

  if (suggestion.patch.coverRef) {
    changes.push({
      key: "coverRef",
      label: "Capa",
      before: suggestion.before.hasCover ? "Capa atual" : "Sem capa",
      after: "Capa do MusicBrainz",
    });
  }

  return changes;
}

function formatMusicBrainzValue(value: unknown): string {
  return value === null || value === undefined || value === "" ? "—" : String(value);
}

function applyReleaseOptionToSuggestion(
  suggestion: MusicBrainzMetadataSuggestion | null,
  selectedReleaseId: string | null,
  hasExistingCover: boolean,
): MusicBrainzMetadataSuggestion | null {
  if (!suggestion?.matched || !suggestion.after || !suggestion.patch) return suggestion;
  if (!selectedReleaseId || !suggestion.releaseOptions?.length) return suggestion;
  const opt = suggestion.releaseOptions.find((r) => r.releaseId === selectedReleaseId);
  if (!opt) return suggestion;

  const nextAlbum = opt.title;
  const nextAlbumArtist = opt.albumArtist || suggestion.after.albumArtist;
  const nextYear = opt.year ?? suggestion.after.year ?? null;
  const nextTrackNum = opt.trackNumber ?? suggestion.after.trackNumber ?? null;
  const nextDiscNum = opt.discNumber ?? suggestion.after.discNumber ?? null;
  const nextCoverRef = opt.coverUrl && !hasExistingCover ? opt.coverUrl : opt.coverUrl ?? suggestion.patch.coverRef;

  return {
    ...suggestion,
    releaseId: opt.releaseId,
    releaseGroupId: opt.releaseGroupId ?? suggestion.releaseGroupId,
    selectedReleaseId: opt.releaseId,
    attempted: {
      ...suggestion.attempted,
      album_used: opt.title,
    },
    after: {
      ...suggestion.after,
      album: nextAlbum,
      albumArtist: nextAlbumArtist ?? null,
      year: nextYear,
      trackNumber: nextTrackNum,
      discNumber: nextDiscNum,
    },
    patch: {
      ...suggestion.patch,
      album: nextAlbum,
      albumArtist: typeof nextAlbumArtist === "string" ? nextAlbumArtist : undefined,
      year: typeof nextYear === "number" ? nextYear : null,
      trackNumber: typeof nextTrackNum === "number" ? nextTrackNum : null,
      discNumber: typeof nextDiscNum === "number" ? nextDiscNum : null,
      ...(nextCoverRef ? { coverRef: nextCoverRef } : {}),
    },
  };
}

export function TrackTagEditorDrawer({
  tracks,
  suggestMetadata,
  onClose,
  onSaveSingle,
  onUndoSingle,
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
  const [pendingCover, setPendingCover] = useState<{
    previewUrl: string;
    sourceUrl?: string;
    localBytesBase64?: string;
  } | null>(null);
  const [coverSearchOpen, setCoverSearchOpen] = useState(false);
  const coverFileInputRef = useRef<HTMLInputElement | null>(null);
  const [dirtyFields, setDirtyFields] = useState<Set<string>>(() => new Set());
  const [errors, setErrors] = useState<Partial<Record<keyof TrackTagsPatch, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [musicBrainzSuggestion, setMusicBrainzSuggestion] = useState<MusicBrainzMetadataSuggestion | null>(null);
  const [selectedMbReleaseId, setSelectedMbReleaseId] = useState<string | null>(null);
  const [musicBrainzBusy, setMusicBrainzBusy] = useState(false);
  const [musicBrainzSelected, setMusicBrainzSelected] = useState<Record<string, boolean>>({});
  const [appliedActivityId, setAppliedActivityId] = useState<string | null>(null);
  const [appliedChanges, setAppliedChanges] = useState<Array<{ key: string; label: string; before: unknown; after: unknown }>>([]);
  const [newCoverDimensions, setNewCoverDimensions] = useState<string | null>(null);
  const [mbTuneOpen, setMbTuneOpen] = useState(false);
  const [mbQueryTitle, setMbQueryTitle] = useState<string>(initialTitle);
  const [mbQueryArtist, setMbQueryArtist] = useState<string>(initialArtist);
  const [mbQueryAlbum, setMbQueryAlbum] = useState<string>(initialAlbum);
  const [mbQueryCustom, setMbQueryCustom] = useState(false);
  const mbRequestSeqRef = useRef(0);
  const lastMbParamsKeyRef = useRef<string | null>(null);

  useEffect(() => {
    mbRequestSeqRef.current += 1;
    lastMbParamsKeyRef.current = null;
    setMbQueryTitle(initialTitle);
    setMbQueryArtist(initialArtist);
    setMbQueryAlbum(initialAlbum);
    setMbQueryCustom(false);
    setMusicBrainzBusy(false);
    setSelectedMbReleaseId(null);
  }, [single?.id, initialTitle, initialArtist, initialAlbum]);

  useEffect(() => {
    return () => {
      mbRequestSeqRef.current += 1;
    };
  }, []);
  const effectiveMusicBrainzSuggestion = useMemo(
    () =>
      applyReleaseOptionToSuggestion(
        musicBrainzSuggestion,
        selectedMbReleaseId,
        Boolean(single?.has_cover),
      ),
    [musicBrainzSuggestion, selectedMbReleaseId, single?.has_cover],
  );
  const musicBrainzChanges = useMemo(
    () => getMusicBrainzFieldChanges(effectiveMusicBrainzSuggestion),
    [effectiveMusicBrainzSuggestion],
  );
  const isEnglish = (navigator.languages?.[0] ?? navigator.language ?? "pt").toLowerCase().startsWith("en");
  const unchangedCount = Math.max(0, 8 - musicBrainzChanges.length);
  const selectedCount = musicBrainzChanges.filter(({ key }) => musicBrainzSelected[key]).length;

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

  const pendingLabel = normalizeTagText(labelDraft);
  const labelsDirty =
    pendingLabel.length > 0 ||
    (isBulk
      ? addLabels.length > 0
      : labels.length !== initialLabels.length || labels.some((l, i) => l !== initialLabels[i]));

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

    const effectiveLabels = pendingLabel
      ? normalizeLabelsList([...labels, pendingLabel])
      : labels;
    const effectiveAddLabels = pendingLabel
      ? normalizeLabelsList([...addLabels, pendingLabel])
      : addLabels;

    const patch: TrackTagsPatch = {};
    if (!isBulk || dirtyFields.has("title")) patch.title = title;
    if (!isBulk || dirtyFields.has("artist")) patch.artist = artist;
    if (!isBulk || dirtyFields.has("albumArtist")) patch.albumArtist = albumArtist;
    if (!isBulk || dirtyFields.has("album")) patch.album = album;
    if (!isBulk || dirtyFields.has("year")) patch.year = parsedYear;
    if (!isBulk || dirtyFields.has("trackNumber")) patch.trackNumber = parsedTrackNum;
    if (!isBulk || dirtyFields.has("genre")) patch.genre = genre;
    if (coverRef !== null) patch.coverRef = coverRef;
    if (!isBulk) patch.labels = effectiveLabels;

    const validation = validateTrackTagsPatch(patch);
    const mergedErrors = { ...validation.errors, ...localErrors };
    if (Object.keys(mergedErrors).length > 0) {
      setErrors(mergedErrors);
      return;
    }
    setErrors({});

    if (isBulk) {
      if (pendingCover) {
        setSaving(true);
        try {
          try {
            await tauriInvoke("apply_album_cover", {
              trackIds: tracks.map((t) => t.id),
              artist: artist.trim() || albumArtist.trim() || tracks[0]?.artist || "",
              album: album.trim() || tracks[0]?.album || "",
              sourceUrl: pendingCover.sourceUrl ?? null,
              localBytesBase64: pendingCover.localBytesBase64 ?? null,
              embedInFiles: true,
            });
          } catch (err) {
            if (isTauriRuntime()) throw err;
          }
          clearDecodedCoverCache();
          bumpCoverVersion(tracks.map((t) => t.id));
          window.dispatchEvent(new CustomEvent("udeck:covers-updated", { detail: { trackIds: tracks.map((t) => t.id) } }));
        } catch (err) {
          setSubmitError(err instanceof Error ? err.message : "Não foi possível gravar a capa.");
          setSaving(false);
          return;
        } finally {
          setSaving(false);
        }
      }
      onRequestBulkConfirm(
        {
          trackIds: tracks.map((t) => t.id),
          patch,
          ...(effectiveAddLabels.length > 0 ? { addLabels: effectiveAddLabels } : {}),
        },
        tracks,
      );
      return;
    }

    setSaving(true);
    try {
      await onSaveSingle(single.id, patch);
      if (pendingCover) {
        try {
          await tauriInvoke("apply_album_cover", {
            trackIds: [single.id],
            artist: artist.trim() || albumArtist.trim() || single.artist || "",
            album: album.trim() || single.album || "",
            sourceUrl: pendingCover.sourceUrl ?? null,
            localBytesBase64: pendingCover.localBytesBase64 ?? null,
            embedInFiles: true,
          });
        } catch (err) {
          if (isTauriRuntime()) throw err;
        }
        clearDecodedCoverCache();
        bumpCoverVersion([single.id]);
        window.dispatchEvent(new CustomEvent("udeck:covers-updated", { detail: { trackIds: [single.id] } }));
      }
      if (pendingLabel) {
        setLabels(effectiveLabels);
        setLabelDraft("");
      }
      if (patch.title !== undefined) setTitle(patch.title);
      if (patch.artist !== undefined) setArtist(patch.artist);
      if (patch.album !== undefined) setAlbum(patch.album);
      if (patch.albumArtist !== undefined) setAlbumArtist(patch.albumArtist);
      if (patch.year !== undefined) setYearText(patch.year === null ? "" : String(patch.year));
      if (patch.trackNumber !== undefined) setTrackNumText(patch.trackNumber === null ? "" : String(patch.trackNumber));
      if (patch.genre !== undefined) setGenre(patch.genre ?? "");
      setSubmitError(null);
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

        <form
          ref={formRef}
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            void submitForm();
          }}
        >
          <div className="flex-1 space-y-5 overflow-y-auto p-4">
        {!isBulk && suggestMusicBrainzMetadata && (
          <section className="rounded-[12px] border border-border bg-surface p-3" aria-label="Sugestão do MusicBrainz">
            {(() => {
              const runMusicBrainzSearch = async (forceRefresh = false) => {
                if (!single || !suggestMusicBrainzMetadata) return;
                const reqId = ++mbRequestSeqRef.current;
                const searchTitle = (mbQueryCustom ? mbQueryTitle : title).trim();
                const searchArtist = (mbQueryCustom ? mbQueryArtist : artist).trim();
                const searchAlbum = (mbQueryCustom ? mbQueryAlbum : album).trim();
                const paramsKey = JSON.stringify([single.id, searchTitle, searchArtist, searchAlbum]);
                const paramsChanged = lastMbParamsKeyRef.current !== null && lastMbParamsKeyRef.current !== paramsKey;
                lastMbParamsKeyRef.current = paramsKey;
                const effectiveForce = forceRefresh || paramsChanged;

                setMusicBrainzBusy(true);
                setMusicBrainzSuggestion(null);
                setAppliedActivityId(null);
                setNewCoverDimensions(null);
                setSubmitError(null);
                try {
                  const timeoutPromise = new Promise<never>((_, reject) => {
                    window.setTimeout(() => reject(new Error("Tempo esgotado ao consultar o MusicBrainz.")), 20_000);
                  });
                  const result = await Promise.race([
                    suggestMusicBrainzMetadata(single.id, {
                      title: searchTitle,
                      artist: searchArtist,
                      album: searchAlbum,
                      forceRefresh: effectiveForce,
                    }),
                    timeoutPromise,
                  ]);
                  if (mbRequestSeqRef.current !== reqId) return;
                  const initialReleaseId = result.selectedReleaseId ?? null;
                  setSelectedMbReleaseId(initialReleaseId);
                  setMusicBrainzSuggestion(result);
                  const effective = applyReleaseOptionToSuggestion(
                    result,
                    initialReleaseId,
                    Boolean(single?.has_cover),
                  );
                  const changes = getMusicBrainzFieldChanges(effective);
                  setMusicBrainzSelected(Object.fromEntries(changes.map(({ key, before }) => [
                    key,
                    key === "coverRef" ? !single?.has_cover : before === null || before === undefined || before === "",
                  ])));
                } catch (err) {
                  if (mbRequestSeqRef.current !== reqId) return;
                  setMusicBrainzSuggestion({ matched: false, failure: { reason: "catalog_unavailable" } });
                  setSubmitError(err instanceof Error ? err.message : "Não foi possível consultar o MusicBrainz.");
                } finally {
                  if (mbRequestSeqRef.current === reqId) {
                    setMusicBrainzBusy(false);
                  }
                }
              };
              const showTuner = mbTuneOpen || Boolean(musicBrainzSuggestion && !musicBrainzSuggestion.matched);
              return (
                <>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      className="min-h-[44px] flex-1"
                      disabled={musicBrainzBusy || saving}
                      onClick={(event) => {
                        event.stopPropagation();
                        void runMusicBrainzSearch(false);
                      }}
                    >
                      {musicBrainzBusy ? (isEnglish ? "Searching MusicBrainz…" : "Consultando MusicBrainz…") : (isEnglish ? "Search MusicBrainz" : "Buscar dados no MusicBrainz")}
                    </Button>
                    <Button
                      type="button"
                      variant={showTuner ? "primary" : "secondary"}
                      className="min-h-[44px] shrink-0 gap-1.5 px-3 text-xs"
                      aria-expanded={showTuner}
                      aria-label={isEnglish ? "Tune search" : "Ajustar busca"}
                      disabled={musicBrainzBusy || saving}
                      onClick={() => setMbTuneOpen((prev) => !prev)}
                    >
                      <SlidersHorizontal size={14} aria-hidden="true" />
                      <span>{isEnglish ? "Tune search" : "Ajustar busca"}</span>
                    </Button>
                  </div>
                  {showTuner && (
                    <div className="mt-2.5 grid gap-2 rounded-[10px] border border-border bg-bg p-2.5" data-testid="musicbrainz-search-tuner">
                      <ClearableInput
                        value={mbQueryTitle}
                        onChange={(val) => {
                          setMbQueryTitle(val);
                          setMbQueryCustom(true);
                        }}
                        placeholder={isEnglish ? "Song title" : "Título da faixa"}
                        ariaLabel={isEnglish ? "Title for MusicBrainz search" : "Título na busca MusicBrainz"}
                      />
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <ClearableInput
                          value={mbQueryArtist}
                          onChange={(val) => {
                            setMbQueryArtist(val);
                            setMbQueryCustom(true);
                          }}
                          placeholder={isEnglish ? "Artist (optional)" : "Artista (opcional)"}
                          ariaLabel={isEnglish ? "Artist for MusicBrainz search" : "Artista na busca MusicBrainz"}
                        />
                        <ClearableInput
                          value={mbQueryAlbum}
                          onChange={(val) => {
                            setMbQueryAlbum(val);
                            setMbQueryCustom(true);
                          }}
                          placeholder={isEnglish ? "Album (optional)" : "Álbum (opcional)"}
                          ariaLabel={isEnglish ? "Album for MusicBrainz search" : "Álbum na busca MusicBrainz"}
                        />
                      </div>
                    </div>
                  )}
                  {musicBrainzSuggestion && !musicBrainzSuggestion.matched && (
                    <div className="mt-3 grid gap-3" data-testid="musicbrainz-no-proposal">
                      <div className="rounded-[10px] border border-warning/40 bg-warning/10 p-3">
                        <p className="m-0 text-sm font-semibold text-text">{isEnglish ? "No changes applied" : "Não apliquei nenhuma alteração"}</p>
                        <p className="mt-1 mb-0 text-xs text-text-muted">
                          {musicBrainzSuggestion.failure?.reason === "duration_mismatch"
                            ? (isEnglish ? `Duration is outside the limit: ${formatMusicBrainzValue((musicBrainzSuggestion.failure.local_duration_ms ?? 0) / 1000)} s vs ${musicBrainzSuggestion.failure.catalog_durations_ms?.map((n) => `${(n / 1000).toFixed(1)} s`).join(", ") || "—"} (limit 30 s).` : `Duração fora do limite: ${((musicBrainzSuggestion.failure.local_duration_ms ?? 0) / 1000).toFixed(1)} s no arquivo e ${musicBrainzSuggestion.failure.catalog_durations_ms?.map((n) => `${(n / 1000).toFixed(1)} s`).join(", ") || "—"} no catálogo (limite 30 s).`)
                            : musicBrainzSuggestion.failure?.reason === "ambiguous_track"
                              ? (isEnglish ? "More than one track could match." : "Mais de uma faixa pode corresponder.")
                              : musicBrainzSuggestion.failure?.reason === "catalog_unavailable"
                                ? (musicBrainzSuggestion.failure.catalog_status === 503 ||
                                   musicBrainzSuggestion.failure.catalog_status === 429
                                    ? (isEnglish
                                        ? `MusicBrainz is busy (HTTP ${musicBrainzSuggestion.failure.catalog_status}). Please try again in a moment.`
                                        : `MusicBrainz ocupado (HTTP ${musicBrainzSuggestion.failure.catalog_status}). Tente de novo em instantes.`)
                                    : (isEnglish
                                        ? `MusicBrainz is temporarily unavailable${musicBrainzSuggestion.failure.catalog_status ? ` (HTTP ${musicBrainzSuggestion.failure.catalog_status})` : ""}.`
                                        : `O catálogo MusicBrainz está indisponível no momento${musicBrainzSuggestion.failure.catalog_status ? ` (HTTP ${musicBrainzSuggestion.failure.catalog_status})` : ""}.`))
                                : musicBrainzSuggestion.failure?.reason === "no_track_match"
                                  ? (isEnglish ? "No track with a matching title and artist was found." : "Não encontrei faixa com título e artista correspondentes.")
                                  : musicBrainzSuggestion.failure?.reason === "ambiguous_album"
                                    ? (isEnglish ? "More than one album could match." : "Mais de um álbum parecido pode corresponder.")
                                    : musicBrainzSuggestion.failure?.reason === "incomplete_metadata"
                                      ? (isEnglish ? "The file is missing fields required for a safe search." : "Faltam dados no arquivo para fazer uma busca segura.")
                                  : (isEnglish ? "No album with a sufficiently similar title was found." : "Não encontrei álbum com título suficientemente parecido.")}
                        </p>
                      </div>
                      <div className="rounded-[10px] border border-border bg-bg p-3 text-xs text-text-muted">
                        <p className="m-0 font-semibold text-text">{isEnglish ? "What was searched" : "O que foi tentado"}</p>
                        <p className="mt-1 mb-0">{isEnglish ? "Album" : "Álbum"}: {musicBrainzSuggestion.attempted?.album_searched || single?.album || "—"}</p>
                        <p className="mt-1 mb-0">{isEnglish ? "Similar tracks found" : "Faixas parecidas encontradas"}: {musicBrainzSuggestion.attempted?.similar_tracks_found ?? musicBrainzSuggestion.failure?.similar_tracks_found ?? 0}</p>
                      </div>
                      <p className="m-0 text-xs text-text-muted">{isEnglish ? "Nothing was saved. You can still edit fields manually." : "Nada foi gravado. Você ainda pode editar os campos à mão."}</p>
                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          className="min-h-[44px]"
                          disabled={musicBrainzBusy || saving}
                          onClick={(event) => {
                            event.stopPropagation();
                            void runMusicBrainzSearch(true);
                          }}
                        >
                          {isEnglish ? "Search again" : "Buscar de novo"}
                        </Button>
                        <Button type="button" variant="primary" className="min-h-[44px]" onClick={() => { setMusicBrainzSuggestion(null); titleInputRef.current?.focus(); }}>
                          {isEnglish ? "Edit manually" : "Editar à mão"}
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              );
            })()}
            {appliedActivityId && (
              <div className="mt-3 grid gap-3" data-testid="musicbrainz-applied">
                <div className="rounded-[10px] border border-accent/30 bg-accent/10 p-3">
                  <p className="m-0 text-sm font-semibold text-text">{isEnglish ? `${appliedChanges.length} changes saved` : `${appliedChanges.length} ${appliedChanges.length === 1 ? "alteração gravada" : "alterações gravadas"}`}</p>
                  <p className="mt-1 mb-0 text-xs text-text-muted">{isEnglish ? "The file name did not change. Undo restores the previous values and cover." : "O nome do arquivo não mudou. Desfazer restaura os valores anteriores e a capa antiga."}</p>
                </div>
                <div className="grid gap-1.5">
                  {appliedChanges.map(({ key, label, before, after }) => (
                    <div key={key} className="grid gap-1 rounded-[8px] border border-border bg-bg px-2.5 py-2 text-xs">
                      <span className="font-medium text-text-muted">{label}</span>
                      <span><span className="text-text-muted line-through">{formatMusicBrainzValue(before)}</span><ArrowRight className="mx-1 inline" size={13} /><strong className="text-accent">{formatMusicBrainzValue(after)}</strong></span>
                    </div>
                  ))}
                  {unchangedCount > 0 && <details className="text-xs text-text-muted"><summary className="cursor-pointer">{isEnglish ? `${unchangedCount} fields were left intact.` : `${unchangedCount} campos ficaram intactos.`}</summary><ul className="mb-0 mt-1 pl-4">{MUSICBRAINZ_COMPARISON_FIELDS.filter(([key]) => !appliedChanges.some((change) => change.key === key)).map(([, label]) => <li key={label}>{label}</li>)}{!appliedChanges.some((change) => change.key === "coverRef") && <li>{isEnglish ? "Cover" : "Capa"}</li>}</ul></details>}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Button type="button" variant="secondary" className="min-h-[44px]" disabled={!onUndoSingle || appliedActivityId === "saved"} onClick={async () => {
                    if (!onUndoSingle) return;
                    setSaving(true);
                    try { await onUndoSingle(appliedActivityId); setAppliedActivityId(null); setMusicBrainzSuggestion(null); onClose(); }
                    catch (err) { setSubmitError(err instanceof Error ? err.message : "Não foi possível desfazer a alteração."); }
                    finally { setSaving(false); }
                  }}>{isEnglish ? "Undo" : "Desfazer"}</Button>
                  <Button type="button" variant="primary" className="min-h-[44px]" onClick={onClose}>{isEnglish ? "Done" : "Concluir"}</Button>
                </div>
              </div>
            )}
            {!appliedActivityId && effectiveMusicBrainzSuggestion?.matched && effectiveMusicBrainzSuggestion.before && effectiveMusicBrainzSuggestion.after && effectiveMusicBrainzSuggestion.patch && (
              <div className="mt-3 grid gap-2">
                <div className="rounded-[10px] border border-accent/30 bg-accent/10 p-3" data-testid="musicbrainz-proposal-headline" aria-live="polite">
                  <div className="flex items-start gap-2">
                    <Sparkles size={17} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="m-0 text-sm font-semibold text-text">
                        {isEnglish ? "Data found in MusicBrainz" : "Dados encontrados no MusicBrainz"}
                      </p>
                      <p className="mt-1 mb-0 text-xs leading-relaxed text-text-muted">
                        {(isEnglish ? "Confidence: " : "Confiança: ")}{effectiveMusicBrainzSuggestion.confidence === "high" ? (isEnglish ? "high" : "alta") : (isEnglish ? "medium" : "média")}
                        {` · ${isEnglish ? "Album used" : "Álbum usado"}: ${effectiveMusicBrainzSuggestion.attempted?.album_used || effectiveMusicBrainzSuggestion.after.album || "—"}`}
                        {typeof effectiveMusicBrainzSuggestion.attempted?.title_similarity === "number" && (
                          <>
                            <br />
                            {isEnglish ? "Title similarity" : "Título semelhante"}: {effectiveMusicBrainzSuggestion.attempted.title_similarity}%
                          </>
                        )}
                        {effectiveMusicBrainzSuggestion.attempted?.local_duration_ms !== undefined && effectiveMusicBrainzSuggestion.attempted.catalog_duration_ms !== undefined && <><br />{isEnglish ? "Duration difference" : "Diferença de duração"}: {Math.abs(effectiveMusicBrainzSuggestion.attempted.local_duration_ms - effectiveMusicBrainzSuggestion.attempted.catalog_duration_ms) / 1000} s ({isEnglish ? "30 s limit" : "limite 30 s"})</>}
                      </p>
                    </div>
                  </div>
                </div>

                {effectiveMusicBrainzSuggestion.releaseOptions && effectiveMusicBrainzSuggestion.releaseOptions.length > 0 && (
                  <MusicBrainzReleaseList
                    options={effectiveMusicBrainzSuggestion.releaseOptions}
                    selectedReleaseId={selectedMbReleaseId}
                    isEnglish={isEnglish}
                    onSelect={(opt: MusicBrainzReleaseOption) => {
                      setSelectedMbReleaseId(opt.releaseId);
                      const nextEffective = applyReleaseOptionToSuggestion(
                        musicBrainzSuggestion,
                        opt.releaseId,
                        Boolean(single?.has_cover),
                      );
                      const nextChanges = getMusicBrainzFieldChanges(nextEffective);
                      setMusicBrainzSelected((prev) => {
                        const updated: Record<string, boolean> = {};
                        for (const { key, before } of nextChanges) {
                          if (key === "album" || key === "albumArtist" || key === "year" || key === "trackNumber" || key === "discNumber") {
                            updated[key] = true;
                          } else if (key === "coverRef") {
                            updated[key] = prev[key] ?? !single?.has_cover;
                          } else {
                            updated[key] = prev[key] ?? (before === null || before === undefined || before === "");
                          }
                        }
                        return updated;
                      });
                    }}
                  />
                )}

                {musicBrainzChanges.length > 0 && (
                  <div className="grid gap-1.5" aria-label="Campos que serão atualizados">
                    {musicBrainzChanges.map(({ key, label, before, after }) => (
                      <label key={key} className="flex min-h-[44px] min-w-0 cursor-pointer items-start gap-2 rounded-[8px] border border-border bg-bg px-2.5 py-2 text-xs">
                        <input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-accent" checked={Boolean(musicBrainzSelected[key])} onChange={(event) => setMusicBrainzSelected((current) => ({ ...current, [key]: event.target.checked }))} aria-label={`${isEnglish ? "Apply" : "Aplicar"} ${label}`} />
                        <span className="grid min-w-0 flex-1 gap-1">
                        <span className="font-medium text-text-muted">{label}</span>
                        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 break-words">
                          <span className="text-text-muted line-through">{formatMusicBrainzValue(before)}</span>
                          <ArrowRight size={13} className="shrink-0 text-text-muted" aria-hidden="true" />
                          <strong className="rounded-[5px] border border-accent/25 bg-accent/10 px-1.5 py-0.5 font-semibold text-accent">
                            {formatMusicBrainzValue(after)}
                          </strong>
                          {key === "coverRef" && effectiveMusicBrainzSuggestion.patch?.coverRef && <>
                            {single?.coverRef && <img src={single.coverRef} alt={isEnglish ? "Current cover" : "Capa atual"} className="h-10 w-10 rounded object-cover" />}
                            <ArrowRight size={13} className="shrink-0 text-text-muted" aria-hidden="true" />
                            <img src={effectiveMusicBrainzSuggestion.patch.coverRef} alt={isEnglish ? "New MusicBrainz cover" : "Nova capa do MusicBrainz"} className="h-10 w-10 rounded object-cover" onLoad={(event) => setNewCoverDimensions(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight} px`)} />
                            {newCoverDimensions && <small className="text-text-muted">{newCoverDimensions}</small>}
                          </>}
                        </div>
                        {key === "coverRef" ? (single?.has_cover ? <small className="text-text-muted">{isEnglish ? "replaces current cover" : "substitui a capa atual"}</small> : <small className="text-accent">{isEnglish ? "fills missing cover" : "preenche capa ausente"}</small>) : before === null || before === undefined || before === "" ? <small className="text-accent">{isEnglish ? "fills empty field" : "preenche campo vazio"}</small> : key === "title" ? <small className="text-accent">{isEnglish ? "adjusted" : "ajustado"}</small> : <small className="text-text-muted">{isEnglish ? "replaces your value" : "substitui o que você escreveu"}</small>}
                        </span>
                      </label>
                    ))}
                  </div>
                )}

                {unchangedCount > 0 && <details className="rounded-[8px] border border-border px-3 py-2 text-xs text-text-muted">
                  <summary className="cursor-pointer">{isEnglish ? `${unchangedCount} fields already correct` : `${unchangedCount} campos já estão corretos`}</summary>
                  <ul className="mb-0 mt-2 grid gap-1 pl-4">{MUSICBRAINZ_COMPARISON_FIELDS.filter(([key]) => effectiveMusicBrainzSuggestion.before?.[key] === effectiveMusicBrainzSuggestion.after?.[key]).map(([, label]) => <li key={label}>{label}</li>)}</ul>
                </details>}
                <p className="m-0 text-xs text-text-muted">{isEnglish ? "Nothing has been saved yet. The file name will not change." : "Nada foi gravado ainda. O nome do arquivo não muda."}</p>

                <div className="grid grid-cols-2 gap-2">
                <Button type="button" variant="secondary" className="min-h-[44px]" onClick={() => { setMusicBrainzSuggestion(null); setSelectedMbReleaseId(null); setMusicBrainzSelected({}); }}>
                  {isEnglish ? "Cancel" : "Cancelar"}
                </Button>
                <Button
                  type="button"
                  className="min-h-[44px]"
                  disabled={saving || musicBrainzBusy || selectedCount === 0}
                  onClick={async () => {
                    setSaving(true);
                    setSubmitError(null);
                    try {
                      const selectedChanges = musicBrainzChanges.filter(({ key }) => musicBrainzSelected[key]);
                      const partialPatch = Object.fromEntries(selectedChanges.map(({ key }) => [key, effectiveMusicBrainzSuggestion.patch![key as keyof TrackTagsPatch]])) as TrackTagsPatch;
                      const activityId = await onSaveSingle(single.id, partialPatch);
                      if (partialPatch.title !== undefined) setTitle(partialPatch.title);
                      if (partialPatch.artist !== undefined) setArtist(partialPatch.artist);
                      if (partialPatch.album !== undefined) setAlbum(partialPatch.album);
                      if (partialPatch.albumArtist !== undefined) setAlbumArtist(partialPatch.albumArtist);
                      if (partialPatch.year !== undefined) setYearText(partialPatch.year === null ? "" : String(partialPatch.year));
                      if (partialPatch.trackNumber !== undefined) setTrackNumText(partialPatch.trackNumber === null ? "" : String(partialPatch.trackNumber));
                      if (partialPatch.coverRef !== undefined) {
                        setCoverRef(partialPatch.coverRef ?? "");
                        clearDecodedCoverCache();
                        bumpCoverVersion([single.id]);
                        window.dispatchEvent(new CustomEvent("udeck:covers-updated", { detail: { trackIds: [single.id] } }));
                      }
                      setAppliedChanges(selectedChanges);
                      setAppliedActivityId(activityId ?? "saved");
                    } catch (err) {
                      setSubmitError(err instanceof Error ? err.message : "Não foi possível aplicar os dados.");
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  {saving ? (isEnglish ? "Applying…" : "Aplicando…") : (isEnglish ? `Apply ${selectedCount} changes` : `Aplicar ${selectedCount} ${selectedCount === 1 ? "alteração" : "alterações"}`)}
                </Button>
                </div>
              </div>
            )}
          </section>
        )}

        {!appliedActivityId && (
          <>
            <section className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="m-0 text-[12px] font-semibold tracking-normal text-text">Faixa</h3>
                <span className="text-[11px] text-text-muted">Gravado no arquivo</span>
              </div>

              {!isBulk && (
                <div>
                  <Label htmlFor={`${baseId}-title`}>Título</Label>
                  <Input
                    ref={titleInputRef}
                    id={`${baseId}-title`}
                    type="text"
                    value={title}
                    aria-invalid={Boolean(errors.title)}
                    placeholder="Título da faixa"
                    onChange={(e) => {
                      markDirty("title");
                      setTitle(e.target.value);
                      setMbQueryTitle(e.target.value);
                      setMbQueryCustom(false);
                    }}
                  />
                  {errors.title && <small className="field-error mt-1 block">{errors.title}</small>}
                </div>
              )}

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
                    setMbQueryArtist(val);
                    setMbQueryCustom(false);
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
                    setMbQueryAlbum(val);
                    setMbQueryCustom(false);
                  }}
                />
              </div>

              <div className={isBulk ? "grid grid-cols-1 gap-3" : "grid grid-cols-2 gap-3"}>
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

                {!isBulk && (
                  <div>
                    <Label htmlFor={`${baseId}-track-num`}>Faixa</Label>
                    <Input
                      id={`${baseId}-track-num`}
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      value={trackNumText}
                      aria-invalid={Boolean(errors.trackNumber)}
                      placeholder="1"
                      onChange={(e) => {
                        markDirty("trackNumber");
                        setTrackNumText(e.target.value);
                      }}
                    />
                    {errors.trackNumber && <small className="field-error mt-1 block">{errors.trackNumber}</small>}
                  </div>
                )}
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

              {coverSearchOpen ? (
                <div className="overflow-hidden rounded-[12px] border border-border bg-surface">
                  <CoverSearchPanel
                    album={album.trim() || single?.album || ""}
                    artist={albumArtist.trim() || artist.trim() || single?.artist || ""}
                    trackIds={tracks.map((t) => t.id)}
                    onBack={() => setCoverSearchOpen(false)}
                    onSelectCover={(cand) => {
                      setConfirmDiscardOpen(false);
                      setPendingCover({
                        previewUrl: cand.preview_url,
                        sourceUrl: cand.full_url,
                      });
                      setCoverRef(cand.full_url);
                      setCoverSearchOpen(false);
                    }}
                  />
                </div>
              ) : (
                <div className="flex items-center gap-3">
                  <div
                    className="relative grid h-24 w-24 shrink-0 place-items-center overflow-hidden rounded-[10px] border border-border-strong bg-bg text-text-muted"
                    aria-label={pendingCover || single?.has_cover || single?.coverRef ? "Capa presente" : "Sem capa"}
                  >
                    {pendingCover ? (
                      <img
                        src={pendingCover.previewUrl}
                        alt="Prévia da nova capa"
                        data-testid="tag-editor-cover-preview"
                        className="h-full w-full object-cover"
                      />
                    ) : single?.coverRef ? (
                      <CoverImage
                        src={toCoverSizeUrl(single.coverRef, "thumb")}
                        alt="Capa atual"
                        className="h-full w-full object-cover"
                        fallback={<Disc3 size={28} className="text-text-muted" />}
                      />
                    ) : (
                      <Disc3 size={28} className={single?.has_cover ? "text-accent" : "text-text-muted"} />
                    )}
                  </div>
                  <div className="grid gap-1.5">
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        type="button"
                        variant="secondary"
                        data-testid="tag-editor-replace-cover-btn"
                        className="inline-flex items-center gap-2"
                        onClick={() => {
                          setConfirmDiscardOpen(false);
                          setCoverSearchOpen(true);
                        }}
                      >
                        <Search size={15} />
                        <span>Substituir capa</span>
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        data-testid="tag-editor-pick-local-cover-btn"
                        className="inline-flex items-center gap-2"
                        onClick={() => {
                          setConfirmDiscardOpen(false);
                          coverFileInputRef.current?.click();
                        }}
                      >
                        <FolderOpen size={15} />
                        <span>Arquivo</span>
                      </Button>
                    </div>
                    <input
                      ref={coverFileInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      data-testid="tag-editor-cover-file-input"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        const reader = new FileReader();
                        reader.onload = () => {
                          if (typeof reader.result !== "string") return;
                          setPendingCover({
                            previewUrl: reader.result,
                            localBytesBase64: reader.result,
                          });
                          setCoverRef(`cover://local-${Date.now()}`);
                        };
                        reader.readAsDataURL(file);
                        e.target.value = "";
                      }}
                    />
                    {pendingCover && (
                      <span className="text-[11px] text-accent" data-testid="tag-editor-cover-ready">
                        Prévia pronta — clique em Salvar para gravar
                      </span>
                    )}
                  </div>
                </div>
              )}
            </section>

            {submitError && (
              <p
                className={`${submitError === "Salvo" ? "text-text-muted" : "field-error"} m-0`}
                role={submitError === "Salvo" ? "status" : "alert"}
                aria-live="polite"
              >
                {submitError}
              </p>
            )}
          </>
        )}
          </div>

          {!appliedActivityId && !(!isBulk && musicBrainzSuggestion?.matched) && (
            <DrawerFooter>
              <Button type="button" variant="secondary" onClick={requestClose} disabled={saving}>
                Cancelar
              </Button>
              <Button type="submit" variant="primary" disabled={!isDirty || saving}>
                {saving ? "Salvando..." : "Salvar"}
              </Button>
            </DrawerFooter>
          )}
        </form>
      </DrawerContent>
    </Drawer>
  );
}
