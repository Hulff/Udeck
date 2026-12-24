import { useState } from "react";
import type { MusicBrainzReleaseOption } from "@udeck/contracts";
import { Check, Disc3 } from "lucide-react";
import { cn } from "@/lib/cn";

interface MusicBrainzReleaseListProps {
  options: MusicBrainzReleaseOption[];
  selectedReleaseId: string | null;
  isEnglish: boolean;
  onSelect: (option: MusicBrainzReleaseOption) => void;
}

function formatReleaseTypeLabel(opt: MusicBrainzReleaseOption, isEnglish: boolean): string {
  if (opt.isCompilation) {
    return isEnglish ? "Compilation" : "Coletânea";
  }
  const primary = (opt.primaryType ?? "").trim().toLowerCase();
  if (primary === "album") return isEnglish ? "Album" : "Álbum";
  if (primary === "ep") return "EP";
  if (primary === "single") return "Single";
  return opt.primaryType || (isEnglish ? "Release" : "Lançamento");
}

function ReleaseCoverThumb({ coverUrl, title }: { coverUrl?: string | null; title: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="relative h-10 w-10 shrink-0 overflow-hidden rounded-[7px] border border-border bg-surface">
      {coverUrl && !failed ? (
        <img
          src={coverUrl}
          alt={title}
          loading="lazy"
          className="h-full w-full object-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="grid h-full w-full place-items-center text-text-muted">
          <Disc3 size={16} aria-hidden="true" />
        </div>
      )}
    </div>
  );
}

export function MusicBrainzReleaseList({
  options,
  selectedReleaseId,
  isEnglish,
  onSelect,
}: MusicBrainzReleaseListProps) {
  if (options.length === 0) return null;

  return (
    <div className="grid gap-1.5" data-testid="musicbrainz-release-options">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11.5px] font-semibold text-text">
          {isEnglish
            ? `Releases found (${options.length})`
            : `Lançamentos encontrados (${options.length})`}
        </span>
        {selectedReleaseId === null && (
          <span className="text-[11px] text-warning">
            {isEnglish ? "Select a release" : "Escolha um lançamento"}
          </span>
        )}
      </div>

      <div className="grid max-h-[220px] gap-1.5 overflow-y-auto pr-0.5">
        {options.map((opt) => {
          const isSelected = selectedReleaseId === opt.releaseId;
          const typeLabel = formatReleaseTypeLabel(opt, isEnglish);
          const metaParts = [
            opt.albumArtist,
            opt.year ? String(opt.year) : null,
            typeLabel,
            opt.trackNumber ? `${isEnglish ? "Track" : "Faixa"} ${opt.trackNumber}` : null,
            opt.discNumber && opt.discNumber > 1
              ? `${isEnglish ? "Disc" : "Disco"} ${opt.discNumber}`
              : opt.discNumber === 1
                ? `${isEnglish ? "Disc" : "Disco"} 1`
                : null,
          ].filter(Boolean);

          return (
            <button
              key={opt.releaseId}
              type="button"
              data-testid={`mb-release-option-${opt.releaseId}`}
              aria-pressed={isSelected}
              onClick={() => onSelect(opt)}
              className={cn(
                "flex min-h-[52px] w-full items-center gap-2.5 rounded-[9px] border px-2.5 py-1.5 text-left transition-colors",
                isSelected
                  ? "border-accent bg-accent/10"
                  : "border-border bg-bg hover:border-border-strong",
              )}
            >
              <ReleaseCoverThumb coverUrl={opt.coverUrl} title={opt.title} />

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <strong className="truncate text-[12.5px] font-semibold text-text">
                    {opt.title}
                  </strong>
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
                      opt.isCompilation
                        ? "bg-warning/15 text-warning"
                        : "bg-surface-raised text-text-muted",
                    )}
                  >
                    {typeLabel}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-[11px] text-text-muted">
                  {metaParts.join(" · ")}
                </p>
              </div>

              <span
                className={cn(
                  "inline-grid h-5 w-5 shrink-0 place-items-center rounded-full border",
                  isSelected
                    ? "border-accent bg-accent text-on-accent"
                    : "border-border-strong text-transparent",
                )}
                aria-hidden="true"
              >
                <Check size={12} />
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
