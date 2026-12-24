import { memo, useState } from "react";
import { ChevronDown, ChevronUp, Flame, Music2, Trash2, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { formatClock } from "../../lib/media";
import type { QueueItemInput } from "../../lib/playbackClock";
import { InfoTipButton } from "./ActionMenu";
import { MobileSheet } from "./MobileSheet";

export interface MobileQueueSheetProps {
  open: boolean;
  onClose: () => void;
  queue: QueueItemInput[];
  activeTrackId?: string | null;
  consume: boolean;
  onToggleConsume: () => void;
  onPlayIndex: (index: number) => void;
  onMoveItem: (fromPosition: number, toPosition: number) => void;
  onRemoveItem: (position: number) => void;
  onClearQueue: () => void;
}

export const MobileQueueSheet = memo(function MobileQueueSheet({
  open,
  onClose,
  queue,
  activeTrackId,
  consume,
  onToggleConsume,
  onPlayIndex,
  onMoveItem,
  onRemoveItem,
  onClearQueue,
}: MobileQueueSheetProps) {
  const [consumeInfoOpen, setConsumeInfoOpen] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const currentIdx = queue.findIndex((item) => Boolean(activeTrackId) && item.trackId === activeTrackId);

  return (
    <MobileSheet
      open={open}
      onClose={onClose}
      title={`Fila de reprodução (${queue.length})`}
      maxHeight="78dvh"
      testId="mobile-queue-sheet"
      headerRight={
        <div className="flex items-center gap-1.5">
          <div className="inline-flex items-center">
            <button
              type="button"
              aria-pressed={consume}
              onClick={onToggleConsume}
              className={cn(
                "inline-flex min-h-[38px] items-center gap-1.5 rounded-l-[10px] border px-2.5 text-[12px] font-medium",
                consume
                  ? "border-accent bg-surface-raised text-accent"
                  : "border-border bg-bg text-text-muted hover:text-text",
              )}
            >
              <Flame size={14} aria-hidden="true" />
              <span>Consumir</span>
            </button>
            <InfoTipButton
              label="Sobre Consumir"
              expanded={consumeInfoOpen}
              onToggle={() => setConsumeInfoOpen((prev) => !prev)}
              testId="queue-sheet-consume-info"
              className="h-[38px] w-[32px] rounded-l-none rounded-r-[10px] border border-l-0 border-border bg-bg"
            />
          </div>
          {queue.length > 0 && (
            <button
              type="button"
              data-testid="queue-sheet-clear-btn"
              onClick={() => setConfirmClearOpen(true)}
              className="inline-flex min-h-[38px] items-center gap-1 rounded-[10px] border border-border bg-bg px-2.5 text-[12px] text-text-muted hover:text-text"
              aria-label="Limpar fila"
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>Limpar</span>
            </button>
          )}
        </div>
      }
    >
      {consumeInfoOpen && (
        <div
          role="note"
          data-testid="queue-sheet-consume-note"
          className="mx-3 mt-2 rounded-[10px] border border-border bg-bg px-3 py-2 text-[12px] text-text-muted"
        >
          Remove cada música da fila automaticamente depois que ela termina de tocar.
        </div>
      )}

      {confirmClearOpen && (
        <div
          role="alertdialog"
          aria-label="Confirmar limpeza da fila"
          data-testid="queue-sheet-clear-confirm"
          className="mx-3 mt-2 flex items-center justify-between gap-2 rounded-[10px] border border-danger/40 bg-bg px-3 py-2 text-[12.5px]"
        >
          <span className="font-medium text-text">Limpar toda a fila?</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmClearOpen(false)}
              className="min-h-[34px] rounded-[8px] border border-border bg-surface px-2.5 text-[12px] text-text-muted"
            >
              Cancelar
            </button>
            <button
              type="button"
              data-testid="queue-sheet-clear-confirm-btn"
              onClick={() => {
                setConfirmClearOpen(false);
                onClearQueue();
              }}
              className="min-h-[34px] rounded-[8px] border border-danger/40 bg-danger/10 px-2.5 text-[12px] font-semibold text-danger"
            >
              Confirmar
            </button>
          </div>
        </div>
      )}
      {queue.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-text-muted">
          <Music2 size={28} aria-hidden="true" />
          <p className="text-[14px]">Fila vazia</p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-border px-2 pb-2">
          {queue.map((item, idx) => {
            const isCurrent = idx === currentIdx;
            const isPast = currentIdx >= 0 && idx < currentIdx;
            const showUpNextHeader = currentIdx >= 0 && idx === currentIdx + 1;

            return (
              <li key={`${item.trackId}-${idx}`} className="flex flex-col">
                {showUpNextHeader && (
                  <div className="px-2 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                    Tocando a seguir
                  </div>
                )}
                <div
                  className={cn(
                    "flex min-h-[56px] items-center gap-2 rounded-[10px] px-2 py-1.5",
                    isCurrent && "bg-surface-raised",
                    isPast && "opacity-45",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onPlayIndex(idx)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <span className="w-5 shrink-0 text-center text-[11.5px] text-text-muted tabular-nums">
                      {idx + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p
                        className={cn(
                          "truncate text-[14px] font-medium",
                          isCurrent ? "text-accent" : "text-text",
                        )}
                      >
                        {item.title}
                      </p>
                      <p className="truncate text-[12px] text-text-muted">
                        {item.artist}
                        {item.durationSec ? ` · ${formatClock(item.durationSec)}` : ""}
                      </p>
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center">
                    <button
                      type="button"
                      className="inline-grid h-[40px] w-[36px] place-items-center rounded-[8px] text-text-muted hover:bg-bg hover:text-text disabled:opacity-30"
                      aria-label={`Mover ${item.title} para cima`}
                      disabled={idx === 0}
                      onClick={(e) => {
                        e.stopPropagation();
                        onMoveItem(idx, idx - 1);
                      }}
                    >
                      <ChevronUp size={16} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="inline-grid h-[40px] w-[36px] place-items-center rounded-[8px] text-text-muted hover:bg-bg hover:text-text disabled:opacity-30"
                      aria-label={`Mover ${item.title} para baixo`}
                      disabled={idx === queue.length - 1}
                      onClick={(e) => {
                        e.stopPropagation();
                        onMoveItem(idx, idx + 1);
                      }}
                    >
                      <ChevronDown size={16} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="inline-grid h-[40px] w-[36px] place-items-center rounded-[8px] text-text-muted hover:bg-bg hover:text-text disabled:opacity-30"
                      aria-label={`Remover ${item.title} da fila`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (queue.length <= 1) {
                          onClearQueue();
                        } else {
                          onRemoveItem(idx);
                        }
                      }}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </MobileSheet>
  );
});
