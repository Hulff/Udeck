import { memo, useMemo, useRef, useState } from "react";
import type { AlbumCandidate, AlbumTrackItem, Track } from "@udeck/contracts";
import { ArrowLeft, Check, CheckSquare, Disc3, ImageIcon, ListPlus, Loader2, MoreVertical, Pencil, Play, Search, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { formatScorePercent } from "../../lib/score";
import { groupTracksByAlbum, type AlbumGroup } from "../../lib/libraryViews";
import { formatClock } from "../../lib/media";
import { notify } from "../../lib/notify";
import { isTauriRuntime, tauriInvoke } from "../../lib/tauriBridge";
import { CoverImage } from "../CoverImage";
import { ClearableInput } from "../ui/ClearableInput";
import { CoverSearchPanel, type CoverCandidate } from "./CoverSearchPanel";
import { MobileSheet } from "./MobileSheet";

const VIDEO_AFFIX_RE =
  /\s*[\(\[](?:official\s*(?:music\s*)?(?:video|audio|visualizer|visualiser|lyric\s*video|lyrics)?|lyric\s*video|lyrics|audio(?:\s*only)?|visualizer|visualiser|video|mv|hd|4k|1080p|hq|clipe\s*oficial|video\s*oficial|letra|mp3_\d+k?|m4a_\d+k?|explicit|clean|remaster(?:ed)?(?:\s*\d{4})?|(?:feat\.?|ft\.?|prod\.?)\s+[^\)\]]+)[\)\]]|\s*[\|｜]\s*.*$|\s*-yt\.savetube\.me\b|\s+(?:official\s*(?:music\s*)?(?:audio|video|visualizer|visualiser|lyric\s*video)|lyric\s*video|visualizer|visualiser)\b|\s+(?:feat\.?|ft\.?)\s+[^-|]+$/gi;

function stripVideoAffixes(raw: string): string {
  return raw.replace(VIDEO_AFFIX_RE, " ").replace(/\s+/g, " ").trim();
}

