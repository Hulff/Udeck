import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ImageIcon, Loader2, Search } from "lucide-react";
import { cn } from "../../lib/cn";
import { resolveSafeCoverUrl } from "../../lib/media";
import { tauriInvoke } from "../../lib/tauriBridge";
import { ClearableInput } from "../ui/ClearableInput";

export type CoverSourceId = "coverartarchive" | "itunes" | "deezer" | "youtube_topic";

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
  year?: number | null;
  release_type?: string | null;
  is_compilation?: boolean;
  is_topic?: boolean;
  needs_square_crop?: boolean;
}

export interface CoverSearchPanelProps {
  album: string;
  artist: string;
  trackTitle?: string;
  singleTrackOnly?: boolean;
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
  { id: "youtube_topic", label: "Tema" },
];

function sourceLabel(src: CoverSourceId): string {
  if (src === "coverartarchive") return "CAA";
  if (src === "itunes") return "iTunes";
  if (src === "youtube_topic") return "Tema";
  return "Deezer";
}

function formatReleaseTypeLabel(cand: CoverCandidate): string | null {
  if (cand.is_compilation) return "Coletânea";
  const raw = (cand.release_type ?? "").trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower === "album") return "Álbum";
  if (lower === "compilation") return "Coletânea";
  if (lower === "ep") return "EP";
  if (lower === "single") return "Single";
  return raw;
}

export interface GroupedCoverCandidate extends CoverCandidate {
  sources: CoverSourceId[];
}

