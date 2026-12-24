import { memo } from "react";
import { Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward } from "lucide-react";
import { cn } from "../../../lib/cn";

export interface PlayerTransportProps {
  isPlaying: boolean;
  disabled: boolean;
  random: boolean;
  repeatMode: "off" | "queue" | "track";
  onToggleRandom: () => void;
  onPrev: () => void;
  onTogglePlayPause: () => void;
  onNext: () => void;
  onToggleRepeat: () => void;
}

export const PlayerTransport = memo(function PlayerTransport({
  isPlaying,
  disabled,
  random,
  repeatMode,
  onToggleRandom,
  onPrev,
  onTogglePlayPause,
  onNext,
  onToggleRepeat,
}: PlayerTransportProps) {
  return (
    <div
      className="mp-transport flex w-full shrink-0 items-center justify-between gap-2"
      role="group"
      aria-label="Controles de reprodução"
    >
      <button
        type="button"
        className={cn(
          "inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] hover:bg-surface",
          random ? "bg-surface-raised text-text" : "text-text-muted hover:text-text",
        )}
        aria-label="Aleatório"
        aria-pressed={random}
        onClick={onToggleRandom}
      >
        <Shuffle size={19} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface disabled:opacity-45"
        aria-label="Anterior"
        disabled={disabled}
        onClick={onPrev}
      >
        <SkipBack size={22} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="inline-grid h-[50px] w-[50px] place-items-center rounded-full bg-accent text-on-accent disabled:opacity-45"
        aria-label={isPlaying ? "Pausar" : "Tocar"}
        disabled={disabled}
        onClick={onTogglePlayPause}
      >
        {isPlaying ? <Pause size={22} aria-hidden="true" /> : <Play size={22} aria-hidden="true" />}
      </button>

      <button
        type="button"
        className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface disabled:opacity-45"
        aria-label="Próxima"
        disabled={disabled}
        onClick={onNext}
      >
        <SkipForward size={22} aria-hidden="true" />
      </button>

      <button
        type="button"
        className={cn(
          "inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] hover:bg-surface",
          repeatMode !== "off" ? "bg-surface-raised text-text" : "text-text-muted hover:text-text",
        )}
        aria-label={`Repetir: ${repeatMode === "off" ? "desativado" : repeatMode === "queue" ? "fila" : "faixa"}`}
        aria-pressed={repeatMode !== "off"}
        onClick={onToggleRepeat}
      >
        {repeatMode === "track" ? (
          <Repeat1 size={19} aria-hidden="true" />
        ) : (
          <Repeat size={19} aria-hidden="true" />
        )}
      </button>
    </div>
  );
});
