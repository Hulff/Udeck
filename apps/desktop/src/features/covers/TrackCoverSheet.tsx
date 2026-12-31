import { useEffect, useMemo, useRef, useState } from "react";
import type { Track } from "@udeck/contracts";
import { ArrowRight, Crop, Disc3, FolderOpen, Move, RotateCcw, Search } from "lucide-react";
import { CoverImage } from "../../components/CoverImage";
import { clearDecodedCoverCache } from "../../components/DeferredCover";
import { CoverSearchPanel, type CoverCandidate } from "../../components/mobile/CoverSearchPanel";
import { MobileSheet } from "../../components/mobile/MobileSheet";
import {
  clampDiscCoverAdjustment,
  DEFAULT_DISC_COVER_ADJUSTMENT,
  getDiscCoverAdjustment,
  getDiscCoverTransform,
  MAX_DISC_COVER_ZOOM,
  MIN_DISC_COVER_ZOOM,
  resetDiscCoverAdjustment,
  setDiscCoverAdjustment,
  type DiscCoverAdjustment,
} from "../../components/mobile/player/discCoverAdjustment";
import { bumpCoverVersion, resolveSafeCoverUrl, toCoverSizeUrl } from "../../lib/media";
import { isTauriRuntime, tauriInvoke } from "../../lib/tauriBridge";
import { buildTrackNormalizationPlan } from "../normalization/trackNormalization";

export interface TrackCoverSheetProps {
  track: Track | null;
  suggestedCoverUrl?: string | null;
  suggestedCoverLabel?: string | null;
  onClose: () => void;
  onApplied?: () => void;
}

type SheetStep = "main" | "search" | "preview" | "disc-crop";

