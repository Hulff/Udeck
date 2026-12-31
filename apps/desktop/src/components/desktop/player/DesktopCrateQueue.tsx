import { memo, useEffect, useRef, useState, type CSSProperties, type WheelEvent } from "react";
import type { Track } from "@udeck/contracts";
import { ChevronLeft, ChevronRight, Disc3, Flame, ListStart, Play, Trash2 } from "lucide-react";
import { formatQueueDuration, toCoverSizeUrl } from "../../../lib/media";
import { getQueueItemSongId, type QueueItemInput } from "../../../lib/playbackClock";
import { CoverImage } from "../../CoverImage";

export interface DesktopCrateQueueProps {
  queue: QueueItemInput[];
  activeIndex: number;
  tracksById: Map<string, Track>;
  consume: boolean;
  confirmingClear: boolean;
  entranceActive?: boolean;
  onSetConfirmingClear: (val: boolean) => void;
  onToggleConsume: () => void;
  onClearQueue: () => void;
  onPlayIndex: (index: number) => void;
  onMoveItem: (fromPosition: number, toPosition: number) => void;
  onRemoveItem: (position: number) => void;
}

/**
 * Full-bleed horizontal Crate Queue of 96x96px disc cards with contextual
 * actions, wheel-to-horizontal scroll, auto-centering, and HTML5 DnD reorder.
 */
