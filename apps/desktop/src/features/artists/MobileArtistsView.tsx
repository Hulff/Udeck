import { memo, useEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from "react";
import type { Track } from "@udeck/contracts";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Disc3,
  ListPlus,
  Minus,
  MoreVertical,
  Pencil,
  Play,
  Trash2,
  Users,
} from "lucide-react";
import { useArtistAlbumSelection } from "./useArtistAlbumSelection";
import { cn } from "../../lib/cn";
import {
  groupArtistTracksByAlbum,
  groupTracksByArtist,
  type ArtistAlbumSection,
  type ArtistGroup,
} from "../../lib/libraryViews";
import { formatClock, formatQueueDuration, toCoverSizeUrl } from "../../lib/media";
import { CoverImage } from "../../components/CoverImage";
import { DeferredCover } from "../../components/DeferredCover";
import { MobileSheet } from "../../components/mobile/MobileSheet";

const LONG_PRESS_MS = 450;
const MOVE_CANCEL_PX = 10;

export interface MobileArtistsViewProps {
  tracks: Track[];
  activeTrackId?: string | null;
  scrollElementRef?: RefObject<HTMLDivElement | null>;
  onPlayTracks?: (trackIds: string[], startIndex: number) => void;
  onEnqueueTracks?: (trackIds: string[], mode: "next" | "end") => void;
  onOpenActions: (track: Track) => void;
  onEditTracks?: (tracks: Track[]) => void;
  onRequestTrashTracks?: (tracks: Track[]) => void;
}

type VirtualArtistRow =
  | { kind: "album"; key: string; section: ArtistAlbumSection }
  | { kind: "track"; key: string; section: ArtistAlbumSection; track: Track };

function getTrackNumberLabel(track: Track): string {
  const num = track.trackNumber !== undefined ? track.trackNumber : track.track_number;
  if (typeof num === "number" && Number.isFinite(num) && num > 0) {
    return String(num);
  }
  return "–";
}

