import { useEffect, useMemo, useRef, useState } from "react";
import type { Track } from "@udeck/contracts";
import { ArrowRight, Crop, Disc3, FolderOpen, Search } from "lucide-react";
import { CoverImage } from "../../components/CoverImage";
import { clearDecodedCoverCache } from "../../components/DeferredCover";
import { CoverSearchPanel, type CoverCandidate } from "../../components/mobile/CoverSearchPanel";
import { MobileSheet } from "../../components/mobile/MobileSheet";
import { bumpCoverVersion, toCoverSizeUrl } from "../../lib/media";
import { isTauriRuntime, tauriInvoke } from "../../lib/tauriBridge";
import { buildTrackNormalizationPlan } from "../normalization/trackNormalization";

export interface TrackCoverSheetProps {
  track: Track | null;
  suggestedCoverUrl?: string | null;
  suggestedCoverLabel?: string | null;
  onClose: () => void;
  onApplied?: () => void;
}

type SheetStep = "main" | "search" | "preview";

export function TrackCoverSheet({
  track,
  suggestedCoverUrl = null,
  suggestedCoverLabel = null,
  onClose,
  onApplied,
}: TrackCoverSheetProps) {
  const [step, setStep] = useState<SheetStep>("main");
  const [pendingCover, setPendingCover] = useState<{
    previewUrl: string;
    sourceUrl?: string;
    localBytesBase64?: string;
    cropExisting?: boolean;
    label?: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (track && suggestedCoverUrl) {
      setStep("preview");
      setPendingCover({
        previewUrl: suggestedCoverUrl,
        sourceUrl: suggestedCoverUrl,
        label: suggestedCoverLabel ?? "Capa sugerida (MusicBrainz)",
      });
    } else {
      setStep("main");
      setPendingCover(null);
    }
    setSaving(false);
    setError(null);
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
              <button
                type="button"
                data-testid="cover-sheet-crop-borders-btn"
                onClick={() => {
                  setError(null);
                  setPendingCover({
                    previewUrl: toCoverSizeUrl(track.coverRef, "full") || "",
                    cropExisting: true,
                    label: "Recorte de bordas",
                  });
                  setStep("preview");
                }}
                className="secondary-button inline-flex min-h-[46px] items-center justify-center gap-2 text-[13.5px] sm:col-span-2"
              >
                <Crop size={16} aria-hidden="true" />
                <span>Recortar bordas</span>
              </button>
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
            setStep("preview");
          }}
        />
      )}

      {track && step === "preview" && pendingCover && (
        <div className="flex flex-col gap-4 px-4 py-4" data-testid="cover-sheet-preview">
          <div className="flex items-center justify-center gap-3">
            <div className="flex flex-col items-center gap-1">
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
              <span className="text-[11px] text-text-muted">Atual</span>
            </div>

            <ArrowRight size={18} className="text-text-muted" aria-hidden="true" />

            <div className="flex flex-col items-center gap-1">
              <div className="relative h-28 w-28 overflow-hidden rounded-[12px] border-2 border-accent bg-bg">
                <img
                  src={pendingCover.previewUrl}
                  alt="Prévia da nova capa"
                  data-testid="cover-sheet-preview-img"
                  className="h-full w-full object-cover object-center"
                />
              </div>
              <span className="text-[11px] font-medium text-accent">Nova capa</span>
            </div>
          </div>

          {pendingCover.label && (
            <p className="m-0 truncate text-center text-[12px] text-text-muted">
              {pendingCover.label}
            </p>
          )}

          {error && (
            <p className="m-0 text-center text-[12px] text-danger" role="alert">
              {error}
            </p>
          )}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={() => setStep("main")}
              className="secondary-button min-h-[44px] flex-1 text-[13px]"
            >
              Voltar
            </button>
            <button
              type="button"
              disabled={saving}
              data-testid="cover-sheet-save-btn"
              onClick={() => void handleSave()}
              className="primary-button min-h-[44px] flex-1 text-[13px]"
            >
              {saving ? "Salvando…" : "Salvar capa"}
            </button>
          </div>
        </div>
      )}
    </MobileSheet>
  );
}