function normalizeCoverUrl(raw: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    return `${u.origin}${u.pathname}`.replace(/\/+$/, "").toLowerCase();
  } catch {
    return trimmed.split(/[?#]/)[0].replace(/\/+$/, "").toLowerCase();
  }
}

function sortAndDedupeCandidates(list: CoverCandidate[]): GroupedCoverCandidate[] {
  const grouped = new Map<string, GroupedCoverCandidate>();
  const urlKeyToGroupKey = new Map<string, string>();
  for (const cand of list) {
    const fullNorm = normalizeCoverUrl(cand.full_url);
    const previewNorm = normalizeCoverUrl(cand.preview_url);
    const metaKey = `${cand.artist_name.trim().toLowerCase()}|${cand.album_title.trim().toLowerCase()}|${cand.width}x${cand.height}`;
    const existingKey =
      (fullNorm && urlKeyToGroupKey.get(`f:${fullNorm}`)) ||
      (previewNorm && urlKeyToGroupKey.get(`p:${previewNorm}`)) ||
      urlKeyToGroupKey.get(`m:${metaKey}`) ||
      null;

    if (existingKey && grouped.has(existingKey)) {
      const target = grouped.get(existingKey)!;
      if (!target.sources.includes(cand.source)) {
        target.sources.push(cand.source);
      }
      if (cand.score > target.score || cand.width * cand.height > target.width * target.height) {
        grouped.set(existingKey, {
          ...cand,
          id: target.id,
          sources: target.sources,
        });
      }
      if (fullNorm) urlKeyToGroupKey.set(`f:${fullNorm}`, existingKey);
      if (previewNorm) urlKeyToGroupKey.set(`p:${previewNorm}`, existingKey);
      urlKeyToGroupKey.set(`m:${metaKey}`, existingKey);
      continue;
    }

    const key = fullNorm || previewNorm || `${cand.id}::${cand.full_url}`;
    grouped.set(key, {
      ...cand,
      sources: [cand.source],
    });
    if (fullNorm) urlKeyToGroupKey.set(`f:${fullNorm}`, key);
    if (previewNorm) urlKeyToGroupKey.set(`p:${previewNorm}`, key);
    urlKeyToGroupKey.set(`m:${metaKey}`, key);
  }
  return Array.from(grouped.values()).sort((a, b) => {
    const compDiff = Number(Boolean(a.is_compilation)) - Number(Boolean(b.is_compilation));
    if (compDiff !== 0) return compDiff;
    return b.score - a.score;
  });
}

export function CoverSearchPanel({
  album: initialAlbum,
  artist: initialArtist,
  trackTitle: initialTrackTitle = "",
  singleTrackOnly = false,
  trackIds,
  onBack,
  onApplied,
  onSelectCover,
}: CoverSearchPanelProps) {
  const [trackQuery, setTrackQuery] = useState(initialTrackTitle);
  const [albumQuery, setAlbumQuery] = useState(initialAlbum);
  const [artistQuery, setArtistQuery] = useState(initialArtist);
  const [sourceFilter, setSourceFilter] = useState<"all" | CoverSourceId>("all");
  const [candidates, setCandidates] = useState<GroupedCoverCandidate[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [embedInFiles, setEmbedInFiles] = useState(false);
  const [searching, setSearching] = useState(false);
  const [caaSearching, setCaaSearching] = useState(false);
  const [formCollapsed, setFormCollapsed] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedCandidateIds, setFailedCandidateIds] = useState<Record<string, boolean>>({});
  const searchSeqRef = useRef(0);

  useEffect(() => {
    setTrackQuery(initialTrackTitle);
    setAlbumQuery(initialAlbum);
    setArtistQuery(initialArtist);
  }, [initialTrackTitle, initialAlbum, initialArtist]);

  useEffect(() => {
    return () => {
      searchSeqRef.current += 1;
    };
  }, []);

  const runSearch = useCallback(
    async (
      nextTrack: string,
      nextAlbum: string,
      nextArtist: string,
      nextSource: "all" | CoverSourceId,
    ) => {
      const cleanTrack = nextTrack.trim();
      const cleanAlbum = nextAlbum.trim();
      const cleanArtist = nextArtist.trim();
      if (!cleanTrack && !cleanAlbum && !cleanArtist) return;

      const seq = ++searchSeqRef.current;
      setSearching(true);
      setCaaSearching(false);
      setError(null);
      setSelectedId(null);

      if (nextSource !== "all") {
        try {
          const res = await tauriInvoke<CoverCandidate[]>("search_cover_candidates", {
            album: cleanAlbum,
            artist: cleanArtist,
            track: cleanTrack || null,
            sources: [nextSource],
          });
          if (searchSeqRef.current !== seq) return;
          const nextList = sortAndDedupeCandidates(Array.isArray(res) ? res : []);
          setCandidates(nextList);
          if (nextList.length > 0) setFormCollapsed(true);
        } catch (err) {
          if (searchSeqRef.current !== seq) return;
          setError(err instanceof Error ? err.message : "Erro ao buscar capas.");
        } finally {
          if (searchSeqRef.current === seq) {
            setSearching(false);
          }
        }
        return;
      }

      // Progressive non-blocking search: show fast iTunes + Deezer immediately, then merge CAA
      setCandidates([]);
      setCaaSearching(true);
      let accumulated: GroupedCoverCandidate[] = [];
      let fastErr: unknown = null;
      let caaErr: unknown = null;

      const fastPromise = tauriInvoke<CoverCandidate[]>("search_cover_candidates", {
        album: cleanAlbum,
        artist: cleanArtist,
        track: cleanTrack || null,
        sources: ["itunes", "deezer"],
      })
        .then((res) => {
          if (searchSeqRef.current !== seq) return;
          const items = Array.isArray(res) ? res : [];
          accumulated = sortAndDedupeCandidates([...accumulated, ...items]);
          setCandidates(accumulated);
          if (accumulated.length > 0) setFormCollapsed(true);
        })
        .catch((err) => {
          fastErr = err;
        })
        .finally(() => {
          if (searchSeqRef.current === seq) {
            setSearching(false);
          }
        });

      const caaPromise = Promise.race([
        tauriInvoke<CoverCandidate[]>("search_cover_candidates", {
          album: cleanAlbum,
          artist: cleanArtist,
          track: cleanTrack || null,
          sources: ["coverartarchive"],
        }),
        new Promise<CoverCandidate[]>((_, reject) => {
          window.setTimeout(() => reject(new Error("Tempo esgotado no CAA.")), 10_000);
        }),
      ])
        .then((res) => {
          if (searchSeqRef.current !== seq) return;
          const items = Array.isArray(res) ? res : [];
          accumulated = sortAndDedupeCandidates([...accumulated, ...items]);
          setCandidates(accumulated);
        })
        .catch((err) => {
          caaErr = err;
        })
        .finally(() => {
          if (searchSeqRef.current === seq) {
            setCaaSearching(false);
          }
        });

      const ytTopicPromise = tauriInvoke<CoverCandidate[]>("search_cover_candidates", {
        album: cleanAlbum,
        artist: cleanArtist,
        track: cleanTrack || null,
        sources: ["youtube_topic"],
      })
        .then((res) => {
          if (searchSeqRef.current !== seq) return;
          const items = Array.isArray(res) ? res : [];
          accumulated = sortAndDedupeCandidates([...accumulated, ...items]);
          setCandidates(accumulated);
          if (accumulated.length > 0) setFormCollapsed(true);
        })
        .catch(() => undefined);

      await Promise.all([fastPromise, caaPromise, ytTopicPromise]);
      if (searchSeqRef.current !== seq) return;
      if (accumulated.length === 0 && fastErr && caaErr) {
        setError(fastErr instanceof Error ? fastErr.message : "Erro ao buscar capas.");
      }
    },
    [],
  );

  useEffect(() => {
    void runSearch(initialTrackTitle, initialAlbum, initialArtist, "all");
  }, [initialTrackTitle, initialAlbum, initialArtist, runSearch]);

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
        singleTrackOnly,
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
        {formCollapsed ? (
          <div className="flex items-center justify-between gap-2 rounded-[10px] border border-border-strong bg-bg px-3 py-2">
            <span className="min-w-0 truncate text-[12px] text-text-muted">
              {[albumQuery || trackQuery, artistQuery].filter(Boolean).join(" · ") || "Busca atual"}
            </span>
            <button
              type="button"
              data-testid="cover-search-toggle-form"
              onClick={() => setFormCollapsed(false)}
              className="secondary-button inline-flex min-h-[34px] shrink-0 items-center gap-1.5 px-2.5 text-[12px]"
            >
              <Search size={13} aria-hidden="true" />
              <span>Alterar busca</span>
            </button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="flex flex-col gap-1 sm:col-span-2">
                <span className="text-[12px] font-medium text-text-muted">Música</span>
                <ClearableInput
                  value={trackQuery}
                  onChange={(val) => {
                    searchSeqRef.current += 1;
                    setTrackQuery(val);
                  }}
                  placeholder="Nome da música"
                  ariaLabel="Música"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[12px] font-medium text-text-muted">Álbum</span>
                <ClearableInput
                  value={albumQuery}
                  onChange={(val) => {
                    searchSeqRef.current += 1;
                    setAlbumQuery(val);
                  }}
                  placeholder="Álbum"
                  ariaLabel="Álbum"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[12px] font-medium text-text-muted">Artista</span>
                <ClearableInput
                  value={artistQuery}
                  onChange={(val) => {
                    searchSeqRef.current += 1;
                    setArtistQuery(val);
                  }}
                  placeholder="Artista"
                  ariaLabel="Artista"
                />
              </label>
            </div>

            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={() => void runSearch(trackQuery, albumQuery, artistQuery, sourceFilter)}
                className="secondary-button inline-flex min-h-[34px] items-center gap-1.5 px-3 text-[12px]"
              >
                <Search size={13} aria-hidden="true" />
                <span>Buscar</span>
              </button>
            </div>
          </>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          {SOURCE_CHIPS.map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => {
                setSourceFilter(chip.id);
                void runSearch(trackQuery, albumQuery, artistQuery, chip.id);
              }}
              className={cn(
                "min-h-[32px] rounded-full border px-3 text-[12px] font-medium transition-colors",
                sourceFilter === chip.id
                  ? "border-accent bg-accent/15 text-accent"
                  : "border-border-strong bg-bg text-text-muted hover:text-text",
              )}
            >
              {chip.label}
            </button>
          ))}
        </div>

        {(searching || caaSearching) && (
          <div className="flex items-center gap-2 text-[12px] text-text-muted">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            <span>{searching ? "Buscando capas…" : "Buscando no CAA…"}</span>
          </div>
        )}

        {error && <p className="m-0 text-[12px] text-red-400">{error}</p>}

        {!searching && !caaSearching && candidates.length === 0 && (
          <div className="flex flex-col items-center gap-1 rounded-[12px] border border-border bg-bg px-4 py-6 text-center text-[12px] text-text-muted">
            <ImageIcon size={20} aria-hidden="true" />
            <span>Nenhuma capa encontrada para esta busca.</span>
          </div>
        )}

        {candidates.length > 0 && (
          <div className="grid grid-cols-2 gap-2.5">
            {candidates.slice(0, 8).map((cand) => {
              const selected = cand.id === selectedId;
              const typeLabel = formatReleaseTypeLabel(cand);
              const sourcesText = cand.sources.map(sourceLabel).join(" + ");
              const hasSquareCropPreview = Boolean(
                cand.needs_square_crop ||
                  cand.source === "youtube_topic" ||
                  cand.sources.includes("youtube_topic") ||
                  cand.is_topic,
              );
              const metaParts = [
                cand.year ? String(cand.year) : null,
                typeLabel,
                sourcesText,
              ].filter(Boolean);

              return (
                <button
                  key={cand.id}
                  type="button"
                  data-testid="cover-candidate-card"
                  data-crop-preview={hasSquareCropPreview ? "center-square" : undefined}
                  aria-pressed={selected}
                  onClick={() => setSelectedId(cand.id)}
                  className={cn(
                    "relative flex flex-col overflow-hidden rounded-[10px] bg-bg text-left transition-colors",
                    selected
                      ? "border-2 border-accent ring-2 ring-accent/50"
                      : "border border-border-strong hover:border-accent/60",
                  )}
                >
                  <div className="relative aspect-square w-full overflow-hidden bg-surface">
                    {(() => {
                      const safeThumbUrl = resolveSafeCoverUrl(cand.preview_url);
                      if (!safeThumbUrl || failedCandidateIds[cand.id]) {
                        return (
                          <div className="grid h-full w-full place-items-center text-text-muted">
                            <ImageIcon size={20} aria-hidden="true" />
                          </div>
                        );
                      }
                      return (
                        <img
                          src={safeThumbUrl}
                          alt={cand.album_title}
                          className="h-full w-full object-cover object-center"
                          loading="lazy"
                          onError={() =>
                            setFailedCandidateIds((prev) => ({ ...prev, [cand.id]: true }))
                          }
                        />
                      );
                    })()}
                    {hasSquareCropPreview && (
                      <span className="absolute bottom-1.5 left-1.5 inline-flex items-center rounded-full bg-bg/85 px-1.5 py-0.5 text-[10px] font-medium text-text">
                        Recorte 1:1
                      </span>
                    )}
                    {selected && (
                      <span className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[10.5px] font-semibold text-on-accent">
                        <Check size={12} aria-hidden="true" />
                        <span>Selecionada</span>
                      </span>
                    )}
                  </div>
                  <div className="flex flex-col gap-0.5 px-2 py-1.5">
                    <span className="truncate text-[11.5px] font-semibold text-text">
                      {cand.album_title || cand.artist_name}
                    </span>
                    <div className="flex items-center justify-between gap-1 text-[10.5px] text-text-muted">
                      <span className={cn("truncate", cand.is_compilation && "text-warning")}>
                        {metaParts.join(" · ")}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {cand.width}×{cand.height}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {selectedCand &&
          (selectedCand.needs_square_crop ||
            selectedCand.source === "youtube_topic" ||
            selectedCand.sources.includes("youtube_topic") ||
            selectedCand.is_topic) && (
            <p className="m-0 rounded-[8px] border border-border bg-bg px-2.5 py-1.5 text-[11.5px] text-text-muted">
              Prévia com recorte central 1:1 (aplicado ao salvar).
            </p>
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
          disabled={!selectedCand || applying || searching}
          onClick={() => void handleApply()}
          className="primary-button min-h-[44px] flex-1 text-[13px] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {applying ? "Aplicando…" : onSelectCover ? "Usar capa" : "Aplicar capa"}
        </button>
      </div>
    </div>
  );
}