export const MobileArtistsView = memo(function MobileArtistsView({
  tracks,
  activeTrackId,
  scrollElementRef,
  onPlayTracks,
  onEnqueueTracks,
  onOpenActions,
  onEditTracks,
  onRequestTrashTracks,
}: MobileArtistsViewProps) {
  const groups = useMemo(() => groupTracksByArtist(tracks), [tracks]);
  const [openArtistKey, setOpenArtistKey] = useState<string | null>(null);
  const [isScrolling, setIsScrolling] = useState(false);
  const closedAtRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const didLongPressRef = useRef(false);

  const activeArtist: ArtistGroup | null = useMemo(
    () => (openArtistKey ? groups.find((g) => g.key === openArtistKey) ?? null : null),
    [groups, openArtistKey],
  );

  const sections = useMemo(
    () => (activeArtist ? groupArtistTracksByAlbum(activeArtist.tracks) : []),
    [activeArtist],
  );

  const {
    expandedAlbumKeys,
    toggleAlbumExpanded,
    selectionMode,
    enterSelectionMode,
    enterSelectionWithTrack,
    exitSelectionMode,
    selectedIds,
    toggleTrack,
    toggleAlbumSelection,
    selectAll,
    getAlbumSelectionSummary,
    selectedTracks,
    selectedPlayableIds,
    totalTrackCount,
  } = useArtistAlbumSelection(sections, activeArtist?.key ?? null);

  const hasOnlyNoAlbum = sections.length === 1 && sections[0].isNoAlbum;

  const virtualRows = useMemo<VirtualArtistRow[]>(() => {
    if (hasOnlyNoAlbum) {
      const onlySection = sections[0];
      return onlySection.tracks.map((track) => ({
        kind: "track",
        key: `track:${track.id}`,
        section: onlySection,
        track,
      }));
    }
    const rows: VirtualArtistRow[] = [];
    for (const section of sections) {
      rows.push({ kind: "album", key: `album:${section.key}`, section });
      if (expandedAlbumKeys.has(section.key)) {
        for (const track of section.tracks) {
          rows.push({ kind: "track", key: `track:${track.id}`, section, track });
        }
      }
    }
    return rows;
  }, [sections, expandedAlbumKeys, hasOnlyNoAlbum]);

  const rowVirtualizer = useVirtualizer({
    count: virtualRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (virtualRows[index]?.kind === "album" ? 88 : 56),
    overscan: 6,
    initialRect: { width: 390, height: 640 },
    observeElementRect: (instance, cb) => {
      const el = instance.scrollElement;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      cb({
        width: rect.width > 0 ? rect.width : 390,
        height: rect.height > 0 ? rect.height : 640,
      });
      if (typeof ResizeObserver === "undefined") return;
      const ro = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          cb({ width, height });
        }
      });
      ro.observe(el);
      return () => ro.disconnect();
    },
  });

  const [artistGridCols, setArtistGridCols] = useState(2);

  useEffect(() => {
    const el = scrollElementRef?.current;
    if (!el) return;
    const updateCols = (width: number) => {
      if (width >= 1024) setArtistGridCols(4);
      else if (width >= 640) setArtistGridCols(3);
      else setArtistGridCols(2);
    };
    const rect = el.getBoundingClientRect();
    if (rect.width > 0) updateCols(rect.width);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry && entry.contentRect.width > 0) {
        updateCols(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [scrollElementRef]);

  const artistRowCount = Math.ceil(groups.length / artistGridCols);
  const artistGridVirtualizer = useVirtualizer({
    count: artistRowCount,
    getScrollElement: () => scrollElementRef?.current ?? null,
    estimateSize: () => 176,
    overscan: 4,
    initialRect: { width: 390, height: 800 },
    observeElementRect: (instance, cb) => {
      const el = instance.scrollElement;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      cb({
        width: rect.width > 0 ? rect.width : 390,
        height: rect.height > 0 ? rect.height : 800,
      });
      if (typeof ResizeObserver === "undefined") return;
      const ro = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          cb({ width, height });
        }
      });
      ro.observe(el);
      return () => ro.disconnect();
    },
  });

  useEffect(() => {
    return () => {
      if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current);
      if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current);
    };
  }, []);

  if (groups.length === 0) return null;

  const closeArtistSheet = () => {
    closedAtRef.current = Date.now();
    exitSelectionMode();
    setOpenArtistKey(null);
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  };

  const handleTrackPointerDown = (trackId: string, e: PointerEvent<HTMLDivElement>) => {
    if (selectionMode || (e.button !== 0 && e.pointerType === "mouse")) return;
    didLongPressRef.current = false;
    longPressOriginRef.current = { x: e.clientX, y: e.clientY };
    clearLongPress();
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      didLongPressRef.current = true;
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        navigator.vibrate(12);
      }
      enterSelectionWithTrack(trackId);
    }, LONG_PRESS_MS);
  };

  const handleTrackPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const origin = longPressOriginRef.current;
    if (!origin) return;
    if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > MOVE_CANCEL_PX) {
      clearLongPress();
    }
  };

  const handleListScroll = () => {
    clearLongPress();
    setIsScrolling(true);
    if (scrollTimerRef.current !== null) {
      window.clearTimeout(scrollTimerRef.current);
    }
    scrollTimerRef.current = window.setTimeout(() => {
      scrollTimerRef.current = null;
      setIsScrolling(false);
    }, 120);
  };

  const sheetSubtitle = activeArtist
    ? [
        `${activeArtist.tracks.length} ${activeArtist.tracks.length === 1 ? "faixa" : "faixas"}`,
        activeArtist.albumCount > 0
          ? `${activeArtist.albumCount} ${activeArtist.albumCount === 1 ? "álbum" : "álbuns"}`
          : null,
        formatQueueDuration(activeArtist.totalDurationSec),
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined;

  const virtualItems = rowVirtualizer.getVirtualItems();
  const totalHeight = rowVirtualizer.getTotalSize();

  const renderArtistCard = (group: ArtistGroup) => {
    const isPlayingArtist = Boolean(
      activeTrackId && group.tracks.some((t) => t.id === activeTrackId),
    );
    const countLabel = `${group.tracks.length} ${group.tracks.length === 1 ? "faixa" : "faixas"}`;
    const albumLabel =
      group.albumCount > 0
        ? `${group.albumCount} ${group.albumCount === 1 ? "álbum" : "álbuns"}`
        : null;

    return (
      <button
        key={group.key}
        type="button"
        data-testid="mobile-artist-card"
        onClick={() => {
          if (Date.now() - closedAtRef.current < 350) return;
          setOpenArtistKey(group.key);
        }}
        className={cn(
          "flex flex-col items-center gap-2 rounded-[12px] border bg-surface p-3 text-center transition-colors active:bg-surface-raised",
          isPlayingArtist ? "border-accent" : "border-border",
        )}
      >
        <div className="relative aspect-square w-24 overflow-hidden rounded-full border border-border-strong bg-bg">
          <CoverImage
            src={toCoverSizeUrl(group.coverRef, "full")}
            alt={group.name}
            className="absolute inset-0 h-full w-full object-cover"
            fallback={
              <div className="grid h-full w-full place-items-center text-text-muted">
                <Users size={28} aria-hidden="true" />
              </div>
            }
          />
        </div>
        <div className="flex w-full min-w-0 flex-col gap-0.5">
          <strong
            className={cn(
              "truncate text-[13.5px] font-semibold leading-tight",
              isPlayingArtist ? "text-accent" : "text-text",
            )}
          >
            {group.name}
          </strong>
          <span className="truncate text-[11.5px] text-text-muted tabular-nums">
            {[countLabel, albumLabel].filter(Boolean).join(" · ")}
          </span>
        </div>
      </button>
    );
  };

  const virtualArtistGridRows = scrollElementRef?.current
    ? artistGridVirtualizer.getVirtualItems()
    : [];
  const shouldVirtualizeArtists = Boolean(
    scrollElementRef?.current && virtualArtistGridRows.length > 0,
  );

  return (
    <>
      {shouldVirtualizeArtists ? (
        <div
          className="relative w-full px-4 pt-2 pb-6"
          data-testid="mobile-artists-grid"
          style={{ height: artistGridVirtualizer.getTotalSize() }}
        >
          {virtualArtistGridRows.map((vRow) => {
            const start = vRow.index * artistGridCols;
            const slice = groups.slice(start, start + artistGridCols);
            return (
              <div
                key={`artist-row-${vRow.index}`}
                data-index={vRow.index}
                ref={artistGridVirtualizer.measureElement}
                className="grid grid-cols-2 gap-3 pb-3 sm:grid-cols-3 lg:grid-cols-4"
                style={{
                  position: "absolute",
                  top: 0,
                  left: 16,
                  right: 16,
                  transform: `translateY(${vRow.start}px)`,
                }}
              >
                {slice.map(renderArtistCard)}
              </div>
            );
          })}
        </div>
      ) : (
        <div
          className="grid grid-cols-2 gap-3 px-4 pt-2 pb-6 sm:grid-cols-3 lg:grid-cols-4"
          data-testid="mobile-artists-grid"
        >
          {groups.map(renderArtistCard)}
        </div>
      )}

      <MobileSheet
        open={Boolean(activeArtist)}
        onClose={closeArtistSheet}
        title={activeArtist?.name ?? ""}
        subtitle={sheetSubtitle}
        maxHeight="86dvh"
        disableBodyScroll
        testId="mobile-artist-sheet"
      >
        {activeArtist && (
          <div className="flex h-full min-h-0 flex-col">
            {/* Top action row */}
            <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2.5">
              {onPlayTracks && activeArtist.playableTrackIds.length > 0 && (
                <button
                  type="button"
                  className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-[10px] bg-accent px-3.5 text-[13px] font-semibold text-on-accent"
                  onClick={() => {
                    onPlayTracks(activeArtist.playableTrackIds, 0);
                    closeArtistSheet();
                  }}
                >
                  <Play size={16} aria-hidden="true" />
                  <span>Tocar tudo</span>
                </button>
              )}
              {onEnqueueTracks && activeArtist.playableTrackIds.length > 0 && (
                <button
                  type="button"
                  className="secondary-button inline-flex min-h-[42px] items-center justify-center gap-1.5 px-3 text-[13px]"
                  onClick={() => {
                    onEnqueueTracks(activeArtist.playableTrackIds, "end");
                    closeArtistSheet();
                  }}
                >
                  <ListPlus size={16} aria-hidden="true" />
                  <span>Adicionar à fila</span>
                </button>
              )}
              <button
                type="button"
                aria-label={selectionMode ? "Sair do modo seleção" : "Selecionar faixas"}
                aria-pressed={selectionMode}
                data-testid="artist-selection-toggle"
                onClick={() => (selectionMode ? exitSelectionMode() : enterSelectionMode())}
                className={cn(
                  "inline-grid h-[42px] w-[42px] shrink-0 place-items-center rounded-[10px] border transition-colors",
                  selectionMode
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-border bg-bg text-text-muted hover:text-text",
                )}
              >
                <CheckSquare size={18} aria-hidden="true" />
              </button>
            </div>

            {/* Virtualized collapsible album + track list */}
            <div
              ref={scrollRef}
              onScroll={handleListScroll}
              data-testid="artist-albums-scroll"
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain touch-pan-y px-4 pt-3"
              style={{ paddingBottom: selectionMode ? 88 : 20 }}
            >
              <div
                className="relative w-full"
                style={{ height: totalHeight }}
              >
                {virtualItems.map((vItem) => {
                  const row = virtualRows[vItem.index];
                  if (!row) return null;

                  if (row.kind === "album") {
                    const { section } = row;
                    const isExpanded = expandedAlbumKeys.has(section.key);
                    const countLabel = `${section.tracks.length} ${
                      section.tracks.length === 1 ? "faixa" : "faixas"
                    }`;
                    const metaLine = [
                      section.year,
                      countLabel,
                      formatQueueDuration(section.totalDurationSec),
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    const selSummary = getAlbumSelectionSummary(section);

                    return (
                      <div
                        key={row.key}
                        data-index={vItem.index}
                        ref={rowVirtualizer.measureElement}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: "100%",
                          transform: `translateY(${vItem.start}px)`,
                        }}
                        className="pb-2"
                      >
                        <div
                          role="button"
                          tabIndex={0}
                          aria-expanded={isExpanded}
                          data-testid={`artist-album-card-${section.key}`}
                          onClick={() => toggleAlbumExpanded(section.key)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              toggleAlbumExpanded(section.key);
                            }
                          }}
                          className={cn(
                            "flex min-h-[76px] w-full cursor-pointer items-center gap-3 rounded-[12px] border bg-bg p-2.5 text-left transition-colors active:bg-surface-raised",
                            isExpanded ? "border-border-strong" : "border-border",
                          )}
                        >
                          {selectionMode && (
                            <button
                              type="button"
                              role="checkbox"
                              aria-checked={
                                selSummary.state === "all"
                                  ? true
                                  : selSummary.state === "partial"
                                    ? "mixed"
                                    : false
                              }
                              aria-label={`Selecionar álbum ${section.title}`}
                              data-testid={`artist-album-checkbox-${section.key}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleAlbumSelection(section.key);
                              }}
                              className={cn(
                                "inline-grid h-[26px] w-[26px] shrink-0 place-items-center rounded-[7px] border transition-colors",
                                selSummary.state === "none"
                                  ? "border-border-strong bg-surface text-transparent"
                                  : "border-accent bg-accent text-on-accent",
                              )}
                            >
                              {selSummary.state === "all" ? (
                                <Check size={15} aria-hidden="true" />
                              ) : selSummary.state === "partial" ? (
                                <Minus size={15} aria-hidden="true" />
                              ) : null}
                            </button>
                          )}

                          <div className="relative h-[52px] w-[52px] shrink-0 overflow-hidden rounded-[8px] border border-border-strong bg-surface">
                            <DeferredCover
                              src={toCoverSizeUrl(section.coverRef, "thumb")}
                              alt={section.title}
                              size={52}
                              isScrolling={isScrolling}
                              className="border-0"
                              fallback={
                                <div className="grid h-full w-full place-items-center text-text-muted">
                                  <Disc3 size={22} aria-hidden="true" />
                                </div>
                              }
                            />
                            {section.year !== null && (
                              <span
                                data-testid={`artist-album-cover-year-${section.key}`}
                                className="absolute right-0 bottom-0 left-0 bg-black/70 px-1 py-0.5 text-center font-mono text-[10px] font-semibold leading-none text-white tabular-nums"
                              >
                                {section.year}
                              </span>
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <strong className="truncate text-[14px] font-semibold text-text">
                                {section.title}
                              </strong>
                              {selectionMode && (
                                <span
                                  data-testid={`artist-album-counter-${section.key}`}
                                  className="shrink-0 rounded-full bg-surface-raised px-1.5 py-0.5 font-mono text-[10.5px] text-text-muted tabular-nums"
                                >
                                  {selSummary.selectedCount}/{selSummary.totalCount}
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 truncate text-[12px] text-text-muted tabular-nums">
                              {metaLine}
                            </p>
                            {!isExpanded && (
                              <p className="mt-0.5 truncate text-[11px] text-text-muted/80">
                                Toque para expandir faixas
                              </p>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {onPlayTracks && section.playableTrackIds.length > 0 && (
                              <button
                                type="button"
                                aria-label={`Tocar álbum ${section.title}`}
                                data-testid={`artist-album-play-${section.key}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onPlayTracks(section.playableTrackIds, 0);
                                  closeArtistSheet();
                                }}
                                className="inline-grid h-[38px] w-[38px] place-items-center rounded-full bg-accent text-on-accent"
                              >
                                <Play size={16} aria-hidden="true" />
                              </button>
                            )}
                            <span
                              aria-hidden="true"
                              className="inline-grid h-[32px] w-[28px] place-items-center text-text-muted"
                            >
                              {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  const { section, track } = row;
                  const isMissing = track.status === "missing";
                  const isCurrent = Boolean(activeTrackId) && track.id === activeTrackId;
                  const isSelected = selectedIds.has(track.id);

                  return (
                    <div
                      key={row.key}
                      data-index={vItem.index}
                      ref={rowVirtualizer.measureElement}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        transform: `translateY(${vItem.start}px)`,
                      }}
                    >
                      <div
                        data-testid={`artist-track-row-${track.id}`}
                        data-current={isCurrent ? "true" : "false"}
                        onPointerDown={(e) => handleTrackPointerDown(track.id, e)}
                        onPointerMove={handleTrackPointerMove}
                        onPointerUp={clearLongPress}
                        onPointerCancel={clearLongPress}
                        className={cn(
                          "flex min-h-[52px] items-center gap-2 border-b border-border/70 pl-2 pr-0.5 py-1",
                          isCurrent && "bg-accent-soft/40 rounded-[8px]",
                        )}
                      >
                        {selectionMode && (
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={isSelected}
                            aria-label={`Selecionar ${track.title}`}
                            data-testid={`artist-track-checkbox-${track.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleTrack(track.id);
                            }}
                            className={cn(
                              "inline-grid h-[24px] w-[24px] shrink-0 place-items-center rounded-[6px] border transition-colors",
                              isSelected
                                ? "border-accent bg-accent text-on-accent"
                                : "border-border-strong bg-surface text-transparent",
                            )}
                          >
                            {isSelected && <Check size={14} aria-hidden="true" />}
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={!selectionMode && isMissing}
                          onClick={() => {
                            if (didLongPressRef.current) {
                              didLongPressRef.current = false;
                              return;
                            }
                            if (selectionMode) {
                              toggleTrack(track.id);
                              return;
                            }
                            if (!onPlayTracks || isMissing) return;
                            const playIdx = section.playableTrackIds.indexOf(track.id);
                            if (playIdx >= 0) {
                              onPlayTracks(section.playableTrackIds, playIdx);
                            } else {
                              onPlayTracks([track.id], 0);
                            }
                            closeArtistSheet();
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:opacity-50"
                        >
                          <span
                            className={cn(
                              "w-6 shrink-0 text-center font-mono text-[12px] tabular-nums",
                              isCurrent ? "font-semibold text-accent" : "text-text-muted",
                            )}
                          >
                            {getTrackNumberLabel(track)}
                          </span>
                          <span
                            className={cn(
                              "min-w-0 flex-1 truncate text-[13.5px] font-medium",
                              isCurrent ? "text-accent" : "text-text",
                            )}
                          >
                            {track.title}
                          </span>
                          <span className="shrink-0 text-[12px] text-text-muted tabular-nums">
                            {isMissing ? "Ausente" : formatClock(track.duration_sec)}
                          </span>
                        </button>

                        {!selectionMode && (
                          <button
                            type="button"
                            className="inline-grid h-[42px] w-[42px] shrink-0 place-items-center rounded-[10px] text-text-muted hover:bg-bg hover:text-text"
                            aria-label={`Ações para ${track.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenActions(track);
                            }}
                          >
                            <MoreVertical size={17} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Fixed bottom selection bar */}
            {selectionMode && (
              <div
                data-testid="artist-selection-bar"
                className="shrink-0 border-t border-border bg-surface-raised px-3 py-2.5"
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span
                    data-testid="artist-selection-count"
                    className="text-[12.5px] font-semibold text-text tabular-nums"
                  >
                    {selectedTracks.length} de {totalTrackCount}{" "}
                    {totalTrackCount === 1 ? "selecionada" : "selecionadas"}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={selectAll}
                      className="min-h-[34px] rounded-[8px] border border-border bg-bg px-2.5 text-[12px] font-medium text-text"
                    >
                      Selecionar tudo
                    </button>
                    <button
                      type="button"
                      onClick={exitSelectionMode}
                      className="min-h-[34px] rounded-[8px] border border-border bg-bg px-2.5 text-[12px] font-medium text-text-muted"
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {onEnqueueTracks && (
                    <button
                      type="button"
                      disabled={selectedPlayableIds.length === 0}
                      onClick={() => {
                        if (selectedPlayableIds.length === 0) return;
                        onEnqueueTracks(selectedPlayableIds, "end");
                        exitSelectionMode();
                      }}
                      className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-border bg-bg px-2.5 text-[12.5px] font-medium text-text disabled:opacity-45"
                    >
                      <ListPlus size={15} aria-hidden="true" />
                      <span>Fila</span>
                    </button>
                  )}
                  {onEditTracks && (
                    <button
                      type="button"
                      disabled={selectedTracks.length === 0}
                      onClick={() => {
                        if (selectedTracks.length === 0) return;
                        onEditTracks(selectedTracks);
                      }}
                      className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-border bg-bg px-2.5 text-[12.5px] font-medium text-text disabled:opacity-45"
                    >
                      <Pencil size={15} aria-hidden="true" />
                      <span>Editar tags</span>
                    </button>
                  )}
                  {onRequestTrashTracks && (
                    <>
                      <span className="h-6 w-px shrink-0 bg-border" aria-hidden="true" />
                      <button
                        type="button"
                        disabled={selectedTracks.length === 0}
                        data-testid="artist-selection-delete"
                        onClick={() => {
                          if (selectedTracks.length === 0) return;
                          onRequestTrashTracks(selectedTracks);
                        }}
                        className="inline-flex min-h-[38px] shrink-0 items-center justify-center gap-1.5 rounded-[8px] border border-danger/40 bg-bg px-3 text-[12.5px] font-medium text-danger disabled:opacity-45"
                      >
                        <Trash2 size={15} aria-hidden="true" />
                        <span>Excluir</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </MobileSheet>
    </>
  );
});