export const DesktopCrateQueue = memo(function DesktopCrateQueue({
  queue,
  activeIndex,
  tracksById,
  consume,
  confirmingClear,
  entranceActive = false,
  onSetConfirmingClear,
  onToggleConsume,
  onClearQueue,
  onPlayIndex,
  onMoveItem,
  onRemoveItem,
}: DesktopCrateQueueProps) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const dragIndexRef = useRef<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  const resolvedSelected =
    selectedIndex !== null && selectedIndex >= 0 && selectedIndex < queue.length
      ? selectedIndex
      : activeIndex >= 0 && activeIndex < queue.length
        ? activeIndex
        : queue.length > 0
          ? 0
          : null;

  const selectedItem = resolvedSelected !== null ? queue[resolvedSelected] : undefined;
  const selectedTrack = selectedItem?.trackId ? tracksById.get(selectedItem.trackId) : undefined;
  const selectedTitle = selectedTrack?.title || selectedItem?.title || "Faixa";

  // Auto-center active disc when activeIndex changes
  useEffect(() => {
    if (activeIndex < 0) return;
    const el = cardRefs.current.get(activeIndex);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    }
  }, [activeIndex]);

  const totalQueueSec = queue.reduce((sum, item) => sum + (item.durationSec ?? 0), 0);
  const queueCountLabel = `${queue.length} ${queue.length === 1 ? "faixa" : "faixas"}`;
  const queueSummary =
    totalQueueSec > 0 ? `${queueCountLabel} · ${formatQueueDuration(totalQueueSec)}` : queueCountLabel;

  const handleRailWheel = (e: WheelEvent<HTMLDivElement>) => {
    const el = railRef.current;
    if (!el) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      el.scrollLeft += e.deltaY;
    }
  };

  const handlePlayNext = () => {
    if (resolvedSelected === null || activeIndex < 0) return;
    const targetPos = resolvedSelected > activeIndex ? activeIndex + 1 : activeIndex;
    if (resolvedSelected !== targetPos) {
      onMoveItem(resolvedSelected, targetPos);
    }
  };

  return (
    <section
      data-testid="player-queue"
      className={`desktop-crate-queue flex shrink-0 flex-col${entranceActive ? " enter-el" : ""}`}
      style={entranceActive ? ({ "--ex": "0px", "--ey": "18px", "--ed": "190ms" } as CSSProperties) : undefined}
    >
      {/* Header (padding-inline: 28px) */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-[28px] pb-1 pt-2">
        <div className="flex items-baseline gap-2.5">
          <h2 className="m-0 text-[13.5px] font-semibold text-text">Fila em discos</h2>
          <span className="font-mono text-[11.5px] text-text-muted tabular-nums">
            {`Fila · ${queueSummary}`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedItem && resolvedSelected !== null && (
            <div
              data-testid="crate-context-bar"
              className="flex items-center gap-1.5 rounded-[10px] border border-border bg-surface/75 px-2 py-1"
            >
              <span className="max-w-[160px] truncate px-1 text-[12px] font-medium text-text">
                {selectedTitle}
              </span>
              <button
                type="button"
                onClick={() => onPlayIndex(resolvedSelected)}
                className="inline-flex min-h-[28px] items-center gap-1 rounded-[7px] bg-accent/15 px-2 text-[11.5px] font-semibold text-accent hover:bg-accent/25"
              >
                <Play size={12} aria-hidden="true" />
                <span>Tocar agora</span>
              </button>
              {activeIndex >= 0 && resolvedSelected !== activeIndex && (
                <button
                  type="button"
                  onClick={handlePlayNext}
                  className="inline-flex min-h-[28px] items-center gap-1 rounded-[7px] px-2 text-[11.5px] font-medium text-text-muted hover:bg-surface-raised hover:text-text"
                >
                  <ListStart size={12} aria-hidden="true" />
                  <span>Tocar a seguir</span>
                </button>
              )}
              <button
                type="button"
                aria-label={`Remover ${selectedTitle}`}
                onClick={() => onRemoveItem(resolvedSelected)}
                className="inline-grid h-[28px] w-[28px] place-items-center rounded-[7px] text-text-muted hover:bg-danger/15 hover:text-danger"
              >
                <Trash2 size={13} aria-hidden="true" />
              </button>
            </div>
          )}

          <button
            type="button"
            aria-label="Consumir"
            aria-pressed={consume}
            onClick={onToggleConsume}
            className={`player-chip-btn inline-flex min-h-[32px] items-center gap-1.5 px-2.5 text-[12px] font-medium ${
              consume ? "is-active" : ""
            }`}
          >
            <Flame size={13} aria-hidden="true" />
            <span>Consumir</span>
          </button>

          {!confirmingClear ? (
            <button
              type="button"
              disabled={queue.length === 0}
              onClick={() => onSetConfirmingClear(true)}
              className="player-chip-btn inline-flex min-h-[32px] items-center gap-1.5 px-2.5 text-[12px] font-medium disabled:opacity-45"
            >
              <span>Limpar fila</span>
            </button>
          ) : (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  onClearQueue();
                  onSetConfirmingClear(false);
                }}
                className="inline-flex min-h-[32px] items-center rounded-[8px] bg-danger/20 px-2.5 text-[12px] font-semibold text-danger"
              >
                Confirmar
              </button>
              <button
                type="button"
                onClick={() => onSetConfirmingClear(false)}
                className="player-chip-btn inline-flex min-h-[32px] items-center px-2.5 text-[12px] font-medium"
              >
                Cancelar
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Full-bleed horizontal disc rail */}
      <div
        ref={railRef}
        role="list"
        data-testid="desktop-crate-rail"
        onWheel={handleRailWheel}
        className="desktop-crate-rail no-scrollbar flex w-full snap-x snap-proximity items-end gap-[12px] overflow-x-auto px-[28px] pb-[12px] pt-[16px]"
      >
        {queue.map((item, idx) => {
          const track = item.trackId ? tracksById.get(item.trackId) : undefined;
          const title = track?.title || item.title || "Faixa";
          const artist = track?.artist || item.artist || "";
          const isCurrent = idx === activeIndex;
          const isPlayed = activeIndex >= 0 && idx < activeIndex;
          const isNext = activeIndex >= 0 && idx === activeIndex + 1;
          const isSelected = idx === resolvedSelected;
          const isDragOver = dragOverIndex === idx;
          const key = getQueueItemSongId(item) ?? `${item.trackId ?? "item"}-${idx}`;

          return (
            <div
              key={key}
              ref={(node) => {
                if (node) cardRefs.current.set(idx, node);
                else cardRefs.current.delete(idx);
              }}
              data-testid={`player-queue-row-${idx}`}
              data-current={isCurrent ? "true" : "false"}
              aria-current={isCurrent ? "true" : undefined}
              draggable
              onDragStart={() => {
                dragIndexRef.current = idx;
              }}
              onDragOver={(e) => {
                e.preventDefault();
                if (dragOverIndex !== idx) setDragOverIndex(idx);
              }}
              onDragLeave={() => {
                if (dragOverIndex === idx) setDragOverIndex(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const from = dragIndexRef.current;
                dragIndexRef.current = null;
                setDragOverIndex(null);
                if (from !== null && from !== idx) {
                  onMoveItem(from, idx);
                }
              }}
              onClick={() => setSelectedIndex(idx)}
              onDoubleClick={() => onPlayIndex(idx)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  onPlayIndex(idx);
                }
              }}
              tabIndex={0}
              role="listitem"
              aria-label={`#${idx + 1} ${title}${isCurrent ? " (Tocando)" : isNext ? " (Tocando a seguir)" : ""}`}
              className={`desktop-crate-card snap-start relative w-[96px] shrink-0 cursor-pointer select-none outline-none transition-transform duration-200 ${
                isSelected ? "is-selected" : ""
              } ${isCurrent ? "is-current" : ""} ${isPlayed ? "is-played" : ""} ${
                isDragOver ? "ring-2 ring-accent" : ""
              }`}
            >
              {/* Mini vinyl peeking at top when selected */}
              <span className="desktop-crate-minivinyl" aria-hidden="true" />

              <div className="desktop-crate-cover relative h-[96px] w-[96px] overflow-hidden rounded-[12px] border border-border bg-surface-raised">
                <CoverImage
                  src={toCoverSizeUrl(track?.coverRef, "thumb")}
                  alt=""
                  className="h-full w-full object-cover"
                  fallback={
                    <div className="grid h-full w-full place-items-center">
                      <Disc3 size={28} className="text-text-muted" aria-hidden="true" />
                    </div>
                  }
                />
                {isCurrent && (
                  <span className="absolute left-1.5 top-1.5 rounded-full bg-accent px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-on-accent">
                    Tocando
                  </span>
                )}
                {!isCurrent && isNext && (
                  <span className="sr-only">Tocando a seguir</span>
                )}
                <span className="absolute bottom-1 left-1.5 rounded bg-black/65 px-1 font-mono text-[9.5px] font-semibold text-white/90">
                  #{idx + 1}
                </span>

                {/* Hover/Focus quick reorder & remove */}
                <div className="desktop-crate-quick-actions absolute right-1 top-1 flex items-center gap-0.5 opacity-0 transition-opacity">
                  <button
                    type="button"
                    aria-label="Mover para cima"
                    title={`Mover ${title} para cima`}
                    disabled={idx === 0}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (idx > 0) onMoveItem(idx, idx - 1);
                    }}
                    className="grid h-5 w-5 place-items-center rounded bg-black/70 text-white disabled:opacity-30"
                  >
                    <ChevronLeft size={12} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="Mover para baixo"
                    title={`Mover ${title} para baixo`}
                    disabled={idx === queue.length - 1}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (idx < queue.length - 1) onMoveItem(idx, idx + 1);
                    }}
                    className="grid h-5 w-5 place-items-center rounded bg-black/70 text-white disabled:opacity-30"
                  >
                    <ChevronRight size={12} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="Remover da fila"
                    title={`Remover ${title} da fila`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveItem(idx);
                    }}
                    className="grid h-5 w-5 place-items-center rounded bg-black/70 text-white hover:text-warning"
                  >
                    <Trash2 size={11} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <p className="m-0 mt-1.5 truncate text-[11px] font-medium text-text">{title}</p>
              {artist && <p className="m-0 truncate text-[10px] text-text-muted">{artist}</p>}
            </div>
          );
        })}
      </div>
    </section>
  );
});
