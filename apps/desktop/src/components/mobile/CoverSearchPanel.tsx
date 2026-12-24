import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Check, ImageIcon, Loader2, Search } from "lucide-react";
import { cn } from "../../lib/cn";
import { tauriInvoke } from "../../lib/tauriBridge";
import { ClearableInput } from "../ui/ClearableInput";

export type CoverSourceId = "coverartarchive" | "itunes" | "deezer";

export interface CoverCandidate {
  id: string;
  source: CoverSourceId;
  preview_url: string;
  full_url: string;
  width: number;
  height: number;
  album_title: string;
  artist_name: string;
  score: number;
}

export interface CoverSearchPanelProps {
  album: string;
  artist: string;
  trackIds: string[];
  onBack: () => void;
  onApplied?: () => void;
  onSelectCover?: (candidate: CoverCandidate) => void;
}

const SOURCE_CHIPS: Array<{ id: "all" | CoverSourceId; label: string }> = [
  { id: "all", label: "Todas" },
  { id: "coverartarchive", label: "CAA" },
  { id: "itunes", label: "iTunes" },
  { id: "deezer", label: "Deezer" },
];

function sourceLabel(src: CoverSourceId): string {
  if (src === "coverartarchive") return "CAA";
  if (src === "itunes") return "iTunes";
  return "Deezer";
}

