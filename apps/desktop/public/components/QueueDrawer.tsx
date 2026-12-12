import type { QueueItem } from "@udeck/contracts";
import { ChevronDown, ChevronUp, Music2, Play, Trash2, Volume2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { useMediaQuery } from "@/hooks/useMediaQuery";

export interface QueueDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  queue: QueueItem[];
  activeTrackId?: string | null;
  isPlaying: boolean;
  onPlayIndex: (index: number) => void;
  onMoveItem: (fromPosition: number, toPosition: number) => void;
  onRemoveItem: (position: number) => void;
  onClearQueue: () => void;
}

function formatDuration(sec: number | null): string {
  if (sec === null || sec <= 0) return "—";
  const safe = Math.floor(sec);
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function QueueDrawer({
  open,
  onOpenChange,
  queue,
  activeTrackId,
  isPlaying,
  onPlayIndex,
  onMoveItem,
  onRemoveItem,
  onClearQueue,
}: QueueDrawerProps) {
  const isDesktop = useMediaQuery("(min-width: 768px)");
  const direction = isDesktop ? "right" : "bottom";

  const countDescription =
    queue.length === 0
      ? "Nenhuma faixa na fila"
      : queue.length === 1
        ? "1 faixa na fila"
        : `${queue.length} faixas na fila`;

  const activeIndex = activeTrackId ? queue.findIndex((item) => item.trackId === activeTrackId) : -1;

  return (
    <Drawer open={open} direction={direction} onOpenChange={onOpenChange}>
      <DrawerContent aria-label="Fila de reprodução">
        <DrawerHeader>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <DrawerTitle>Fila de reprodução</DrawerTitle>
              <DrawerDescription>{countDescription}</DrawerDescription>
            </div>
            <button
              type="button"
              className="icon-button inline-grid min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-[10px] border-0"
              aria-label="Fechar fila"
              onClick={() => onOpenChange(false)}
            >
              <X size={18} />
            </button>
          </div>
        </DrawerHeader>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {queue.length === 0 ? (
            <div className="grid place-items-center gap-2 rounded-[12px] border border-border bg-bg p-6 text-center text-text-muted">
              <Music2 size={24} aria-hidden="true" />
              <p className="m-0 text-[13px]">Nenhuma faixa na fila.</p>
            </div>
          ) : (
            <ul className="m-0 grid list-none gap-2 p-0">
              {queue.map((item, idx) => {
                const isCurrent = idx === activeIndex;
                return (
                  <li
                    key={`${item.trackId ?? "track"}-${item.position}`}
                    aria-current={isCurrent ? "true" : undefined}
                    className={`flex items-center gap-1 rounded-[10px] border p-1.5 transition-colors ${
                      isCurrent
                        ? "border-accent bg-surface-raised"
                        : "border-border bg-bg hover:border-border-strong"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onPlayIndex(item.position)}
                      aria-label={`Tocar ${item.title}`}
                      className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2.5 rounded-[8px] border-0 bg-transparent px-2 text-left text-text hover:bg-surface"
                    >
                      <span
                        className={`grid h-6 w-6 shrink-0 place-items-center rounded-[6px] text-[11px] tabular-nums ${
                          isCurrent ? "bg-accent text-on-accent" : "bg-surface text-text-muted"
                        }`}
                      >
                        {isCurrent && isPlaying ? (
                          <Volume2 size={13} aria-hidden="true" />
                        ) : isCurrent ? (
                          <Play size={12} aria-hidden="true" />
                        ) : (
                          idx + 1
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-[13px] font-medium ${isCurrent ? "text-accent" : "text-text"}`}>
                          {item.title}
                        </span>
                        <span className="block truncate text-[11px] text-text-muted">
                          {item.artist} · <span className="tabular-nums">{formatDuration(item.durationSec)}</span>
                        </span>
                      </span>
                    </button>

                    <div className="flex shrink-0 items-center">
                      <button
                        type="button"
                        aria-label={`Mover ${item.title} para cima`}
                        title="Mover para cima"
                        disabled={idx === 0}
                        onClick={() => onMoveItem(item.position, item.position - 1)}
                        className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[8px] border-0 bg-transparent text-text-muted hover:bg-surface hover:text-text disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <ChevronUp size={16} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Mover ${item.title} para baixo`}
                        title="Mover para baixo"
                        disabled={idx === queue.length - 1}
                        onClick={() => onMoveItem(item.position, item.position + 1)}
                        className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[8px] border-0 bg-transparent text-text-muted hover:bg-surface hover:text-text disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <ChevronDown size={16} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remover ${item.title} da fila`}
                        title="Remover da fila"
                        onClick={() => onRemoveItem(item.position)}
                        className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[8px] border-0 bg-transparent text-text-muted hover:bg-surface hover:text-warning"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {queue.length > 0 && (
          <DrawerFooter>
            <Button
              type="button"
              variant="secondary"
              className="min-h-[44px]"
              onClick={onClearQueue}
            >
              Limpar fila
            </Button>
          </DrawerFooter>
        )}
      </DrawerContent>
    </Drawer>
  );
}
