import { memo } from "react";
import type { Track } from "@udeck/contracts";
import { Heart, Info } from "lucide-react";
import { cn } from "../../../lib/cn";

type TrackWithExtras = Track & {
  bit_depth?: number | null;
  bitDepth?: number | null;
  sample_rate_hz?: number | null;
  sampleRateHz?: number | null;
  replay_gain_db?: number | null;
  replayGainDb?: number | null;
};

export interface PlayerMetadataProps {
  track?: TrackWithExtras | null;
  title: string;
  artist: string;
  album?: string | null;
  isFavorite: boolean;
  onToggleFavorite?: () => void;
  infoOpen: boolean;
  onToggleInfo: () => void;
}

function formatBytes(bytes?: number | null): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

export const PlayerMetadata = memo(function PlayerMetadata({
  track,
  title,
  artist,
  album,
  isFavorite,
  onToggleFavorite,
  infoOpen,
  onToggleInfo,
}: PlayerMetadataProps) {
  const effectiveAlbum = track?.album?.trim() || album?.trim() || null;
  const year = track?.year ?? null;
  const trackNum = track?.track_number ?? track?.trackNumber ?? null;
  const subParts = [
    effectiveAlbum,
    year ? String(year) : null,
    trackNum ? `Faixa ${trackNum}` : null,
  ].filter(Boolean);

  const codec = track?.codec?.trim() ? track.codec.trim().toUpperCase() : null;
  const bitDepth = track?.bit_depth ?? track?.bitDepth ?? null;
  const sampleRateHz = track?.sample_rate_hz ?? track?.sampleRateHz ?? null;
  const sampleRateLabel =
    sampleRateHz && sampleRateHz > 0
      ? `${(sampleRateHz / 1000).toFixed(sampleRateHz % 1000 === 0 ? 0 : 1)} kHz`
      : null;
  const qualityLabel =
    bitDepth && sampleRateLabel
      ? `${bitDepth}-bit / ${sampleRateLabel}`
      : sampleRateLabel || (bitDepth ? `${bitDepth}-bit` : null);
  const bitrateLabel =
    track?.bitrate_kbps && track.bitrate_kbps > 0 ? `${track.bitrate_kbps} kbps` : null;
  const sizeLabel = formatBytes(track?.file_size_bytes);
  const replayGain = track?.replay_gain_db ?? track?.replayGainDb ?? null;
  const replayGainLabel =
    typeof replayGain === "number" && Number.isFinite(replayGain)
      ? `RG ${replayGain >= 0 ? "+" : ""}${replayGain.toFixed(1)} dB`
      : null;

  const hasTechBadges = Boolean(codec || qualityLabel || bitrateLabel || sizeLabel || replayGainLabel);

  return (
    <div className="mp-metadata flex w-full flex-col gap-1.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[20px] font-bold leading-tight text-text">{title}</h2>
          <p className="truncate text-[13.5px] text-text-muted">{artist}</p>
          {subParts.length > 0 && (
            <p className="truncate text-[11.5px] text-text-muted">{subParts.join(" · ")}</p>
          )}
        </div>

        <div className="flex shrink-0 items-center">
          <button
            type="button"
            disabled={!onToggleFavorite}
            onClick={onToggleFavorite}
            aria-label={isFavorite ? "Remover dos favoritos" : "Favoritar faixa"}
            aria-pressed={isFavorite}
            className={cn(
              "inline-grid h-[44px] w-[44px] place-items-center rounded-[10px] hover:bg-surface disabled:opacity-40",
              isFavorite ? "text-text" : "text-text-muted hover:text-text",
            )}
          >
            <Heart
              size={19}
              aria-hidden="true"
              className={isFavorite ? "fill-current" : undefined}
            />
          </button>

          <button
            type="button"
            onClick={onToggleInfo}
            aria-label="Detalhes do arquivo"
            aria-expanded={infoOpen}
            className={cn(
              "inline-grid h-[44px] w-[44px] place-items-center rounded-[10px] hover:bg-surface",
              infoOpen ? "bg-surface-raised text-text" : "text-text-muted hover:text-text",
            )}
          >
            <Info size={19} aria-hidden="true" />
          </button>
        </div>
      </div>

      {hasTechBadges && (
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto whitespace-nowrap font-mono text-[10.5px] text-text-muted">
          {codec && (
            <span className="shrink-0 rounded-[6px] border border-border-strong bg-surface-raised px-1.5 py-0.5 font-semibold text-text">
              {codec}
            </span>
          )}
          {qualityLabel && (
            <span className="shrink-0 rounded-[6px] border border-border bg-surface px-1.5 py-0.5">
              {qualityLabel}
            </span>
          )}
          {bitrateLabel && (
            <span className="shrink-0 rounded-[6px] border border-border bg-surface px-1.5 py-0.5 tabular-nums">
              {bitrateLabel}
            </span>
          )}
          {sizeLabel && (
            <span className="shrink-0 rounded-[6px] border border-border bg-surface px-1.5 py-0.5 tabular-nums">
              {sizeLabel}
            </span>
          )}
          {replayGainLabel && (
            <span className="shrink-0 rounded-[6px] border border-border bg-surface px-1.5 py-0.5 tabular-nums">
              {replayGainLabel}
            </span>
          )}
        </div>
      )}

      {/* Inline expandable drawer: animates grid-template-rows 0fr -> 1fr (220ms) */}
      <div className={cn("mp-meta-drawer", infoOpen && "is-open")} aria-hidden={!infoOpen}>
        <div className="mp-meta-drawer-inner">
          <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-2 rounded-[10px] border border-border bg-surface p-2.5 text-[11.5px]">
            <div className="min-w-0">
              <span className="block text-[10px] text-text-muted">Álbum</span>
              <span className="block truncate font-medium text-text">
                {effectiveAlbum || "Sem álbum"}
              </span>
            </div>
            <div className="min-w-0">
              <span className="block text-[10px] text-text-muted">Ano / Faixa</span>
              <span className="block truncate font-medium text-text tabular-nums">
                {year ?? "—"} · {trackNum ? `#${trackNum}` : "—"}
              </span>
            </div>
            <div className="min-w-0">
              <span className="block text-[10px] text-text-muted">Formato</span>
              <span className="block truncate font-mono font-medium text-text">
                {[codec, qualityLabel].filter(Boolean).join(" · ") || "—"}
              </span>
            </div>
            <div className="min-w-0">
              <span className="block text-[10px] text-text-muted">Bitrate / Tamanho</span>
              <span className="block truncate font-mono font-medium text-text tabular-nums">
                {[bitrateLabel, sizeLabel].filter(Boolean).join(" · ") || "—"}
              </span>
            </div>
            {track?.path && (
              <div className="col-span-2 min-w-0">
                <span className="block text-[10px] text-text-muted">Arquivo local</span>
                <span className="no-scrollbar block overflow-x-auto whitespace-nowrap font-mono text-[10.5px] text-text-muted">
                  {track.path}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