export function CoverSearchPanel({
  album: initialAlbum,
  artist: initialArtist,
  trackIds,
  onBack,
  onApplied,
  onSelectCover,
}: CoverSearchPanelProps) {
  const [albumQuery, setAlbumQuery] = useState(initialAlbum);
  const [artistQuery, setArtistQuery] = useState(initialArtist);
  const [sourceFilter, setSourceFilter] = useState<"all" | CoverSourceId>("all");
  const [candidates, setCandidates] = useState<CoverCandidate[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [embedInFiles, setEmbedInFiles] = useState(false);
  const [searching, setSearching] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runSearch = useCallback(
    async (nextAlbum: string, nextArtist: string, nextSource: "all" | CoverSourceId) => {
      if (!nextAlbum.trim() && !nextArtist.trim()) return;
      setSearching(true);
      setError(null);
      try {
        const res = await tauriInvoke<CoverCandidate[]>("search_cover_candidates", {
          album: nextAlbum.trim(),
          artist: nextArtist.trim(),
          sources: nextSource === "all" ? undefined : [nextSource],
        });
        setCandidates(Array.isArray(res) ? res : []);
        setSelectedId(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Erro ao buscar capas.");
      } finally {
        setSearching(false);
      }
    },
    [],
  );

  useEffect(() => {
    void runSearch(initialAlbum, initialArtist, "all");
  }, [initialAlbum, initialArtist, runSearch]);

  const selectedCand = candidates.find((c) => c.id === selectedId) ?? null;

  const handleApply = async () => {
    if (!selectedCand || applying) return;
    if (onSelectCover) {
      onSelectCover(selectedCand);
      return;
    }
    setApplying(true);
    setError(null);
    try {
      await tauriInvoke("apply_album_cover", {
        trackIds,
        artist: artistQuery.trim() || initialArtist,
        album: albumQuery.trim() || initialAlbum,
        sourceUrl: selectedCand.full_url,
        embedInFiles,
      });
      onApplied?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao aplicar capa.");
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[8px] px-2 text-[13px] font-medium text-text hover:bg-surface-raised"
        >
          <ArrowLeft size={16} aria-hidden="true" />
          <span>Voltar</span>
        </button>
        <span className="text-[13px] font-semibold text-text">Buscar capa</span>
        <span className="w-[60px]" aria-hidden="true" />
      </div>

      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-[12px] font-medium text-text-muted">Álbum</span>
            <ClearableInput
              value={albumQuery}
              onChange={setAlbumQuery}
              placeholder="Álbum"
              ariaLabel="Álbum"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[12px] font-medium text-text-muted">Artista</span>
            <ClearableInput
              value={artistQuery}
              onChange={setArtistQuery}
              placeholder="Artista"
              ariaLabel="Artista"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {SOURCE_CHIPS.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => {
                  setSourceFilter(chip.id);
                  void runSearch(albumQuery, artistQuery, chip.id);
                }}
                className={cn(
                  "min-h-[32px] rounded-full border px-3 text-[12px] font-medium transition-colors",
                  sourceFilter === chip.id
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-border bg-bg text-text-muted hover:text-text",
                )}
              >
                {chip.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={searching}
            onClick={() => void runSearch(albumQuery, artistQuery, sourceFilter)}
            className="secondary-button inline-flex min-h-[34px] items-center gap-1.5 px-3 text-[12px]"
          >
            <Search size={13} aria-hidden="true" />
            <span>Buscar</span>
          </button>
        </div>

        {searching && (
          <div className="flex items-center gap-2 text-[12px] text-text-muted">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            <span>Buscando capas…</span>
          </div>
        )}

        {error && <p className="m-0 text-[12px] text-red-400">{error}</p>}

        {!searching && candidates.length === 0 && (
          <div className="flex flex-col items-center gap-1 rounded-[12px] border border-border bg-bg px-4 py-6 text-center text-[12px] text-text-muted">
            <ImageIcon size={20} aria-hidden="true" />
            <span>Nenhuma capa encontrada para esta busca.</span>
          </div>
        )}

        {candidates.length > 0 && (
          <div className="grid grid-cols-2 gap-2.5">
            {candidates.slice(0, 6).map((cand) => {
              const selected = cand.id === selectedId;
              return (
                <button
                  key={cand.id}
                  type="button"
                  data-testid="cover-candidate-card"
                  onClick={() => setSelectedId(cand.id)}
                  className={cn(
                    "relative flex flex-col overflow-hidden rounded-[10px] border bg-bg text-left transition-colors",
                    selected ? "border-accent ring-2 ring-accent/40" : "border-border hover:border-border-strong",
                  )}
                >
                  <div className="relative aspect-square w-full overflow-hidden bg-surface">
                    <img
                      src={cand.preview_url}
                      alt={cand.album_title}
                      className="h-full w-full object-cover"
                      loading="lazy"
                    />
                    {selected && (
                      <span className="absolute top-1.5 right-1.5 grid h-6 w-6 place-items-center rounded-full bg-accent text-on-accent">
                        <Check size={14} />
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-1 px-2 py-1.5 text-[11px] text-text-muted">
                    <span className="truncate font-medium text-text">
                      {cand.width}×{cand.height} · {sourceLabel(cand.source)}
                    </span>
                    <span className="shrink-0 tabular-nums">{cand.score}%</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {!onSelectCover && (
          <label className="flex min-h-[36px] cursor-pointer items-center gap-2 rounded-[10px] border border-border bg-bg px-2.5 py-1.5 text-[12px] text-text">
            <input
              type="checkbox"
              className="h-4 w-4 shrink-0 accent-[var(--color-accent)]"
              checked={embedInFiles}
              onChange={(e) => setEmbedInFiles(e.target.checked)}
            />
            <span>Embutir nos arquivos de áudio</span>
          </label>
        )}
      </div>

      <div className="sticky bottom-0 z-10 flex items-center gap-2 border-t border-border bg-surface px-4 py-3">
        <button
          type="button"
          onClick={onBack}
          className="secondary-button min-h-[44px] flex-1 text-[13px]"
        >
          Cancelar
        </button>
        <button
          type="button"
          disabled={!selectedCand || applying}
          onClick={() => void handleApply()}
          className="primary-button min-h-[44px] flex-1 text-[13px] disabled:opacity-45"
        >
          {applying ? "Aplicando…" : onSelectCover ? "Usar capa" : "Aplicar capa"}
        </button>
      </div>
    </div>
  );
}