export function TrackCoverSheet({
  track,
  suggestedCoverUrl = null,
  suggestedCoverLabel = null,
  onClose,
  onApplied,
}: TrackCoverSheetProps) {
  const [step, setStep] = useState<SheetStep>("main");
  const [previousStep, setPreviousStep] = useState<"main" | "search">("main");
  const [pendingCover, setPendingCover] = useState<{
    previewUrl: string;
    sourceUrl?: string;
    localBytesBase64?: string;
    cropExisting?: boolean;
    label?: string;
  } | null>(null);
  const [previewStatus, setPreviewStatus] = useState<"loading" | "loaded" | "error">("loading");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discAdjustment, setDiscAdjustment] = useState<DiscCoverAdjustment>(
    DEFAULT_DISC_COVER_ADJUSTMENT,
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchDistRef = useRef<number | null>(null);
  const discPreviewRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (track && suggestedCoverUrl) {
      setPreviousStep("main");
      setStep("preview");
      setPendingCover({
        previewUrl: suggestedCoverUrl,
        sourceUrl: suggestedCoverUrl,
        label: suggestedCoverLabel ?? "Capa sugerida (MusicBrainz)",
      });
      setPreviewStatus(resolveSafeCoverUrl(suggestedCoverUrl) ? "loading" : "error");
    } else {
      setPreviousStep("main");
      setStep("main");
      setPendingCover(null);
      setPreviewStatus("loading");
    }
    setSaving(false);
    setError(null);
    setDiscAdjustment(getDiscCoverAdjustment(track?.id));
    pointersRef.current.clear();
    pinchDistRef.current = null;
  }, [track?.id, suggestedCoverUrl, suggestedCoverLabel]);

  const cleanedTrackTitle = useMemo(() => {
    if (!track) return "";
    const plan = buildTrackNormalizationPlan(track);
    const titleItem = plan.items.find((i) => i.field === "title");
    return (titleItem?.previewAfter ?? track.title ?? "").trim();
  }, [track]);

  const handleSave = async () => {
    if (!track || !pendingCover || saving) return;
    setSaving(true);
    setError(null);
    try {
      try {
        if (pendingCover.cropExisting) {
          await tauriInvoke("trim_track_cover", {
            trackId: track.id,
          });
        } else {
          await tauriInvoke("apply_album_cover", {
            trackIds: [track.id],
            artist: track.artist || track.albumArtist || track.album_artist || "",
            album: track.album || "",
            sourceUrl: pendingCover.sourceUrl ?? null,
            localBytesBase64: pendingCover.localBytesBase64 ?? null,
            embedInFiles: true,
            singleTrackOnly: true,
          });
        }
      } catch (err) {
        if (isTauriRuntime()) throw err;
      }
      clearDecodedCoverCache();
      bumpCoverVersion([track.id]);
      resetDiscCoverAdjustment(track.id);
      window.dispatchEvent(
        new CustomEvent("udeck:covers-updated", { detail: { trackIds: [track.id] } }),
      );
      onApplied?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível salvar a capa.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <MobileSheet
      open={Boolean(track)}
      onClose={() => {
        if (!saving) onClose();
      }}
      title="Alterar capa"
      subtitle={track ? `${track.title} · ${track.artist || "Artista desconhecido"}` : undefined}
      maxHeight="88dvh"
      testId="track-cover-sheet"
    >
      {track && step === "main" && (
        <div className="flex flex-col gap-4 px-4 py-4">
          <div className="flex flex-col items-center gap-2">
            <div className="relative h-40 w-40 overflow-hidden rounded-[14px] border border-border-strong bg-bg">
              {track.coverRef ? (
                <CoverImage
                  src={toCoverSizeUrl(track.coverRef, "full")}
                  alt="Capa atual"
                  className="h-full w-full object-cover"
                  fallback={
                    <div className="grid h-full w-full place-items-center text-text-muted">
                      <Disc3 size={40} aria-hidden="true" />
                    </div>
                  }
                />
              ) : (
                <div className="grid h-full w-full place-items-center text-text-muted">
                  <Disc3 size={40} aria-hidden="true" />
                </div>
              )}
            </div>
            <span className="text-[12px] text-text-muted">
              {track.has_cover || track.coverRef ? "Capa atual do arquivo" : "Sem capa no momento"}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              data-testid="cover-sheet-search-online-btn"
              onClick={() => {
                setError(null);
                setStep("search");
              }}
              className="primary-button inline-flex min-h-[46px] items-center justify-center gap-2 text-[13.5px]"
            >
              <Search size={16} aria-hidden="true" />
              <span>Buscar online</span>
            </button>
            <button
              type="button"
              data-testid="cover-sheet-pick-local-btn"
              onClick={() => {
                setError(null);
                fileInputRef.current?.click();
              }}
              className="secondary-button inline-flex min-h-[46px] items-center justify-center gap-2 text-[13.5px]"
            >
              <FolderOpen size={16} aria-hidden="true" />
              <span>Escolher do aparelho</span>
            </button>
            {(track.has_cover || track.coverRef) && (
              <>
                <button
                  type="button"
                  data-testid="cover-sheet-adjust-disc-btn"
                  onClick={() => {
                    setError(null);
                    setDiscAdjustment(getDiscCoverAdjustment(track.id));
                    pointersRef.current.clear();
                    pinchDistRef.current = null;
                    setStep("disc-crop");
                  }}
                  className="secondary-button inline-flex min-h-[46px] items-center justify-center gap-2 text-[13.5px] sm:col-span-2"
                >
                  <Move size={16} aria-hidden="true" />
                  <span>Ajustar no disco</span>
                </button>
                <button
                  type="button"
                  data-testid="cover-sheet-crop-borders-btn"
                  onClick={() => {
                    setError(null);
                    const cropPreviewUrl = toCoverSizeUrl(track.coverRef, "full") || "";
                    setPendingCover({
                      previewUrl: cropPreviewUrl,
                      cropExisting: true,
                      label: "Recorte de bordas",
                    });
                    setPreviewStatus(resolveSafeCoverUrl(cropPreviewUrl) ? "loading" : "error");
                    setPreviousStep("main");
                    setStep("preview");
                  }}
                  className="secondary-button inline-flex min-h-[46px] items-center justify-center gap-2 text-[13.5px] sm:col-span-2"
                >
                  <Crop size={16} aria-hidden="true" />
                  <span>Recortar bordas</span>
                </button>
              </>
            )}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            data-testid="cover-sheet-file-input"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const reader = new FileReader();
              reader.onload = () => {
                if (typeof reader.result !== "string") return;
                setPendingCover({
                  previewUrl: reader.result,
                  localBytesBase64: reader.result,
                  label: file.name,
                });
                setPreviewStatus(resolveSafeCoverUrl(reader.result) ? "loading" : "error");
                setPreviousStep("main");
                setStep("preview");
              };
              reader.readAsDataURL(file);
              e.target.value = "";
            }}
          />
        </div>
      )}

      {track && step === "search" && (
        <CoverSearchPanel
          trackTitle={cleanedTrackTitle}
          album={track.album || ""}
          artist={track.artist || track.albumArtist || track.album_artist || ""}
          singleTrackOnly
          trackIds={[track.id]}
          onBack={() => setStep("main")}
          onSelectCover={(cand: CoverCandidate) => {
            setPendingCover({
              previewUrl: cand.preview_url,
              sourceUrl: cand.full_url,
              label: cand.album_title || cand.artist_name,
            });
            setPreviewStatus(resolveSafeCoverUrl(cand.preview_url) ? "loading" : "error");
            setPreviousStep("search");
            setStep("preview");
          }}
        />
      )}

      {track && step === "disc-crop" && (() => {
        const discTransform = getDiscCoverTransform(discAdjustment);
        const getPointerDistance = () => {
          const pts = Array.from(pointersRef.current.values());
          if (pts.length < 2) return null;
          return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        };
        return (
          <div className="flex flex-col items-center gap-4 px-4 py-4" data-testid="disc-crop-step">
            <p className="m-0 text-center text-[12px] text-text-muted">
              Arraste para posicionar e use o zoom para ajustar a capa no disco do player.
            </p>

            <div
              ref={discPreviewRef}
              data-testid="disc-crop-preview"
              className="relative aspect-square w-56 touch-none select-none overflow-hidden rounded-full border border-border-strong bg-surface"
              style={{ clipPath: "circle(50% at 50% 50%)" }}
              onPointerDown={(e) => {
                pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
                if (pointersRef.current.size === 2) {
                  pinchDistRef.current = getPointerDistance();
                }
                e.currentTarget.setPointerCapture?.(e.pointerId);
              }}
              onPointerMove={(e) => {
                const prev = pointersRef.current.get(e.pointerId);
                if (!prev) return;
                const dx = e.clientX - prev.x;
                const dy = e.clientY - prev.y;
                pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

                if (pointersRef.current.size >= 2) {
                  const nextDist = getPointerDistance();
                  if (nextDist && pinchDistRef.current && pinchDistRef.current > 0) {
                    const ratio = nextDist / pinchDistRef.current;
                    setDiscAdjustment((curr) =>
                      clampDiscCoverAdjustment({ ...curr, zoom: curr.zoom * ratio }),
                    );
                  }
                  pinchDistRef.current = nextDist;
                  return;
                }

                const rect = discPreviewRef.current?.getBoundingClientRect();
                const size = rect && rect.width > 0 ? rect.width : 224;
                setDiscAdjustment((curr) =>
                  clampDiscCoverAdjustment({
                    ...curr,
                    x: curr.x + dx / size,
                    y: curr.y + dy / size,
                  }),
                );
              }}
              onPointerUp={(e) => {
                pointersRef.current.delete(e.pointerId);
                if (pointersRef.current.size < 2) {
                  pinchDistRef.current = null;
                }
              }}
              onPointerCancel={(e) => {
                pointersRef.current.delete(e.pointerId);
                if (pointersRef.current.size < 2) {
                  pinchDistRef.current = null;
                }
              }}
              onWheel={(e) => {
                e.preventDefault();
                const delta = -e.deltaY * 0.002;
                setDiscAdjustment((curr) =>
                  clampDiscCoverAdjustment({ ...curr, zoom: curr.zoom + delta }),
                );
              }}
            >
              <div
                data-testid="disc-crop-transform"
                className="absolute inset-0 h-full w-full"
                style={
                  discTransform
                    ? { transform: discTransform, transformOrigin: "center center" }
                    : undefined
                }
              >
                <CoverImage
                  src={toCoverSizeUrl(track.coverRef, "full")}
                  alt="Prévia no disco"
                  highQuality
                  className="pointer-events-none h-full w-full object-cover"
                  fallback={
                    <div className="grid h-full w-full place-items-center text-text-muted">
                      <Disc3 size={40} aria-hidden="true" />
                    </div>
                  }
                />
              </div>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 rounded-full"
                style={{
                  background:
                    "repeating-radial-gradient(circle at center, rgba(0,0,0,0.16) 0px, rgba(0,0,0,0.16) 1.5px, transparent 2.5px, transparent 5.5px)",
                }}
              />
              <span
                aria-hidden="true"
                data-testid="disc-crop-spindle"
                className="pointer-events-none absolute top-1/2 left-1/2 z-10 h-[24px] w-[24px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-border-strong bg-black"
              />
            </div>

            <div className="flex w-full items-center gap-3">
              <label
                htmlFor="disc-crop-zoom-range"
                className="shrink-0 text-[12px] font-medium text-text-muted"
              >
                Zoom
              </label>
              <input
                id="disc-crop-zoom-range"
                type="range"
                data-testid="disc-crop-zoom-slider"
                min={MIN_DISC_COVER_ZOOM}
                max={MAX_DISC_COVER_ZOOM}
                step={0.05}
                value={discAdjustment.zoom}
                onChange={(e) => {
                  const nextZoom = Number(e.target.value);
                  setDiscAdjustment((curr) =>
                    clampDiscCoverAdjustment({ ...curr, zoom: nextZoom }),
                  );
                }}
                className="h-2 flex-1 accent-accent"
              />
              <span className="w-11 text-right font-mono text-[12px] text-text-muted tabular-nums">
                {discAdjustment.zoom.toFixed(2)}x
              </span>
            </div>

            <div className="flex w-full items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setStep("main")}
                className="secondary-button min-h-[44px] flex-1 text-[13px]"
              >
                Voltar
              </button>
              <button
                type="button"
                data-testid="disc-crop-reset-btn"
                onClick={() => setDiscAdjustment(DEFAULT_DISC_COVER_ADJUSTMENT)}
                className="secondary-button inline-flex min-h-[44px] items-center justify-center gap-1.5 px-3 text-[13px]"
              >
                <RotateCcw size={14} aria-hidden="true" />
                <span>Redefinir</span>
              </button>
              <button
                type="button"
                data-testid="disc-crop-save-btn"
                onClick={() => {
                  setDiscCoverAdjustment(track.id, discAdjustment);
                  onApplied?.();
                  onClose();
                }}
                className="primary-button min-h-[44px] flex-1 text-[13px]"
              >
                Salvar ajuste
              </button>
            </div>
          </div>
        );
      })()}

      {track && step === "preview" && pendingCover && (() => {
        const safePreviewUrl = resolveSafeCoverUrl(pendingCover.previewUrl);
        const trackTitleText = track.title || "Sem título";
        const trackArtistText = track.artist || track.albumArtist || track.album_artist || "Artista desconhecido";
        const trackAlbumText = track.album || "Sem álbum";
        return (
        <div className="flex flex-col gap-4 px-4 py-4" data-testid="cover-sheet-preview">
          <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-2.5">
            <div className="flex flex-col items-center gap-1.5 rounded-[12px] border border-border bg-bg/60 p-2.5 text-center">
              <span className="text-[11px] font-medium text-text-muted">Antes</span>
              <div className="relative h-24 w-24 overflow-hidden rounded-[10px] border border-border bg-bg">
                {track.coverRef ? (
                  <CoverImage
                    src={toCoverSizeUrl(track.coverRef, "thumb")}
                    alt="Capa atual"
                    className="h-full w-full object-cover"
                    fallback={
                      <div className="grid h-full w-full place-items-center text-text-muted">
                        <Disc3 size={24} aria-hidden="true" />
                      </div>
                    }
                  />
                ) : (
                  <div className="grid h-full w-full place-items-center text-text-muted">
                    <Disc3 size={24} aria-hidden="true" />
                  </div>
                )}
              </div>
              <div className="flex w-full min-w-0 flex-col gap-0.5 text-[11px]">
                <span className="truncate font-semibold text-text">{trackTitleText}</span>
                <span className="truncate text-text-muted">{trackArtistText}</span>
                <span className="truncate text-text-muted">{trackAlbumText}</span>
              </div>
            </div>

            <ArrowRight size={18} className="mt-12 text-text-muted" aria-hidden="true" />

            <div className="flex flex-col items-center gap-1.5 rounded-[12px] border border-accent/40 bg-bg/60 p-2.5 text-center">
              <span className="text-[11px] font-medium text-accent">Depois</span>
              <div className="relative h-24 w-24 overflow-hidden rounded-[10px] border-2 border-accent bg-bg">
                {safePreviewUrl && (
                  <img
                    src={safePreviewUrl}
                    alt="Prévia da nova capa"
                    data-testid="cover-sheet-preview-img"
                    onLoad={() => setPreviewStatus("loaded")}
                    onError={() => setPreviewStatus("error")}
                    className={
                      previewStatus === "error"
                        ? "hidden"
                        : "h-full w-full object-cover object-center"
                    }
                  />
                )}
                {(!safePreviewUrl || previewStatus === "error") && (
                  <div className="grid h-full w-full place-items-center text-text-muted">
                    <Disc3 size={24} aria-hidden="true" />
                  </div>
                )}
              </div>
              <div className="flex w-full min-w-0 flex-col gap-0.5 text-[11px]">
                <span className="truncate font-semibold text-text">{trackTitleText}</span>
                <span className="truncate text-text-muted">{trackArtistText}</span>
                <span className="truncate text-text-muted">{trackAlbumText}</span>
              </div>
            </div>
          </div>

          {pendingCover.label && (
            <p className="m-0 truncate text-center text-[12px] text-text-muted">
              {pendingCover.label}
            </p>
          )}

          {(error || previewStatus === "error" || !safePreviewUrl) && (
            <p className="m-0 text-center text-[12px] text-danger" role="alert">
              {error ?? "Não foi possível carregar a prévia da capa."}
            </p>
          )}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={() => setStep(previousStep)}
              className="secondary-button min-h-[44px] flex-1 text-[13px]"
            >
              Voltar
            </button>
            <button
              type="button"
              disabled={saving || previewStatus !== "loaded" || !safePreviewUrl}
              data-testid="cover-sheet-save-btn"
              onClick={() => void handleSave()}
              className="primary-button min-h-[44px] flex-1 text-[13px] disabled:cursor-not-allowed disabled:opacity-45"
            >
              {saving ? "Salvando…" : "Salvar capa"}
            </button>
          </div>
        </div>
        );
      })()}
    </MobileSheet>
  );
}