function normalizeMatchText(raw: string): string {
  return stripVideoAffixes(raw)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function matchAlbumTrack(localTitle: string, items: AlbumTrackItem[]): AlbumTrackItem | undefined {
  const normLocal = normalizeMatchText(localTitle);
  if (!normLocal) return undefined;

  for (const item of items) {
    if (normalizeMatchText(item.title) === normLocal) return item;
  }

  if (normLocal.length >= 3) {
    for (const item of items) {
      const normItem = normalizeMatchText(item.title);
      if (normItem.length >= 3 && (normItem.includes(normLocal) || normLocal.includes(normItem))) {
        return item;
      }
    }
  }

  const localTokens = new Set(normLocal.split(" ").filter((t) => t.length >= 2));
  if (localTokens.size > 0) {
    let bestItem: AlbumTrackItem | undefined;
    let bestScore = 0;
    for (const item of items) {
      const itemTokens = new Set(
        normalizeMatchText(item.title)
          .split(" ")
          .filter((t) => t.length >= 2),
      );
      if (itemTokens.size === 0) continue;
      let overlap = 0;
      for (const tok of localTokens) {
        if (itemTokens.has(tok)) overlap += 1;
      }
      const minLen = Math.min(localTokens.size, itemTokens.size);
      const ratio = overlap / minLen;
      if (ratio >= 0.6 && ratio > bestScore) {
        bestScore = ratio;
        bestItem = item;
      }
    }
    if (bestItem) return bestItem;
  }

  return undefined;
}

type MbAlbumCandidate = AlbumCandidate & { release_group_id?: string; id?: string };

function getCandidateReleaseGroupId(cand: MbAlbumCandidate): string {
  return (cand.release_group_id || cand.id || "").trim();
}

export interface MobileAlbumsViewProps {
  tracks: Track[];
  activeTrackId?: string | null;
  selectionMode?: boolean;
  selectedTrackIds?: string[];
  onSelectTrackIds?: (trackIds: string[]) => void;
  onPlayTracks?: (trackIds: string[], startIndex?: number) => void;
  onEnqueueTracks?: (trackIds: string[], mode: "end" | "next") => void;
  onOpenActions: (track: Track) => void;
  onEditTracks?: (tracks: Track[]) => void;
  onRefreshLibrary?: () => void;
}

export const MobileAlbumsView = memo(function MobileAlbumsView({
  tracks,
  activeTrackId,
  selectionMode = false,
  selectedTrackIds = [],
  onSelectTrackIds,
  onPlayTracks,
  onEnqueueTracks,
  onOpenActions,
  onEditTracks,
  onRefreshLibrary,
}: MobileAlbumsViewProps) {
  const groups = useMemo(() => groupTracksByAlbum(tracks), [tracks]);
  const [openAlbumKey, setOpenAlbumKey] = useState<string | null>(null);
  const [sheetView, setSheetView] = useState<"main" | "edit" | "musicbrainz" | "musicbrainz-diff" | "cover-search">("main");
  const [sheetSelectionMode, setSheetSelectionMode] = useState(false);
  const [sheetSelectedIds, setSheetSelectedIds] = useState<string[]>([]);
  const [editAlbumTitle, setEditAlbumTitle] = useState("");
  const [editAlbumArtist, setEditAlbumArtist] = useState("");
  const [editAlbumYear, setEditAlbumYear] = useState("");
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [mbBusy, setMbBusy] = useState(false);
  const [mbApplying, setMbApplying] = useState(false);
  const [mbError, setMbError] = useState<string | null>(null);
  const [mbCandidates, setMbCandidates] = useState<MbAlbumCandidate[]>([]);
  const [mbSelectedCand, setMbSelectedCand] = useState<MbAlbumCandidate | null>(null);
  const [mbTracks, setMbTracks] = useState<AlbumTrackItem[]>([]);
  const [mbUpdateTitles, setMbUpdateTitles] = useState(true);
  const [mbCaaCover, setMbCaaCover] = useState<CoverCandidate | null>(null);
  const [mbApplyCaaCover, setMbApplyCaaCover] = useState(false);
  const [mbQueryAlbum, setMbQueryAlbum] = useState("");
  const [mbQueryArtist, setMbQueryArtist] = useState("");
  const [mbTrackOverrides, setMbTrackOverrides] = useState<Record<string, number | null>>({});
  const longPressTimerRef = useRef<number | null>(null);
  const didLongPressRef = useRef(false);
  const closedAtRef = useRef(0);

  const selectedSet = useMemo(() => new Set(selectedTrackIds), [selectedTrackIds]);
  const sheetSelectedSet = useMemo(() => new Set(sheetSelectedIds), [sheetSelectedIds]);
  const isGridSelecting = selectionMode || selectedTrackIds.length > 0;

  const activeAlbum: AlbumGroup | null = useMemo(
    () => (openAlbumKey ? groups.find((g) => g.key === openAlbumKey) ?? null : null),
    [groups, openAlbumKey],
  );

  if (groups.length === 0) return null;

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const toggleAlbumSelection = (group: AlbumGroup) => {
    if (!onSelectTrackIds) return;
    const groupIds = group.tracks.map((t) => t.id);
    const allSelected = groupIds.every((id) => selectedSet.has(id));
    if (allSelected) {
      const groupSet = new Set(groupIds);
      onSelectTrackIds(selectedTrackIds.filter((id) => !groupSet.has(id)));
    } else {
      const merged = new Set([...selectedTrackIds, ...groupIds]);
      onSelectTrackIds(Array.from(merged));
    }
  };

  const toggleSheetTrack = (trackId: string) => {
    setSheetSelectedIds((prev) =>
      prev.includes(trackId) ? prev.filter((id) => id !== trackId) : [...prev, trackId],
    );
  };

  const closeAlbumSheet = () => {
    closedAtRef.current = Date.now();
    setOpenAlbumKey(null);
    setSheetView("main");
    setSheetSelectionMode(false);
    setSheetSelectedIds([]);
    setEditError(null);
    setEditSaving(false);
    setMbError(null);
    setMbCandidates([]);
    setMbSelectedCand(null);
    setMbTracks([]);
    setMbUpdateTitles(true);
    setMbQueryAlbum("");
    setMbQueryArtist("");
    setMbTrackOverrides({});
  };

  const openEditSubView = (album: AlbumGroup) => {
    setEditAlbumTitle(album.isNoAlbum ? "" : album.title);
    setEditAlbumArtist(
      album.artist && album.artist !== "Vários artistas" && album.artist !== "Artista desconhecido"
        ? album.artist
        : "",
    );
    setEditAlbumYear(album.year ? String(album.year) : "");
    setEditError(null);
    setSheetView("edit");
  };

  const saveAlbumEdit = async (album: AlbumGroup) => {
    if (!isTauriRuntime()) {
      setEditError("Edição de tags disponível apenas no app.");
      return;
    }
    const cleanAlbum = editAlbumTitle.trim();
    const cleanArtist = editAlbumArtist.trim();
    const parsedYear = editAlbumYear.trim() ? Number.parseInt(editAlbumYear.trim(), 10) : null;
    if (parsedYear !== null && (!Number.isInteger(parsedYear) || parsedYear < 1900 || parsedYear > 2100)) {
      setEditError("Ano inválido (use 1900–2100).");
      return;
    }
    setEditSaving(true);
    setEditError(null);
    try {
      for (const tr of album.tracks) {
        const patch: Record<string, unknown> = {};
        if (cleanAlbum) patch.album = cleanAlbum;
        if (cleanArtist) patch.albumArtist = cleanArtist;
        if (parsedYear !== null) patch.year = parsedYear;
        await tauriInvoke("track_update_tags", { trackId: tr.id, patch });
      }
      notify.success({
        title: "Álbum atualizado",
        description: `${album.tracks.length} faixa(s) atualizada(s).`,
      });
      setSheetView("main");
      onRefreshLibrary?.();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Erro ao salvar alterações do álbum.");
    } finally {
      setEditSaving(false);
    }
  };

  const executeAlbumSearch = async (albumTerm: string, artistTerm: string) => {
    setSheetView("musicbrainz");
    if (!isTauriRuntime()) {
      setMbError("Busca do MusicBrainz disponível apenas no app.");
      return;
    }
    const cleanAlbum = albumTerm.trim();
    if (!cleanAlbum) {
      setMbError("Informe o nome do álbum para buscar.");
      return;
    }
    setMbBusy(true);
    setMbError(null);
    setMbCandidates([]);
    setMbSelectedCand(null);
    setMbTracks([]);
    setMbTrackOverrides({});
    try {
      const cleanArtist = artistTerm.trim();
      const results = await tauriInvoke<MbAlbumCandidate[]>("albums_search", {
        album: cleanAlbum,
        artist: cleanArtist || null,
        limit: 12,
      });
      setMbCandidates(Array.isArray(results) ? results : []);
      if (!results || results.length === 0) {
        setMbError("Nenhum álbum correspondente encontrado no MusicBrainz.");
      }
    } catch (err) {
      setMbError(err instanceof Error ? err.message : "Erro ao buscar álbum no MusicBrainz.");
    } finally {
      setMbBusy(false);
    }
  };

  const runAlbumSearch = async (album: AlbumGroup) => {
    const initialArtist =
      album.artist && album.artist !== "Vários artistas" && album.artist !== "Artista desconhecido"
        ? album.artist
        : "";
    setMbQueryAlbum(album.title);
    setMbQueryArtist(initialArtist);
    await executeAlbumSearch(album.title, initialArtist);
  };

  const loadCandidateTracks = async (cand: MbAlbumCandidate) => {
    const rgId = getCandidateReleaseGroupId(cand);
    if (!rgId) {
      setMbError("Álbum sem releaseGroupId válido.");
      return;
    }
    setMbBusy(true);
    setMbError(null);
    setMbSelectedCand(cand);
    setMbTracks([]);
    setMbTrackOverrides({});
    setMbCaaCover(null);
    setMbApplyCaaCover(false);
    setSheetView("musicbrainz-diff");
    void tauriInvoke<CoverCandidate[]>("search_cover_candidates", {
      album: cand.title || activeAlbum?.title || "",
      artist: cand.artist || activeAlbum?.artist || "",
      mbid: rgId,
      sources: ["coverartarchive"],
    })
      .then((cands) => {
        if (Array.isArray(cands) && cands.length > 0) {
          setMbCaaCover(cands[0]);
          setMbApplyCaaCover(!activeAlbum?.hasCover);
        }
      })
      .catch(() => undefined);
    try {
      const items = await tauriInvoke<AlbumTrackItem[]>("album_tracks", {
        releaseGroupId: rgId,
      });
      setMbTracks(Array.isArray(items) ? items : []);
    } catch (err) {
      setMbError(err instanceof Error ? err.message : "Erro ao carregar faixas do álbum.");
    } finally {
      setMbBusy(false);
    }
  };

  const resolveMatchedMbTrack = (trTitle: string, trId: string, items: AlbumTrackItem[]): AlbumTrackItem | null => {
    if (Object.prototype.hasOwnProperty.call(mbTrackOverrides, trId)) {
      const overridePos = mbTrackOverrides[trId];
      if (overridePos === null) return null;
      return items.find((item) => item.position === overridePos) ?? null;
    }
    return matchAlbumTrack(trTitle, items) ?? null;
  };

  const applyCandidateToAlbum = async (album: AlbumGroup, cand: MbAlbumCandidate, items: AlbumTrackItem[]) => {
    setMbApplying(true);
    setMbError(null);
    const parsedYear = cand.first_release_date
      ? Number.parseInt(cand.first_release_date.slice(0, 4), 10)
      : NaN;
    const yearVal = Number.isInteger(parsedYear) && parsedYear >= 1900 && parsedYear <= 2100 ? parsedYear : null;

    let updatedCount = 0;
    try {
      for (const tr of album.tracks) {
        const matched = resolveMatchedMbTrack(tr.title, tr.id, items);
        const patch: Record<string, unknown> = {
          album: cand.title || album.title,
        };
        if (cand.artist) patch.albumArtist = cand.artist;
        if (yearVal !== null) patch.year = yearVal;
        if (matched && matched.position > 0) patch.trackNumber = matched.position;
        if (mbUpdateTitles && matched?.title?.trim()) patch.title = matched.title.trim();
        await tauriInvoke("track_update_tags", {
          trackId: tr.id,
          patch,
        });
        updatedCount += 1;
      }
      if (mbApplyCaaCover && mbCaaCover) {
        await tauriInvoke("apply_album_cover", {
          trackIds: album.tracks.map((t) => t.id),
          artist: cand.artist || album.artist,
          album: cand.title || album.title,
          sourceUrl: mbCaaCover.full_url,
          embedInFiles: false,
        });
      }
      notify.success({
        title: "Álbum atualizado",
        description: `${updatedCount} faixa(s) atualizada(s) com dados de "${cand.title}".`,
      });
      setSheetView("main");
      onRefreshLibrary?.();
    } catch (err) {
      setMbError(err instanceof Error ? err.message : "Falha ao aplicar tags do álbum.");
    } finally {
      setMbApplying(false);
    }
  };

  return (
    <>
      <div
        className="grid grid-cols-2 gap-3 px-4 pt-2 pb-6"
        data-testid="mobile-albums-grid"
      >
        {groups.map((group) => {
          const countLabel = `${group.tracks.length} ${group.tracks.length === 1 ? "faixa" : "faixas"}`;
          const isPlayingAlbum = Boolean(
            activeTrackId && group.tracks.some((t) => t.id === activeTrackId),
          );
          const allSelected =
            group.tracks.length > 0 && group.tracks.every((t) => selectedSet.has(t.id));
          return (
            <button
              key={group.key}
              type="button"
              onPointerDown={() => {
                didLongPressRef.current = false;
                if (!onSelectTrackIds || isGridSelecting) return;
                clearLongPress();
                longPressTimerRef.current = window.setTimeout(() => {
                  longPressTimerRef.current = null;
                  didLongPressRef.current = true;
                  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
                    navigator.vibrate(12);
                  }
                  toggleAlbumSelection(group);
                }, 420);
              }}
              onPointerMove={clearLongPress}
              onPointerUp={clearLongPress}
              onPointerCancel={clearLongPress}
              onClick={() => {
                if (didLongPressRef.current) {
                  didLongPressRef.current = false;
                  return;
                }
                if (Date.now() - closedAtRef.current < 350) {
                  return;
                }
                if (isGridSelecting) {
                  toggleAlbumSelection(group);
                } else {
                  setSheetView("main");
                  setSheetSelectionMode(false);
                  setSheetSelectedIds([]);
                  setOpenAlbumKey(group.key);
                }
              }}
              data-testid="mobile-album-card"
              className={cn(
                "flex flex-col overflow-hidden rounded-[12px] border bg-surface text-left transition-colors active:bg-surface-raised",
                allSelected
                  ? "border-accent ring-1 ring-accent"
                  : isPlayingAlbum
                    ? "border-accent"
                    : "border-border",
              )}
            >
              <div className="relative aspect-square w-full overflow-hidden bg-bg">
                <CoverImage
                  src={group.coverRef}
                  alt={group.title}
                  className="absolute inset-0 h-full w-full object-cover"
                  fallback={
                    <div className="grid h-full w-full place-items-center text-text-muted">
                      <Disc3 size={28} aria-hidden="true" />
                    </div>
                  }
                />
                {isGridSelecting && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "absolute top-2 left-2 grid h-6 w-6 place-items-center rounded-full border shadow-sm",
                      allSelected
                        ? "border-accent bg-accent text-on-accent"
                        : "border-white/70 bg-black/50 text-white",
                    )}
                  >
                    {allSelected && <Check size={14} />}
                  </span>
                )}
                {!group.isNoAlbum && group.year && (
                  <span className="absolute right-1.5 bottom-1.5 rounded-[6px] bg-black/70 px-1.5 py-0.5 text-[10.5px] font-medium text-white tabular-nums">
                    {group.year}
                  </span>
                )}
              </div>
              <div className="flex min-w-0 flex-col gap-0.5 p-2.5">
                <strong
                  className={cn(
                    "truncate text-[13.5px] font-semibold leading-tight",
                    isPlayingAlbum ? "text-accent" : "text-text",
                  )}
                >
                  {group.title}
                </strong>
                <span className="truncate text-[12px] text-text-muted">
                  {group.isNoAlbum ? "Completar metadados" : group.artist}
                </span>
                <span className="text-[11px] text-text-muted tabular-nums">{countLabel}</span>
              </div>
            </button>
          );
        })}
      </div>

      <MobileSheet
        open={Boolean(activeAlbum)}
        onClose={closeAlbumSheet}
        title={activeAlbum?.title ?? ""}
        subtitle={
          activeAlbum
            ? activeAlbum.isNoAlbum
              ? `${activeAlbum.tracks.length} faixas sem álbum`
              : [activeAlbum.artist, activeAlbum.year ? String(activeAlbum.year) : null]
                  .filter(Boolean)
                  .join(" · ")
            : undefined
        }
        maxHeight="82dvh"
        testId="mobile-album-sheet"
      >
        {activeAlbum && sheetView === "cover-search" && (
          <CoverSearchPanel
            album={activeAlbum.title}
            artist={activeAlbum.artist}
            trackIds={activeAlbum.tracks.map((t) => t.id)}
            onBack={() => setSheetView("main")}
            onApplied={() => {
              setSheetView("main");
              onRefreshLibrary?.();
            }}
          />
        )}

        {activeAlbum && sheetView === "edit" && (
          <div className="flex flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <button
                type="button"
                onClick={() => setSheetView("main")}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[8px] px-2 text-[13px] font-medium text-text hover:bg-surface-raised"
              >
                <ArrowLeft size={16} aria-hidden="true" />
                <span>Voltar</span>
              </button>
              <span className="text-[13px] font-semibold text-text">Editar álbum</span>
              <span className="w-[60px]" aria-hidden="true" />
            </div>

            <div className="flex flex-col gap-3 px-4 py-4">
              <label className="flex flex-col gap-1">
                <span className="text-[12px] font-medium text-text-muted">Álbum</span>
                <ClearableInput
                  value={editAlbumTitle}
                  onChange={setEditAlbumTitle}
                  placeholder="Nome do álbum"
                  ariaLabel="Álbum"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[12px] font-medium text-text-muted">Artista do álbum</span>
                <ClearableInput
                  value={editAlbumArtist}
                  onChange={setEditAlbumArtist}
                  placeholder="Artista"
                  ariaLabel="Artista do álbum"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[12px] font-medium text-text-muted">Ano</span>
                <ClearableInput
                  type="number"
                  min={1900}
                  max={2100}
                  value={editAlbumYear}
                  onChange={setEditAlbumYear}
                  placeholder="Ex: 2024"
                  ariaLabel="Ano do álbum"
                />
              </label>

              {onEditTracks && activeAlbum.tracks.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const albumTracks = activeAlbum.tracks;
                    closeAlbumSheet();
                    onEditTracks(albumTracks);
                  }}
                  className="secondary-button inline-flex min-h-[40px] items-center justify-center gap-1.5 text-[12.5px]"
                >
                  <Pencil size={14} aria-hidden="true" />
                  <span>Editar faixas individualmente</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setSheetView("cover-search")}
                className="secondary-button inline-flex min-h-[40px] items-center justify-center gap-1.5 text-[12.5px]"
              >
                <ImageIcon size={14} aria-hidden="true" />
                <span>Buscar capa</span>
              </button>

              {editError && <p className="m-0 text-[12px] text-red-400">{editError}</p>}
            </div>

            <div className="sticky bottom-0 z-10 flex items-center gap-2 border-t border-border bg-surface px-4 py-3">
              <button
                type="button"
                disabled={editSaving}
                onClick={() => setSheetView("main")}
                className="secondary-button min-h-[44px] flex-1 text-[13px]"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={editSaving}
                onClick={() => void saveAlbumEdit(activeAlbum)}
                className="primary-button min-h-[44px] flex-1 text-[13px] disabled:opacity-45"
              >
                {editSaving ? "Salvando…" : "Salvar"}
              </button>
            </div>
          </div>
        )}

        {activeAlbum && sheetView === "musicbrainz" && (
          <div className="flex flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <button
                type="button"
                onClick={() => setSheetView("main")}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[8px] px-2 text-[13px] font-medium text-text hover:bg-surface-raised"
              >
                <ArrowLeft size={16} aria-hidden="true" />
                <span>Voltar</span>
              </button>
              <span className="text-[13px] font-semibold text-text">MusicBrainz</span>
              <span className="w-[60px]" aria-hidden="true" />
            </div>

            <div className="flex flex-col gap-3 px-4 py-3">
              <form
                className="flex flex-col gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void executeAlbumSearch(mbQueryAlbum, mbQueryArtist);
                }}
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <ClearableInput
                    value={mbQueryAlbum}
                    onChange={setMbQueryAlbum}
                    placeholder="Nome do álbum"
                    ariaLabel="Nome do álbum no MusicBrainz"
                  />
                  <ClearableInput
                    value={mbQueryArtist}
                    onChange={setMbQueryArtist}
                    placeholder="Artista (opcional)"
                    ariaLabel="Artista no MusicBrainz"
                  />
                </div>
                <button
                  type="submit"
                  disabled={mbBusy || mbApplying}
                  className="inline-flex h-[40px] items-center justify-center gap-1.5 rounded-[10px] border border-border-strong bg-surface-raised px-3 text-[12.5px] font-medium text-text disabled:opacity-45"
                >
                  <Search size={14} aria-hidden="true" />
                  <span>Buscar opções</span>
                </button>
              </form>

              {mbBusy && (
                <div className="flex items-center gap-2 py-2 text-[12px] text-text-muted">
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  <span>Consultando MusicBrainz…</span>
                </div>
              )}

              {mbError && <p className="m-0 text-[12px] text-red-400">{mbError}</p>}

              {!mbBusy && mbCandidates.length > 0 && (
                <div className="flex flex-col gap-1.5 pb-4">
                  <span className="text-[11px] text-text-muted">
                    Escolha o álbum desejado ({mbCandidates.length}):
                  </span>
                  {mbCandidates.map((cand, idx) => (
                    <button
                      key={getCandidateReleaseGroupId(cand) || `mb-cand-${idx}`}
                      type="button"
                      onClick={() => void loadCandidateTracks(cand)}
                      className="flex items-center justify-between gap-2 rounded-[10px] border border-border bg-bg px-3 py-2.5 text-left hover:bg-surface-raised"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium text-text">{cand.title}</div>
                        <div className="truncate text-[11.5px] text-text-muted">
                          {[
                            cand.artist,
                            cand.first_release_date?.slice(0, 4),
                            cand.primary_type,
                            formatScorePercent(cand.score),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {activeAlbum && sheetView === "musicbrainz-diff" && mbSelectedCand && (() => {
          const parsedYear = mbSelectedCand.first_release_date
            ? Number.parseInt(mbSelectedCand.first_release_date.slice(0, 4), 10)
            : NaN;
          const nextYear = Number.isInteger(parsedYear) && parsedYear >= 1900 && parsedYear <= 2100 ? parsedYear : null;
          const trackDiffs = activeAlbum.tracks.map((tr) => {
            const matched = resolveMatchedMbTrack(tr.title, tr.id, mbTracks);
            return {
              id: tr.id,
              title: tr.title,
              afterTitle: matched?.title?.trim() || null,
              beforeNum: tr.track_number ?? null,
              afterNum: matched && matched.position > 0 ? matched.position : null,
            };
          });
          return (
            <div className="flex flex-col">
              <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
                <button
                  type="button"
                  disabled={mbApplying}
                  onClick={() => {
                    setMbSelectedCand(null);
                    setMbTracks([]);
                    setMbTrackOverrides({});
                    setSheetView("musicbrainz");
                  }}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[8px] px-2 text-[13px] font-medium text-text hover:bg-surface-raised"
                >
                  <ArrowLeft size={16} aria-hidden="true" />
                  <span>Voltar</span>
                </button>
                <span className="truncate text-[13px] font-semibold text-text">Confirmar alterações</span>
                <span className="w-[60px]" aria-hidden="true" />
              </div>

              <div className="flex flex-col gap-2.5 px-4 py-3">
                {mbBusy && (
                  <div className="flex items-center gap-2 text-[12px] text-text-muted">
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                    <span>Carregando faixas…</span>
                  </div>
                )}

                {mbError && <p className="m-0 text-[12px] text-red-400">{mbError}</p>}

                <div className="text-[12.5px] font-medium text-text">
                  {mbSelectedCand.title} · {mbSelectedCand.artist}
                  {nextYear ? ` (${nextYear})` : ""}
                </div>
                <label className="flex min-h-[36px] cursor-pointer items-center gap-2 rounded-[10px] border border-border bg-bg px-2.5 py-1.5 text-[12px] text-text">
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 accent-[var(--color-accent)]"
                    checked={mbUpdateTitles}
                    onChange={(e) => setMbUpdateTitles(e.target.checked)}
                  />
                  <span>Atualizar/corrigir nomes das faixas</span>
                </label>
                {mbCaaCover && (
                  <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-[10px] border border-border bg-bg px-2.5 py-1.5 text-[12px] text-text">
                    <input
                      type="checkbox"
                      className="h-4 w-4 shrink-0 accent-[var(--color-accent)]"
                      checked={mbApplyCaaCover}
                      onChange={(e) => setMbApplyCaaCover(e.target.checked)}
                    />
                    <img
                      src={mbCaaCover.preview_url}
                      alt=""
                      className="h-8 w-8 shrink-0 rounded-[6px] object-cover"
                    />
                    <span>Aplicar capa do Cover Art Archive ({mbCaaCover.width}×{mbCaaCover.height})</span>
                  </label>
                )}
                <div className="flex flex-col gap-1 rounded-[10px] border border-border bg-bg p-2.5 text-[11.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-text-muted">Álbum</span>
                    <span className="truncate text-text">
                      {activeAlbum.title} → <strong>{mbSelectedCand.title || activeAlbum.title}</strong>
                    </span>
                  </div>
                  {mbSelectedCand.artist && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-text-muted">Artista</span>
                      <span className="truncate text-text">
                        {activeAlbum.artist || "—"} → <strong>{mbSelectedCand.artist}</strong>
                      </span>
                    </div>
                  )}
                  {nextYear !== null && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-text-muted">Ano</span>
                      <span className="tabular-nums text-text">
                        {activeAlbum.year ?? "—"} → <strong>{nextYear}</strong>
                      </span>
                    </div>
                  )}
                </div>
                <div className="rounded-[10px] border border-border bg-bg p-2 text-[11px]">
                  {trackDiffs.map((td) => {
                    const titleChanged = Boolean(mbUpdateTitles && td.afterTitle && td.afterTitle !== td.title);
                    return (
                      <div key={td.id} className="flex flex-col gap-1 border-b border-border/50 py-1.5 last:border-b-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="min-w-0 flex-1 truncate text-text">{td.title}</span>
                          <span className="shrink-0 tabular-nums text-text-muted">
                            {td.beforeNum ?? "—"} →{" "}
                            <strong className={td.afterNum ? "text-accent" : "text-text-muted"}>
                              {td.afterNum ?? "sem match"}
                            </strong>
                          </span>
                        </div>
                        {mbTracks.length > 0 && (
                          <select
                            aria-label={`Faixa do MusicBrainz para ${td.title}`}
                            value={td.afterNum ?? ""}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setMbTrackOverrides((prev) => ({
                                ...prev,
                                [td.id]: raw ? Number(raw) : null,
                              }));
                            }}
                            className="h-[32px] w-full rounded-[6px] border border-border bg-surface px-2 text-[11px] text-text outline-none focus:border-accent"
                          >
                            <option value="">— Manter / sem match</option>
                            {mbTracks.map((mt) => (
                              <option key={`${mt.position}-${mt.title}`} value={mt.position}>
                                #{mt.position} · {mt.title}
                              </option>
                            ))}
                          </select>
                        )}
                        {titleChanged && (
                          <div className="truncate pl-1 text-[10.5px] text-text-muted">
                            → <strong className="text-accent">{td.afterTitle}</strong>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="sticky bottom-0 z-10 flex gap-2 border-t border-border bg-surface px-4 py-3">
                <button
                  type="button"
                  disabled={mbApplying}
                  onClick={() => {
                    setMbSelectedCand(null);
                    setMbTracks([]);
                    setMbTrackOverrides({});
                    setSheetView("musicbrainz");
                  }}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-border bg-surface px-3 text-[12.5px] text-text"
                >
                  Trocar álbum
                </button>
                <button
                  type="button"
                  disabled={mbApplying}
                  onClick={() => void applyCandidateToAlbum(activeAlbum, mbSelectedCand, mbTracks)}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-[10px] bg-accent px-3 text-[12.5px] font-semibold text-on-accent disabled:opacity-45"
                >
                  {mbApplying ? "Aplicando…" : "Aplicar ao álbum"}
                </button>
              </div>
            </div>
          );
        })()}

        {activeAlbum && sheetView === "main" && (
          <div className="flex flex-col gap-3 px-4 pt-3 pb-6">
            {sheetSelectionMode || sheetSelectedIds.length > 0 ? (
              <div
                className="flex items-center justify-between gap-1 rounded-[12px] border border-border bg-bg px-2.5 py-1"
                role="region"
                aria-label="Ações em lote do álbum"
              >
                <strong className="truncate text-[13px] font-semibold text-text tabular-nums">
                  {activeAlbum.tracks.filter((t) => sheetSelectedSet.has(t.id)).length} de {activeAlbum.tracks.length} selecionadas
                </strong>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface-raised"
                    aria-label="Selecionar tudo"
                    title="Selecionar tudo"
                    onClick={() => {
                      const allIds = activeAlbum.tracks.map((t) => t.id);
                      setSheetSelectedIds(
                        sheetSelectedIds.length === allIds.length ? [] : allIds,
                      );
                    }}
                  >
                    <CheckSquare size={18} aria-hidden="true" />
                  </button>
                  {onEnqueueTracks && (
                    <button
                      type="button"
                      disabled={sheetSelectedIds.length === 0}
                      className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface-raised disabled:opacity-40"
                      aria-label="Adicionar selecionadas à fila"
                      title="Adicionar à fila"
                      onClick={() => {
                        const playable = activeAlbum.tracks
                          .filter((t) => sheetSelectedSet.has(t.id) && t.status !== "missing")
                          .map((t) => t.id);
                        if (playable.length > 0) onEnqueueTracks(playable, "end");
                        setSheetSelectionMode(false);
                        setSheetSelectedIds([]);
                      }}
                    >
                      <ListPlus size={18} aria-hidden="true" />
                    </button>
                  )}
                  {onEditTracks && (
                    <button
                      type="button"
                      disabled={sheetSelectedIds.length === 0}
                      className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface-raised disabled:opacity-40"
                      aria-label="Editar tags das selecionadas"
                      title="Editar tags"
                      onClick={() => {
                        const chosen = activeAlbum.tracks.filter((t) => sheetSelectedSet.has(t.id));
                        if (chosen.length > 0) {
                          closeAlbumSheet();
                          onEditTracks(chosen);
                        }
                      }}
                    >
                      <Pencil size={18} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text-muted hover:bg-surface-raised hover:text-text"
                    aria-label="Cancelar seleção"
                    title="Cancelar"
                    onClick={() => {
                      setSheetSelectionMode(false);
                      setSheetSelectedIds([]);
                    }}
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  {onPlayTracks && activeAlbum.playableTrackIds.length > 0 && (
                    <button
                      type="button"
                      className="primary-button inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 px-4 text-[13px]"
                      onClick={() => {
                        onPlayTracks(activeAlbum.playableTrackIds, 0);
                        closeAlbumSheet();
                      }}
                    >
                      <Play size={16} aria-hidden="true" />
                      <span>Tocar álbum</span>
                    </button>
                  )}
                  {onEnqueueTracks && activeAlbum.playableTrackIds.length > 0 && (
                    <button
                      type="button"
                      className="secondary-button inline-flex min-h-[44px] items-center justify-center gap-1.5 px-3.5 text-[13px]"
                      onClick={() => {
                        onEnqueueTracks(activeAlbum.playableTrackIds, "end");
                        closeAlbumSheet();
                      }}
                    >
                      <ListPlus size={16} aria-hidden="true" />
                      <span>Fila</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={activeAlbum.tracks.length === 0}
                    className="secondary-button inline-flex min-h-[40px] items-center justify-center gap-1.5 px-2 text-[12px] disabled:opacity-45"
                    onClick={() => openEditSubView(activeAlbum)}
                  >
                    <Pencil size={14} aria-hidden="true" />
                    <span>Editar</span>
                  </button>
                  <button
                    type="button"
                    disabled={activeAlbum.isNoAlbum || mbBusy || mbApplying}
                    className="secondary-button inline-flex min-h-[40px] items-center justify-center gap-1.5 px-2 text-[12px] disabled:opacity-45"
                    onClick={() => void runAlbumSearch(activeAlbum)}
                  >
                    <Search size={14} aria-hidden="true" />
                    <span>MusicBrainz</span>
                  </button>
                  <button
                    type="button"
                    className="secondary-button inline-flex min-h-[40px] items-center justify-center gap-1.5 px-2 text-[12px]"
                    onClick={() => setSheetSelectionMode(true)}
                  >
                    <CheckSquare size={14} aria-hidden="true" />
                    <span>Selecionar</span>
                  </button>
                </div>
              </div>
            )}

            <ul className="flex flex-col divide-y divide-border">
              {activeAlbum.tracks.map((track, idx) => {
                const isMissing = track.status === "missing";
                const isCurrent = Boolean(activeTrackId) && track.id === activeTrackId;
                const isSheetSelected = sheetSelectedSet.has(track.id);
                const trackNum = track.track_number ?? idx + 1;
                return (
                  <li key={track.id} className="flex min-h-[54px] items-center gap-2 py-1.5">
                    <button
                      type="button"
                      disabled={isMissing && !sheetSelectionMode}
                      onClick={() => {
                        if (sheetSelectionMode || sheetSelectedIds.length > 0) {
                          toggleSheetTrack(track.id);
                          return;
                        }
                        if (!onPlayTracks || isMissing) return;
                        const playIdx = activeAlbum.playableTrackIds.indexOf(track.id);
                        if (playIdx >= 0) {
                          onPlayTracks(activeAlbum.playableTrackIds, playIdx);
                        } else {
                          onPlayTracks([track.id], 0);
                        }
                        closeAlbumSheet();
                      }}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:opacity-50"
                    >
                      {sheetSelectionMode || sheetSelectedIds.length > 0 ? (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "grid h-5 w-5 shrink-0 place-items-center rounded-full border",
                            isSheetSelected
                              ? "border-accent bg-accent text-on-accent"
                              : "border-border-strong bg-bg",
                          )}
                        >
                          {isSheetSelected && <Check size={13} />}
                        </span>
                      ) : (
                        <span className="w-6 shrink-0 text-center text-[12px] text-text-muted tabular-nums">
                          {trackNum}
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <p
                          className={cn(
                            "truncate text-[14px] font-medium",
                            isCurrent ? "text-accent" : "text-text",
                          )}
                        >
                          {track.title}
                        </p>
                        <p className="truncate text-[12px] text-text-muted">
                          {isMissing ? "Arquivo não encontrado" : track.artist || "Artista desconhecido"}
                        </p>
                      </div>
                      <span className="shrink-0 text-[12px] text-text-muted tabular-nums">
                        {formatClock(track.duration_sec)}
                      </span>
                    </button>
                    {!(sheetSelectionMode || sheetSelectedIds.length > 0) && (
                      <button
                        type="button"
                        className="inline-grid h-[44px] w-[44px] shrink-0 place-items-center rounded-[10px] text-text-muted hover:bg-bg hover:text-text"
                        aria-label={`Ações para ${track.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenActions(track);
                        }}
                      >
                        <MoreVertical size={17} aria-hidden="true" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </MobileSheet>
    </>
  );
});
