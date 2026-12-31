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
import { ArrowRight, Disc3, Plus, RotateCcw, SlidersHorizontal, Sparkles, X } from "lucide-react";
import { CoverImage } from "@/components/CoverImage";
import { Button } from "@/components/ui/button";
import { ClearableInput } from "@/components/ui/ClearableInput";
import { clearDecodedCoverCache } from "@/components/DeferredCover";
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
import { scrollFocusedFieldIntoView, useKeyboardViewport } from "@/hooks/useKeyboardViewport";
import { bumpCoverVersion } from "@/lib/media";

interface TrackTagEditorDrawerProps {
  tracks: Track[];
  suggestMetadata: (field: MetadataSuggestField, query: string) => Promise<string[]>;
  onClose: () => void;
  section?: "all" | "info";
  onOpenSuggestedCover?: (coverUrl: string, label: string) => void;
  onSaveSingle: (trackId: string, patch: TrackTagsPatch) => Promise<string | null | void>;
  onUndoSingle?: (activityId: string) => Promise<void>;
  suggestMusicBrainzMetadata?: (
    trackId: string,
    overrides?: { title?: string; artist?: string; album?: string; forceRefresh?: boolean },
  ) => Promise<MusicBrainzMetadataSuggestion>;
  onRequestBulkConfirm: (plan: BulkEditPlan, tracks: Track[]) => void;
}

type BatchFieldKey = "artist" | "albumArtist" | "album" | "year" | "genre";
type BatchFieldState = "keep" | "change" | "clear";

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
  _hasExistingCover: boolean,
): MusicBrainzMetadataSuggestion | null {
  if (!suggestion?.matched || !suggestion.after || !suggestion.patch) return suggestion;
  if (!selectedReleaseId || !suggestion.releaseOptions?.length) return suggestion;
  const opt = suggestion.releaseOptions.find((r) => r.releaseId === selectedReleaseId);
  if (!opt) return suggestion;

  const nextAlbum = opt.title;
  const nextAlbumArtist = opt.albumArtist || suggestion.after.albumArtist;
  const nextYear = opt.year ?? suggestion.after.year ?? null;
  const nextTrackNum = opt.trackNumber ?? null;
  const nextDiscNum = opt.discNumber ?? suggestion.after.discNumber ?? null;
  const nextCoverRef = opt.coverUrl ?? null;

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
  section = "all",
  onOpenSuggestedCover,
}: TrackTagEditorDrawerProps) {
  const isDesktop = useMediaQuery("(min-width: 768px)");
  const direction = isDesktop ? "right" : "bottom";
  const { keyboardOpen, viewportHeight, keyboardInset } = useKeyboardViewport(!isDesktop);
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
  const sharedDiscNum = useMemo(
    () => resolveSharedValue(tracks, (t) => t.discNumber ?? t.disc_number ?? null),
    [tracks],
  );
  const sharedGenre = useMemo(() => resolveSharedValue(tracks, (t) => t.genre ?? ""), [tracks]);
  const sharedLabels = useMemo(() => {
    if (tracks.length === 0) return { mixed: false, value: [] as string[] };
    const first = normalizeLabelsList(tracks[0]?.labels);
    const firstKey = first.join("\0");
    const allSame = tracks.every((t) => normalizeLabelsList(t.labels).join("\0") === firstKey);
    return allSame ? { mixed: false, value: first } : { mixed: true, value: [] as string[] };
  }, [tracks]);

  const hasAnyArtist = useMemo(() => tracks.some((t) => (t.artist ?? "").trim().length > 0), [tracks]);
  const hasAnyAlbumArtist = useMemo(
    () => tracks.some((t) => (t.albumArtist ?? t.album_artist ?? "").trim().length > 0),
    [tracks],
  );
  const hasAnyAlbum = useMemo(() => tracks.some((t) => (t.album ?? "").trim().length > 0), [tracks]);
  const hasAnyYear = useMemo(() => tracks.some((t) => t.year !== null && t.year !== undefined), [tracks]);
  const hasAnyGenre = useMemo(() => tracks.some((t) => (t.genre ?? "").trim().length > 0), [tracks]);
  const hasAnyLabels = useMemo(() => tracks.some((t) => (t.labels ?? []).length > 0), [tracks]);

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
  const initialDiscNumText =
    sharedDiscNum.mixed || sharedDiscNum.value === null || sharedDiscNum.value === undefined
      ? ""
      : String(sharedDiscNum.value);
  const initialGenre = sharedGenre.mixed ? "" : sharedGenre.value ?? "";
  const initialLabels = useMemo(() => (isBulk ? [] : [...(single?.labels ?? [])]), [isBulk, single]);

  const [title, setTitle] = useState<string>(initialTitle);
  const [artist, setArtist] = useState<string>(initialArtist);
  const [albumArtist, setAlbumArtist] = useState<string>(initialAlbumArtist);
  const [album, setAlbum] = useState<string>(initialAlbum);
  const [yearText, setYearText] = useState<string>(initialYearText);
  const [trackNumText, setTrackNumText] = useState<string>(initialTrackNumText);
  const [discNumText, setDiscNumText] = useState<string>(initialDiscNumText);
  const [genre, setGenre] = useState<string>(initialGenre);
  const [labels, setLabels] = useState<string[]>(initialLabels);
  const [addLabels, setAddLabels] = useState<string[]>([]);
  const [labelDraft, setLabelDraft] = useState<string>("");
  const [batchStates, setBatchStates] = useState<Record<BatchFieldKey, BatchFieldState>>({
    artist: "keep",
    albumArtist: "keep",
    album: "keep",
    year: "keep",
    genre: "keep",
  });
  const [labelsBatchState, setLabelsBatchState] = useState<BatchFieldState>("keep");
  const [errors, setErrors] = useState<Partial<Record<keyof TrackTagsPatch, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [writeToFile, setWriteToFile] = useState(true);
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
  const [mbAttempt, setMbAttempt] = useState(1);
  const mbRequestSeqRef = useRef(0);
  const lastMbParamsKeyRef = useRef<string | null>(null);
  const mbAttemptTimersRef = useRef<number[]>([]);

  const clearMbTimers = () => {
    for (const timerId of mbAttemptTimersRef.current) {
      window.clearTimeout(timerId);
    }
    mbAttemptTimersRef.current = [];
  };

  const tracksKey = useMemo(() => tracks.map((t) => t.id).join("\0"), [tracks]);

  useEffect(() => {
    mbRequestSeqRef.current += 1;
    clearMbTimers();
    lastMbParamsKeyRef.current = null;
    setTitle(initialTitle);
    setArtist(initialArtist);
    setAlbumArtist(initialAlbumArtist);
    setAlbum(initialAlbum);
    setYearText(initialYearText);
    setTrackNumText(initialTrackNumText);
    setDiscNumText(initialDiscNumText);
    setGenre(initialGenre);
    setLabels(initialLabels);
    setAddLabels([]);
    setLabelDraft("");
    setBatchStates({
      artist: "keep",
      albumArtist: "keep",
      album: "keep",
      year: "keep",
      genre: "keep",
    });
    setLabelsBatchState("keep");
    setErrors({});
    setSubmitError(null);
    setSaving(false);
    setWriteToFile(true);
    setConfirmDiscardOpen(false);
    setMusicBrainzSuggestion(null);
    setMusicBrainzSelected({});
    setAppliedActivityId(null);
    setAppliedChanges([]);
    setNewCoverDimensions(null);
    setMbTuneOpen(false);
    setMbQueryTitle(initialTitle);
    setMbQueryArtist(initialArtist);
    setMbQueryAlbum(initialAlbum);
    setMbQueryCustom(false);
    setMbAttempt(1);
    setMusicBrainzBusy(false);
    setSelectedMbReleaseId(null);
    // Reset form and MusicBrainz state only when the selected track(s) change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracksKey]);

  useEffect(() => {
    if (mbQueryCustom) return;
    setMbQueryTitle(title);
    setMbQueryArtist(artist);
    setMbQueryAlbum(album);
  }, [title, artist, album, mbQueryCustom]);

  useEffect(() => {
    return () => {
      mbRequestSeqRef.current += 1;
      clearMbTimers();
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
    if (isBulk) {
      const anyFieldDirty = Object.values(batchStates).some((state) => state !== "keep");
      const anyLabelsDirty = labelsBatchState !== "keep" || pendingLabel.length > 0;
      return anyFieldDirty || anyLabelsDirty;
    }
    if (labelsDirty) return true;
    return (
      title !== initialTitle ||
      artist !== initialArtist ||
      albumArtist !== initialAlbumArtist ||
      album !== initialAlbum ||
      yearText !== initialYearText ||
      trackNumText !== initialTrackNumText ||
      discNumText !== initialDiscNumText ||
      genre !== initialGenre
    );
  }, [
    labelsDirty,
    isBulk,
    batchStates,
    labelsBatchState,
    pendingLabel,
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
    discNumText,
    initialDiscNumText,
    genre,
    initialGenre,
  ]);

  const handleBatchFieldChange = (
    field: BatchFieldKey,
    nextVal: string,
    initialVal: string,
    isMixed: boolean,
    hasAny: boolean,
    setter: (val: string) => void,
  ) => {
    setConfirmDiscardOpen(false);
    setter(nextVal);
    if (!isBulk) {
      return;
    }
    setBatchStates((prev) => {
      const current = prev[field];
      if (nextVal === "") {
        const nextState: BatchFieldState =
          current === "clear" ? "clear" : !isMixed && hasAny ? "clear" : "keep";
        return { ...prev, [field]: nextState };
      }
      if (current !== "clear" && !isMixed && nextVal === initialVal) {
        return { ...prev, [field]: "keep" };
      }
      return { ...prev, [field]: "change" };
    });
  };

  const handleBatchClear = (field: BatchFieldKey, setter: (val: string) => void) => {
    setConfirmDiscardOpen(false);
    setter("");
    setBatchStates((prev) => ({ ...prev, [field]: "clear" }));
  };

  const handleBatchRestore = (field: BatchFieldKey, initialVal: string, setter: (val: string) => void) => {
    setConfirmDiscardOpen(false);
    setter(initialVal);
    setBatchStates((prev) => ({ ...prev, [field]: "keep" }));
    setErrors((prev) => {
      if (!(field in prev)) return prev;
      const next = { ...prev };
      delete next[field as keyof TrackTagsPatch];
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

  const renderBatchActionButton = (
    field: BatchFieldKey,
    label: string,
    initialVal: string,
    hasAny: boolean,
    setter: (val: string) => void,
  ) => {
    if (!isBulk) return null;
    const state = batchStates[field];
    if (state === "keep") {
      if (!hasAny) return null;
      return (
        <Button
          type="button"
          variant="secondary"
          className="h-10 w-10 shrink-0 p-0 text-text-muted hover:text-warning"
          aria-label={`Limpar ${label}`}
          title={`Limpar ${label}`}
          onClick={() => handleBatchClear(field, setter)}
        >
          <X size={15} aria-hidden="true" />
        </Button>
      );
    }
    return (
      <Button
        type="button"
        variant="secondary"
        className="h-10 w-10 shrink-0 p-0 text-text-muted hover:text-text"
        aria-label={`Restaurar ${label}`}
        title={`Restaurar ${label}`}
        onClick={() => handleBatchRestore(field, initialVal, setter)}
      >
        <RotateCcw size={15} aria-hidden="true" />
      </Button>
    );
  };

  const getBatchInputProps = (field: BatchFieldKey, isMixed: boolean, defaultPlaceholder: string) => {
    if (!isBulk) {
      return {
        placeholder: defaultPlaceholder,
        className: undefined,
        "data-batch-state": undefined,
      };
    }
    const state = batchStates[field];
    return {
      placeholder:
        state === "clear"
          ? "Será removido"
          : state === "keep" && isMixed
            ? "Vários valores"
            : defaultPlaceholder,
      className:
        state === "change"
          ? "border-accent bg-accent/10 text-accent font-medium"
          : state === "clear"
            ? "border-warning bg-warning/10 placeholder:text-warning"
            : undefined,
      "data-batch-state": state,
    };
  };

  const addLabelValue = (raw: string) => {
    const clean = normalizeTagText(raw);
    if (!clean) return;
    setConfirmDiscardOpen(false);
    if (isBulk) {
      setAddLabels((prev) => normalizeLabelsList([...prev, clean]));
      setLabelsBatchState("change");
    } else {
      setLabels((prev) => normalizeLabelsList([...prev, clean]));
    }
    setLabelDraft("");
  };

  const submitForm = async () => {
    setSubmitError(null);

    const parsedYear = yearText.trim() === "" ? null : Number(yearText.trim());
    const parsedTrackNum = trackNumText.trim() === "" ? null : Number(trackNumText.trim());
    const parsedDiscNum = discNumText.trim() === "" ? null : Number(discNumText.trim());

    const localErrors: Partial<Record<keyof TrackTagsPatch, string>> = {};
    if (yearText.trim() !== "" && (!Number.isInteger(parsedYear) || Number.isNaN(parsedYear))) {
      localErrors.year = "Ano inválido.";
    }
    if (trackNumText.trim() !== "" && (!Number.isInteger(parsedTrackNum) || Number.isNaN(parsedTrackNum))) {
      localErrors.trackNumber = "Número da faixa inválido.";
    }
    if (discNumText.trim() !== "" && (!Number.isInteger(parsedDiscNum) || Number.isNaN(parsedDiscNum))) {
      localErrors.discNumber = "Número do disco inválido.";
    }

    const effectiveLabels = pendingLabel
      ? normalizeLabelsList([...labels, pendingLabel])
      : labels;
    const effectiveAddLabels = pendingLabel
      ? normalizeLabelsList([...addLabels, pendingLabel])
      : addLabels;

    const patch: TrackTagsPatch = {};
    if (!writeToFile) {
      patch.writeToFile = false;
    }
    if (!isBulk) {
      patch.title = title;
      patch.artist = artist;
      patch.albumArtist = albumArtist;
      patch.album = album;
      patch.year = parsedYear;
      patch.trackNumber = parsedTrackNum;
      patch.discNumber = parsedDiscNum;
      if (section !== "info") {
        patch.genre = genre;
        patch.labels = effectiveLabels;
      }
    } else {
      if (batchStates.artist === "clear") patch.artist = "";
      else if (batchStates.artist === "change") patch.artist = artist;

      if (batchStates.albumArtist === "clear") patch.albumArtist = "";
      else if (batchStates.albumArtist === "change") patch.albumArtist = albumArtist;

      if (batchStates.album === "clear") patch.album = "";
      else if (batchStates.album === "change") patch.album = album;

      if (batchStates.year === "clear") patch.year = null;
      else if (batchStates.year === "change") patch.year = parsedYear;

      if (section !== "info") {
        if (batchStates.genre === "clear") patch.genre = "";
        else if (batchStates.genre === "change") patch.genre = genre;

        if (labelsBatchState === "clear") patch.labels = [];
      }
    }

    const validation = validateTrackTagsPatch(patch);
    const mergedErrors = { ...validation.errors, ...localErrors };
    if (Object.keys(mergedErrors).length > 0) {
      setErrors(mergedErrors);
      return;
    }
    setErrors({});

    if (isBulk) {
      const bulkAddLabels = labelsBatchState === "clear" ? [] : effectiveAddLabels;
      onRequestBulkConfirm(
        {
          trackIds: tracks.map((t) => t.id),
          patch,
          ...(bulkAddLabels.length > 0 ? { addLabels: bulkAddLabels } : {}),
        },
        tracks,
      );
      return;
    }

    setSaving(true);
    try {
      await onSaveSingle(single.id, patch);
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
      if (patch.discNumber !== undefined) setDiscNumText(patch.discNumber === null ? "" : String(patch.discNumber));
      if (patch.genre !== undefined) setGenre(patch.genre ?? "");
      setSubmitError(null);
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Não foi possível salvar as tags.");
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!keyboardOpen || typeof document === "undefined") return;
    const active = document.activeElement;
    if (formRef.current?.contains(active)) {
      scrollFocusedFieldIntoView(active);
    }
  }, [keyboardOpen, viewportHeight]);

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
        data-keyboard-open={keyboardOpen ? "true" : undefined}
        className={keyboardOpen ? "is-keyboard-open" : undefined}
        style={
          keyboardOpen && viewportHeight !== null
            ? { maxHeight: `${viewportHeight}px`, bottom: `${keyboardInset}px` }
            : undefined
        }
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
        <DrawerHeader
          data-compact={keyboardOpen ? "true" : undefined}
          className={keyboardOpen ? "is-compact px-3 py-1.5" : undefined}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <DrawerTitle>Editar tags</DrawerTitle>
                {isDirty && (
                  <span className="text-[11px] font-medium text-warning">Alterações não salvas</span>
                )}
              </div>
              {!keyboardOpen && (
                <DrawerDescription title={descriptionText}>{descriptionText}</DrawerDescription>
              )}
            </div>
            <button
              type="button"
              className={
                keyboardOpen
                  ? "icon-button inline-grid min-h-[36px] min-w-[36px] shrink-0 place-items-center rounded-[10px] border-0"
                  : "icon-button inline-grid min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-[10px] border-0"
              }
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
          onFocus={(e) => scrollFocusedFieldIntoView(e.target)}
          onSubmit={(e) => {
            e.preventDefault();
            void submitForm();
          }}
        >
          <div className={keyboardOpen ? "flex-1 space-y-3 overflow-y-auto p-3 pb-5" : "flex-1 space-y-5 overflow-y-auto p-4"}>
        {!isBulk && suggestMusicBrainzMetadata && (
          <section className="mb-panel-transition rounded-[12px] border border-border bg-surface p-3" aria-label="Sugestão do MusicBrainz">
            {(() => {
              const cancelMusicBrainzSearch = () => {
                mbRequestSeqRef.current += 1;
                clearMbTimers();
                setMusicBrainzBusy(false);
                setMbAttempt(1);
                setSubmitError(null);
              };

              const runMusicBrainzSearch = async (forceRefresh = false) => {
                if (!single || !suggestMusicBrainzMetadata) return;
                const reqId = ++mbRequestSeqRef.current;
                clearMbTimers();
                const searchTitle = (mbQueryCustom ? mbQueryTitle : title).trim();
                const searchArtist = (mbQueryCustom ? mbQueryArtist : artist).trim();
                const searchAlbum = (mbQueryCustom ? mbQueryAlbum : album).trim();
                const paramsKey = JSON.stringify([single.id, searchTitle, searchArtist, searchAlbum]);
                const paramsChanged = lastMbParamsKeyRef.current !== null && lastMbParamsKeyRef.current !== paramsKey;
                lastMbParamsKeyRef.current = paramsKey;
                const effectiveForce = forceRefresh || paramsChanged;

                setMbAttempt(1);
                setMusicBrainzBusy(true);
                setMusicBrainzSuggestion(null);
                setAppliedActivityId(null);
                setNewCoverDimensions(null);
                setSubmitError(null);
                mbAttemptTimersRef.current = [
                  window.setTimeout(() => { if (mbRequestSeqRef.current === reqId) setMbAttempt(2); }, 1200),
                  window.setTimeout(() => { if (mbRequestSeqRef.current === reqId) setMbAttempt(3); }, 3400),
                  window.setTimeout(() => { if (mbRequestSeqRef.current === reqId) setMbAttempt(4); }, 7600),
                ];
                try {
                  const timeoutPromise = new Promise<never>((_, reject) => {
                    const tid = window.setTimeout(() => reject(new Error("Tempo esgotado ao consultar o MusicBrainz.")), 20_000);
                    mbAttemptTimersRef.current.push(tid);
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
                    clearMbTimers();
                    setMusicBrainzBusy(false);
                    setMbAttempt(1);
                  }
                }
              };
              const showTuner = mbTuneOpen;
              const compactErrorText = musicBrainzSuggestion && !musicBrainzSuggestion.matched
                ? (musicBrainzSuggestion.failure?.reason === "duration_mismatch"
                    ? (isEnglish
                        ? `Duration mismatch: ${formatMusicBrainzValue((musicBrainzSuggestion.failure.local_duration_ms ?? 0) / 1000)} s vs ${musicBrainzSuggestion.failure.catalog_durations_ms?.map((n) => `${(n / 1000).toFixed(1)} s`).join(", ") || "—"} (30 s limit).`
                        : `Duração fora do limite: ${((musicBrainzSuggestion.failure.local_duration_ms ?? 0) / 1000).toFixed(1)} s vs ${musicBrainzSuggestion.failure.catalog_durations_ms?.map((n) => `${(n / 1000).toFixed(1)} s`).join(", ") || "—"} (limite 30 s).`)
                    : musicBrainzSuggestion.failure?.reason === "ambiguous_track"
                      ? (isEnglish ? "More than one track could match." : "Mais de uma faixa pode corresponder.")
                      : musicBrainzSuggestion.failure?.reason === "catalog_unavailable"
                        ? (musicBrainzSuggestion.failure.catalog_status === 503 || musicBrainzSuggestion.failure.catalog_status === 429
                            ? (isEnglish
                                ? `MusicBrainz busy (HTTP ${musicBrainzSuggestion.failure.catalog_status}).`
                                : `MusicBrainz ocupado (HTTP ${musicBrainzSuggestion.failure.catalog_status}).`)
                            : (isEnglish
                                ? `MusicBrainz unavailable${musicBrainzSuggestion.failure.catalog_status ? ` (HTTP ${musicBrainzSuggestion.failure.catalog_status})` : ""}.`
                                : `MusicBrainz indisponível${musicBrainzSuggestion.failure.catalog_status ? ` (HTTP ${musicBrainzSuggestion.failure.catalog_status})` : ""}.`))
                        : musicBrainzSuggestion.failure?.reason === "no_track_match"
                          ? (isEnglish ? "No matching track found." : "Nenhuma faixa correspondente encontrada.")
                          : musicBrainzSuggestion.failure?.reason === "ambiguous_album"
                            ? (isEnglish ? "More than one album could match." : "Mais de um álbum parecido pode corresponder.")
                            : musicBrainzSuggestion.failure?.reason === "incomplete_metadata"
                              ? (isEnglish ? "Missing fields for a safe search." : "Faltam dados para fazer uma busca segura.")
                              : (isEnglish ? "No matching album found." : "Nenhum álbum correspondente encontrado."))
                : "";
              return (
                <>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="primary"
                      className="min-h-[44px] flex-1"
                      disabled={musicBrainzBusy || saving}
                      onClick={(event) => {
                        event.stopPropagation();
                        void runMusicBrainzSearch(false);
                      }}
                    >
                      {isEnglish ? "Search data" : "Buscar dados"}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      className={`min-h-[44px] shrink-0 gap-1.5 px-3 text-xs${showTuner ? " border-accent text-accent" : ""}`}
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
                    <div className="mb-panel-transition mt-2.5 grid gap-2 rounded-[10px] border border-border bg-bg p-2.5" data-testid="musicbrainz-search-tuner">
                      <label className="grid gap-1 text-[11px] font-medium text-text-muted">
                        <span>{isEnglish ? "Title for MusicBrainz search" : "Título na busca MusicBrainz"}</span>
                        <ClearableInput
                          value={mbQueryTitle}
                          onChange={(val) => {
                            setMbQueryTitle(val);
                            setMbQueryCustom(true);
                          }}
                          placeholder={isEnglish ? "Song title" : "Título da faixa"}
                          ariaLabel={isEnglish ? "Title for MusicBrainz search" : "Título na busca MusicBrainz"}
                        />
                      </label>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <label className="grid gap-1 text-[11px] font-medium text-text-muted">
                          <span>{isEnglish ? "Artist for MusicBrainz search" : "Artista na busca MusicBrainz"}</span>
                          <ClearableInput
                            value={mbQueryArtist}
                            onChange={(val) => {
                              setMbQueryArtist(val);
                              setMbQueryCustom(true);
                            }}
                            placeholder={isEnglish ? "Artist (optional)" : "Artista (opcional)"}
                            ariaLabel={isEnglish ? "Artist for MusicBrainz search" : "Artista na busca MusicBrainz"}
                          />
                        </label>
                        <label className="grid gap-1 text-[11px] font-medium text-text-muted">
                          <span>{isEnglish ? "Album for MusicBrainz search" : "Álbum na busca MusicBrainz"}</span>
                          <ClearableInput
                            value={mbQueryAlbum}
                            onChange={(val) => {
                              setMbQueryAlbum(val);
                              setMbQueryCustom(true);
                            }}
                            placeholder={isEnglish ? "Album (optional)" : "Álbum (opcional)"}
                            ariaLabel={isEnglish ? "Album for MusicBrainz search" : "Álbum na busca MusicBrainz"}
                          />
                        </label>
                      </div>
                    </div>
                  )}
                  {musicBrainzBusy && (
                    <div
                      className="mb-panel-transition mt-2.5 flex items-center justify-between gap-2 rounded-[10px] border border-border bg-bg px-3 py-2"
                      data-testid="musicbrainz-searching"
                      aria-live="polite"
                    >
                      <span className="truncate text-xs font-medium text-text-muted">
                        {isEnglish
                          ? `Searching MusicBrainz · Attempt ${mbAttempt} of 4`
                          : `Consultando MusicBrainz · Tentativa ${mbAttempt} de 4`}
                      </span>
                      <Button
                        type="button"
                        variant="secondary"
                        className="min-h-[36px] shrink-0 px-2.5 text-xs"
                        onClick={cancelMusicBrainzSearch}
                      >
                        {isEnglish ? "Cancel" : "Cancelar"}
                      </Button>
                    </div>
                  )}
                  {musicBrainzSuggestion && !musicBrainzSuggestion.matched && (
                    <div
                      className="mb-panel-transition mt-2.5 flex items-center justify-between gap-2 rounded-[10px] border border-warning/40 bg-warning/10 px-3 py-2"
                      data-testid="musicbrainz-no-proposal"
                    >
                      <p className="m-0 min-w-0 flex-1 truncate text-xs font-medium text-text" title={compactErrorText}>
                        {compactErrorText}
                      </p>
                      <Button
                        type="button"
                        variant="secondary"
                        className="min-h-[36px] shrink-0 px-2.5 text-xs"
                        disabled={musicBrainzBusy || saving}
                        onClick={(event) => {
                          event.stopPropagation();
                          void runMusicBrainzSearch(true);
                        }}
                      >
                        {isEnglish ? "Try again" : "Tentar novamente"}
                      </Button>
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
                  <div className="grid min-w-0 gap-1.5" aria-label="Campos que serão atualizados">
                    {musicBrainzChanges
                      .filter(({ key }) => !(section === "info" && key === "coverRef"))
                      .map(({ key, label, before, after }) => (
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
                            {single?.coverRef && <CoverImage src={single.coverRef} alt={isEnglish ? "Current cover" : "Capa atual"} className="h-10 w-10 rounded object-cover" fallback={<Disc3 size={16} className="text-text-muted" />} />}
                            <ArrowRight size={13} className="shrink-0 text-text-muted" aria-hidden="true" />
                            <CoverImage src={effectiveMusicBrainzSuggestion.patch.coverRef} alt={isEnglish ? "New MusicBrainz cover" : "Nova capa do MusicBrainz"} className="h-10 w-10 rounded object-cover" fallback={<Disc3 size={16} className="text-text-muted" />} />
                            {newCoverDimensions && <small className="text-text-muted">{newCoverDimensions}</small>}
                          </>}
                        </div>
                        {key === "coverRef" ? (single?.has_cover ? <small className="text-text-muted">{isEnglish ? "replaces current cover" : "substitui a capa atual"}</small> : <small className="text-accent">{isEnglish ? "fills missing cover" : "preenche capa ausente"}</small>) : before === null || before === undefined || before === "" ? <small className="text-accent">{isEnglish ? "fills empty field" : "preenche campo vazio"}</small> : key === "title" ? <small className="text-accent">{isEnglish ? "adjusted" : "ajustado"}</small> : <small className="text-text-muted">{isEnglish ? "replaces your value" : "substitui o que você escreveu"}</small>}
                        </span>
                      </label>
                    ))}
                  </div>
                )}

                {section === "info" && effectiveMusicBrainzSuggestion.patch?.coverRef && onOpenSuggestedCover && (
                  <div className="flex items-center justify-between gap-2 rounded-[8px] border border-border bg-bg px-2.5 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <CoverImage
                        src={effectiveMusicBrainzSuggestion.patch.coverRef}
                        alt={isEnglish ? "Suggested cover" : "Capa sugerida"}
                        className="h-9 w-9 shrink-0 rounded object-cover"
                        fallback={<Disc3 size={16} className="text-text-muted" />}
                      />
                      <span className="truncate text-xs text-text-muted">
                        {isEnglish ? "Suggested cover available" : "Capa sugerida disponível"}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      className="min-h-[36px] shrink-0 text-xs"
                      onClick={() => {
                        const url = effectiveMusicBrainzSuggestion.patch?.coverRef;
                        if (url) {
                          onOpenSuggestedCover(url, String(effectiveMusicBrainzSuggestion.after?.album ?? "Capa sugerida"));
                        }
                      }}
                    >
                      Ver capa sugerida
                    </Button>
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
                      const partialPatch = {
                        ...(Object.fromEntries(
                          selectedChanges.map(({ key }) => [
                            key,
                            effectiveMusicBrainzSuggestion.patch![key as keyof TrackTagsPatch],
                          ]),
                        ) as TrackTagsPatch),
                        ...(writeToFile ? {} : { writeToFile: false }),
                      };
                      const activityId = await onSaveSingle(single.id, partialPatch);
                      if (partialPatch.title !== undefined) setTitle(partialPatch.title);
                      if (partialPatch.artist !== undefined) setArtist(partialPatch.artist);
                      if (partialPatch.album !== undefined) setAlbum(partialPatch.album);
                      if (partialPatch.albumArtist !== undefined) setAlbumArtist(partialPatch.albumArtist);
                      if (partialPatch.year !== undefined) setYearText(partialPatch.year === null ? "" : String(partialPatch.year));
                      if (partialPatch.trackNumber !== undefined) setTrackNumText(partialPatch.trackNumber === null ? "" : String(partialPatch.trackNumber));
                      if (partialPatch.discNumber !== undefined) setDiscNumText(partialPatch.discNumber === null ? "" : String(partialPatch.discNumber));
                      if (partialPatch.coverRef !== undefined) {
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
                <h3 className="m-0 text-[12px] font-semibold tracking-normal text-text">Identificação</h3>
                <span className="text-[11px] text-text-muted">Altera o arquivo</span>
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
                      setConfirmDiscardOpen(false);
                      setTitle(e.target.value);
                      setMbQueryTitle(e.target.value);
                      setMbQueryCustom(false);
                    }}
                  />
                  {errors.title && <small className="field-error mt-1 block">{errors.title}</small>}
                </div>
              )}

              <div>
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={`${baseId}-artist`}>Artista</Label>
                  {isBulk && batchStates.artist === "clear" && (
                    <span className="text-[11px] font-medium text-warning">Será removido</span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <TagSuggestionInput
                    id={`${baseId}-artist`}
                    value={artist}
                    suggestions={artistSuggestions}
                    {...getBatchInputProps("artist", sharedArtist.mixed, "Nome do artista")}
                    onChange={(val) => {
                      handleBatchFieldChange("artist", val, initialArtist, sharedArtist.mixed, hasAnyArtist, (next) => {
                        setArtist(next);
                        setMbQueryArtist(next);
                        setMbQueryCustom(false);
                      });
                    }}
                  />
                  {renderBatchActionButton("artist", "Artista", initialArtist, hasAnyArtist, (next) => {
                    setArtist(next);
                    setMbQueryArtist(next);
                    setMbQueryCustom(false);
                  })}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={`${baseId}-album-artist`}>Artista do álbum</Label>
                  {isBulk && batchStates.albumArtist === "clear" && (
                    <span className="text-[11px] font-medium text-warning">Será removido</span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <TagSuggestionInput
                    id={`${baseId}-album-artist`}
                    value={albumArtist}
                    suggestions={albumArtistSuggestions}
                    {...getBatchInputProps("albumArtist", sharedAlbumArtist.mixed, "Artista principal do álbum")}
                    onChange={(val) => {
                      handleBatchFieldChange(
                        "albumArtist",
                        val,
                        initialAlbumArtist,
                        sharedAlbumArtist.mixed,
                        hasAnyAlbumArtist,
                        setAlbumArtist,
                      );
                    }}
                  />
                  {renderBatchActionButton(
                    "albumArtist",
                    "Artista do álbum",
                    initialAlbumArtist,
                    hasAnyAlbumArtist,
                    setAlbumArtist,
                  )}
                </div>
              </div>
            </section>

            <section className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="m-0 text-[12px] font-semibold tracking-normal text-text">Álbum</h3>
                <span className="text-[11px] text-text-muted">Altera o arquivo</span>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={`${baseId}-album`}>Álbum</Label>
                  {isBulk && batchStates.album === "clear" && (
                    <span className="text-[11px] font-medium text-warning">Será removido</span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <TagSuggestionInput
                    id={`${baseId}-album`}
                    value={album}
                    suggestions={albumSuggestions}
                    {...getBatchInputProps("album", sharedAlbum.mixed, "Nome do álbum")}
                    onChange={(val) => {
                      handleBatchFieldChange("album", val, initialAlbum, sharedAlbum.mixed, hasAnyAlbum, (next) => {
                        setAlbum(next);
                        setMbQueryAlbum(next);
                        setMbQueryCustom(false);
                      });
                    }}
                  />
                  {renderBatchActionButton("album", "Álbum", initialAlbum, hasAnyAlbum, (next) => {
                    setAlbum(next);
                    setMbQueryAlbum(next);
                    setMbQueryCustom(false);
                  })}
                </div>
              </div>

              <div className={isBulk ? "grid grid-cols-1 gap-3" : "grid grid-cols-3 gap-2.5"}>
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor={`${baseId}-year`}>Ano</Label>
                    {isBulk && batchStates.year === "clear" && (
                      <span className="text-[11px] font-medium text-warning">Será removido</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <TagSuggestionInput
                      id={`${baseId}-year`}
                      inputMode="numeric"
                      pattern="[0-9]*"
                      value={yearText}
                      suggestions={yearSuggestions}
                      aria-invalid={Boolean(errors.year)}
                      {...getBatchInputProps("year", sharedYear.mixed, "2024")}
                      onChange={(val) => {
                        handleBatchFieldChange("year", val, initialYearText, sharedYear.mixed, hasAnyYear, setYearText);
                      }}
                    />
                    {renderBatchActionButton("year", "Ano", initialYearText, hasAnyYear, setYearText)}
                  </div>
                  {errors.year && <small className="field-error mt-1 block">{errors.year}</small>}
                </div>

                {!isBulk && (
                  <>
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
                          setConfirmDiscardOpen(false);
                          setTrackNumText(e.target.value);
                        }}
                      />
                      {errors.trackNumber && <small className="field-error mt-1 block">{errors.trackNumber}</small>}
                    </div>
                    <div>
                      <Label htmlFor={`${baseId}-disc-num`}>Disco</Label>
                      <Input
                        id={`${baseId}-disc-num`}
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        value={discNumText}
                        aria-invalid={Boolean(errors.discNumber)}
                        placeholder="1"
                        onChange={(e) => {
                          setConfirmDiscardOpen(false);
                          setDiscNumText(e.target.value);
                        }}
                      />
                      {errors.discNumber && <small className="field-error mt-1 block">{errors.discNumber}</small>}
                    </div>
                  </>
                )}
              </div>
            </section>

            {section !== "info" && (
              <>
                <section className="space-y-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="m-0 text-[12px] font-semibold tracking-normal text-text">Classificação</h3>
                <span className="text-[11px] text-text-muted">Altera o arquivo</span>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={`${baseId}-genre`}>Gênero</Label>
                  {isBulk && batchStates.genre === "clear" && (
                    <span className="text-[11px] font-medium text-warning">Será removido</span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <TagSuggestionInput
                    id={`${baseId}-genre`}
                    value={genre}
                    suggestions={genreSuggestions}
                    {...getBatchInputProps("genre", sharedGenre.mixed, "Ex.: Rock, Jazz")}
                    onChange={(val) => {
                      handleBatchFieldChange("genre", val, initialGenre, sharedGenre.mixed, hasAnyGenre, setGenre);
                    }}
                  />
                  {renderBatchActionButton("genre", "Gênero", initialGenre, hasAnyGenre, setGenre)}
                </div>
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
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={`${baseId}-label`}>Etiquetas</Label>
                  {isBulk && labelsBatchState === "clear" && (
                    <span className="text-[11px] font-medium text-warning">Será removido</span>
                  )}
                  {isBulk && labelsBatchState === "keep" && sharedLabels.mixed && (
                    <span className="text-[11px] text-text-muted">Vários valores</span>
                  )}
                  {isBulk && labelsBatchState === "keep" && !sharedLabels.mixed && sharedLabels.value.length > 0 && (
                    <span className="text-[11px] text-text">{sharedLabels.value.join(", ")}</span>
                  )}
                </div>
                <div className="flex gap-2">
                  <div className="min-w-0 flex-1">
                    <TagSuggestionInput
                      id={`${baseId}-label`}
                      value={labelDraft}
                      suggestions={labelSuggestions}
                      placeholder={
                        isBulk && labelsBatchState === "clear"
                          ? "Será removido"
                          : "Nova etiqueta..."
                      }
                      className={
                        isBulk && labelsBatchState === "clear"
                          ? "border-warning bg-warning/10 placeholder:text-warning"
                          : isBulk && labelsBatchState === "change"
                            ? "border-accent bg-accent/10 text-accent font-medium"
                            : undefined
                      }
                      data-batch-state={isBulk ? labelsBatchState : undefined}
                      aria-label="Nova etiqueta"
                      onChange={(val) => {
                        if (val.includes(",")) {
                          const parts = val.split(",");
                          for (const p of parts.slice(0, -1)) addLabelValue(p);
                          setLabelDraft(parts[parts.length - 1] ?? "");
                        } else {
                          setLabelDraft(val);
                          if (isBulk && val.trim().length > 0) {
                            setLabelsBatchState("change");
                          }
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
                  {isBulk && labelsBatchState === "keep" && hasAnyLabels && (
                    <Button
                      type="button"
                      variant="secondary"
                      className="h-11 min-h-[44px] w-11 shrink-0 p-0 text-text-muted hover:text-warning"
                      aria-label="Limpar Etiquetas"
                      title="Limpar Etiquetas"
                      onClick={() => {
                        setConfirmDiscardOpen(false);
                        setAddLabels([]);
                        setLabelDraft("");
                        setLabelsBatchState("clear");
                      }}
                    >
                      <X size={15} aria-hidden="true" />
                    </Button>
                  )}
                  {isBulk && labelsBatchState !== "keep" && (
                    <Button
                      type="button"
                      variant="secondary"
                      className="h-11 min-h-[44px] w-11 shrink-0 p-0 text-text-muted hover:text-text"
                      aria-label="Restaurar Etiquetas"
                      title="Restaurar Etiquetas"
                      onClick={() => {
                        setConfirmDiscardOpen(false);
                        setAddLabels([]);
                        setLabelDraft("");
                        setLabelsBatchState("keep");
                      }}
                    >
                      <RotateCcw size={15} aria-hidden="true" />
                    </Button>
                  )}
                </div>
                {(isBulk ? addLabels : labels).length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {(isBulk ? addLabels : labels).map((lbl) => (
                      <button
                        key={lbl}
                        type="button"
                        className={
                          isBulk && labelsBatchState === "change"
                            ? "active-filter-chip border-accent bg-accent/10 text-accent"
                            : "active-filter-chip"
                        }
                        aria-label={`Remover etiqueta ${lbl}`}
                        onClick={() => {
                          setConfirmDiscardOpen(false);
                          if (isBulk) {
                            setAddLabels((prev) => {
                              const next = prev.filter((x) => x !== lbl);
                              if (next.length === 0 && labelDraft.trim().length === 0) {
                                setLabelsBatchState("keep");
                              }
                              return next;
                            });
                          } else {
                            setLabels((prev) => prev.filter((x) => x !== lbl));
                          }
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
              </>
            )}

            <section className="rounded-[12px] border border-border bg-surface px-3.5 py-2.5">
              <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-text">Gravar no arquivo</div>
                  <div className="text-[11.5px] text-text-muted">
                    {writeToFile
                      ? "Grava as alterações nos metadados do arquivo de áudio"
                      : "Salva somente na biblioteca do Udeck, sem alterar o arquivo"}
                  </div>
                </div>
                <input
                  type="checkbox"
                  data-testid="tag-editor-write-to-file"
                  checked={writeToFile}
                  onChange={(e) => setWriteToFile(e.target.checked)}
                  className="h-4 w-4 shrink-0 cursor-pointer accent-accent"
                />
              </label>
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
            <DrawerFooter
              data-compact={keyboardOpen ? "true" : undefined}
              className={keyboardOpen ? "is-compact p-2 pb-2" : undefined}
            >
              <Button type="button" variant="secondary" onClick={requestClose} disabled={saving}>
                Cancelar
              </Button>
              <Button type="submit" variant="primary" disabled={!isDirty || saving}>
                {saving ? "Salvando..." : isBulk ? `Salvar em ${tracks.length} faixas` : "Salvar"}
              </Button>
            </DrawerFooter>
          )}
        </form>
      </DrawerContent>
    </Drawer>
  );
}
