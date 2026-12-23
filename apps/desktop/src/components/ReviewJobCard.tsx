import { useEffect, useState } from "react";
import { Download, Music2, RefreshCw, Search, TriangleAlert } from "lucide-react";
import type {
  ChatCandidateSnapshot,
  DownloadJob,
  ReviewAction,
  ReviewReason,
} from "@udeck/contracts";
import { CoverImage } from "./CoverImage";
import { normalizeScorePercent } from "../lib/score";
import { YouTubeEmbedPreview } from "./YouTubeEmbedPreview";

interface NormalizedCandidate {
  id: string;
  title: string;
  artist: string;
  durationSec: number | null;
  similarity: number | null;
  coverRef: string | null;
}

interface ReviewJobCardProps {
  job: DownloadJob;
  busy: boolean;
  fallbackCandidates?: ChatCandidateSnapshot[];
  onResolveReview: (jobId: string, action: ReviewAction) => void;
  getCandidateAudioPreview?: (candidateId: string, signal?: AbortSignal) => Promise<Blob>;
  getCandidateEmbed?: (candidateId: string, signal?: AbortSignal) => Promise<{ embed_url: string }>;
  activePreviewKey?: string | null;
  onTogglePreview?: (key: string) => void;
}

const REVIEW_REASON_LABELS: Record<ReviewReason, string> = {
  no_confident_match: "Nenhuma opção confiável encontrada. Escolha uma opção ou refine a busca.",
  ambiguous: "Encontramos mais de uma opção parecida. Escolha qual baixar.",
  already_in_library: "Essa faixa já existe na sua biblioteca.",
  duration_mismatch: "A duração das opções encontradas difere da faixa esperada.",
};

function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "Duração desconhecida";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function getSafeReviewMessage(job: DownloadJob, reason: ReviewReason): string {
  const raw = job.reviewMessage?.trim();
  if (raw && !/NEEDS_REVIEW:|score=|https?:\/\/|youtube\.com|youtu\.be/i.test(raw)) {
    return raw;
  }
  return REVIEW_REASON_LABELS[reason];
}

function normalizeCandidates(
  job: DownloadJob,
  fallbackCandidates: ChatCandidateSnapshot[] = [],
): NormalizedCandidate[] {
  const rawList = job.needs_review_candidates ?? [];
  if (rawList.length > 0) {
    return rawList.slice(0, 3).map((item) => {
      const artist =
        ("artist" in item && typeof item.artist === "string" && item.artist.trim()) ||
        (typeof item.channel === "string" && item.channel.trim()) ||
        "Artista desconhecido";
      const durationSec =
        "durationSec" in item && item.durationSec !== undefined
          ? item.durationSec
          : (item.duration_sec ?? null);
      const normalizedScore =
        "score" in item && typeof item.score === "number" ? normalizeScorePercent(item.score) : null;
      const similarity =
        "similarity" in item && typeof item.similarity === "number"
          ? item.similarity
          : normalizedScore !== null
            ? normalizedScore / 100
            : null;
      const coverRef =
        "coverRef" in item && typeof item.coverRef === "string" && item.coverRef.trim()
          ? item.coverRef
          : null;
      return {
        id: item.id,
        title: item.title,
        artist,
        durationSec,
        similarity,
        coverRef,
      };
    });
  }
  return fallbackCandidates.slice(0, 3).map((c) => ({
    id: c.id,
    title: c.title,
    artist: c.artist || "Artista desconhecido",
    durationSec: c.durationSec,
    similarity: c.similarity,
    coverRef: c.coverRef ?? null,
  }));
}

export function ReviewJobCard({
  job,
  busy,
  fallbackCandidates = [],
  onResolveReview,
  getCandidateAudioPreview,
  getCandidateEmbed,
  activePreviewKey,
  onTogglePreview,
}: ReviewJobCardProps) {
  const [refineOpen, setRefineOpen] = useState(false);
  const [refineQuery, setRefineQuery] = useState(job.query);
  const [localPreviewKey, setLocalPreviewKey] = useState<string | null>(null);

  useEffect(() => {
    setRefineQuery(job.query);
    setLocalPreviewKey(null);
  }, [job.job_id, job.query]);

  const resolvedPreviewKey = activePreviewKey !== undefined ? activePreviewKey : localPreviewKey;
  const togglePreview = (key: string) => {
    if (onTogglePreview) {
      onTogglePreview(key);
    } else {
      setLocalPreviewKey((cur) => (cur === key ? null : key));
    }
  };

  const reason: ReviewReason = job.reviewReason ?? "no_confident_match";
  const isAlreadyInLibrary = reason === "already_in_library";
  const isStale = Boolean(job.staleCandidates);
  const candidates = isStale || isAlreadyInLibrary ? [] : normalizeCandidates(job, fallbackCandidates);

  const submitRefine = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = refineQuery.trim();
    if (!trimmed) return;
    setRefineOpen(false);
    onResolveReview(job.job_id, { type: "refine", query: trimmed });
  };

  return (
    <div
      data-testid={`review-job-${job.job_id}`}
      data-review-job-id={job.job_id}
      className="rounded-[10px] border border-border-strong bg-bg p-3.5 grid gap-3"
    >
      <div className="flex items-start gap-2.5">
        <TriangleAlert size={16} className="text-warning shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0 grid gap-0.5">
          <strong className="text-[13px] font-semibold text-text truncate">{job.query}</strong>
          <p className="text-[12px] text-text-muted m-0">
            {isAlreadyInLibrary ? "Essa faixa já existe na sua biblioteca." : getSafeReviewMessage(job, reason)}
          </p>
        </div>
      </div>

      {isAlreadyInLibrary ? (
        <div className="grid gap-2.5">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="primary-button min-h-[44px] px-3.5 text-[12px]"
              disabled={busy}
              onClick={() => onResolveReview(job.job_id, { type: "keep_existing" })}
            >
              Manter a existente
            </button>
            <button
              type="button"
              className="secondary-button min-h-[44px] px-3.5 text-[12px]"
              disabled={busy}
              onClick={() => onResolveReview(job.job_id, { type: "download_anyway" })}
            >
              Baixar mesmo assim
            </button>
            <button
              type="button"
              className="secondary-button min-h-[44px] px-3.5 text-[12px]"
              disabled={busy}
              aria-expanded={refineOpen}
              onClick={() => setRefineOpen((open) => !open)}
            >
              Buscar outra versão
            </button>
          </div>
          {refineOpen && (
            <form className="flex flex-wrap items-center gap-2" onSubmit={submitRefine}>
              <input
                type="text"
                aria-label="Termo de busca refinado"
                value={refineQuery}
                onChange={(e) => setRefineQuery(e.target.value)}
                className="flex-1 min-w-[200px] min-h-[44px] px-3 rounded-[10px] bg-surface border border-border-strong text-text text-[13px]"
              />
              <button type="submit" className="primary-button min-h-[44px] px-4 text-[12px]" disabled={busy || !refineQuery.trim()}>
                Buscar
              </button>
            </form>
          )}
        </div>
      ) : isStale ? (
        <div className="grid gap-2.5">
          <p className="text-[12px] text-warning m-0">As opções anteriores expiraram.</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="primary-button min-h-[44px] inline-flex items-center gap-1.5 px-3.5 text-[12px]"
              disabled={busy}
              onClick={() => onResolveReview(job.job_id, { type: "retry" })}
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Buscar de novo</span>
            </button>
            <button
              type="button"
              className="secondary-button min-h-[44px] inline-flex items-center gap-1.5 px-3.5 text-[12px]"
              disabled={busy}
              aria-expanded={refineOpen}
              onClick={() => setRefineOpen((open) => !open)}
            >
              <Search size={14} aria-hidden="true" />
              <span>Buscar com outro termo</span>
            </button>
            <button
              type="button"
              className="secondary-button min-h-[44px] px-3.5 text-[12px]"
              disabled={busy}
              onClick={() => onResolveReview(job.job_id, { type: "skip" })}
            >
              Ignorar
            </button>
          </div>
          {refineOpen && (
            <form className="flex flex-wrap items-center gap-2" onSubmit={submitRefine}>
              <input
                type="text"
                aria-label="Termo de busca refinado"
                value={refineQuery}
                onChange={(e) => setRefineQuery(e.target.value)}
                className="flex-1 min-w-[200px] min-h-[44px] px-3 rounded-[10px] bg-surface border border-border-strong text-text text-[13px]"
              />
              <button type="submit" className="primary-button min-h-[44px] px-4 text-[12px]" disabled={busy || !refineQuery.trim()}>
                Buscar
              </button>
            </form>
          )}
        </div>
      ) : (
        <div className="grid gap-2.5">
          {candidates.length > 0 && (
            <div className="result-list">
              {candidates.map((cand, index) => {
                const previewKey = `review:${job.job_id}:${cand.id}`;
                const isPreviewOpen = resolvedPreviewKey === previewKey;
                return (
                  <div key={cand.id} className="grid gap-2">
                    <article
                      className="result-card"
                      data-testid={`review-candidate-${cand.id}`}
                      data-candidate-id={cand.id}
                    >
                      <div className="cover overflow-hidden">
                        <CoverImage
                          src={cand.coverRef}
                          alt=""
                          className="h-full w-full object-cover"
                          fallback={
                            <>
                              <Music2 size={19} aria-hidden="true" />
                              <span>0{index + 1}</span>
                            </>
                          }
                        />
                      </div>
                      <div className="result-info">
                        <h3>{cand.title}</h3>
                        <p>
                          {cand.artist} <span>·</span> {formatDuration(cand.durationSec)}
                          {cand.similarity !== null && (
                            <>
                              {" "}
                              <span>·</span> {Math.round(cand.similarity * 100)}%
                            </>
                          )}
                        </p>
                      </div>
                      <div className="result-actions flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          className="secondary-button min-h-[44px] px-3 text-[12px]"
                          disabled={busy}
                          aria-expanded={isPreviewOpen}
                          onClick={() => togglePreview(previewKey)}
                        >
                          {isPreviewOpen ? "Ocultar prévia" : "Prévia"}
                        </button>
                        <button
                          type="button"
                          className="download-button min-h-[44px]"
                          disabled={busy}
                          aria-label={`Escolher ${cand.title}`}
                          onClick={() => onResolveReview(job.job_id, { type: "pick", candidateId: cand.id })}
                        >
                          <Download size={16} aria-hidden="true" />
                          <span>Escolher</span>
                        </button>
                      </div>
                    </article>
                    {isPreviewOpen && (
                      <YouTubeEmbedPreview
                        candidateId={cand.id}
                        getCandidateAudioPreview={getCandidateAudioPreview}
                        getCandidateEmbed={getCandidateEmbed}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="secondary-button min-h-[44px] px-3.5 text-[12px]"
              disabled={busy}
              onClick={() => onResolveReview(job.job_id, { type: "none_of_these" })}
            >
              Nenhum destes
            </button>
            <button
              type="button"
              className="secondary-button min-h-[44px] inline-flex items-center gap-1.5 px-3.5 text-[12px]"
              disabled={busy}
              aria-expanded={refineOpen}
              onClick={() => setRefineOpen((open) => !open)}
            >
              <Search size={14} aria-hidden="true" />
              <span>Buscar com outro termo</span>
            </button>
            <button
              type="button"
              className="secondary-button min-h-[44px] px-3.5 text-[12px]"
              disabled={busy}
              onClick={() => onResolveReview(job.job_id, { type: "skip" })}
            >
              Ignorar
            </button>
          </div>

          {refineOpen && (
            <form className="flex flex-wrap items-center gap-2" onSubmit={submitRefine}>
              <input
                type="text"
                aria-label="Termo de busca refinado"
                value={refineQuery}
                onChange={(e) => setRefineQuery(e.target.value)}
                className="flex-1 min-w-[200px] min-h-[44px] px-3 rounded-[10px] bg-surface border border-border-strong text-text text-[13px]"
              />
              <button type="submit" className="primary-button min-h-[44px] px-4 text-[12px]" disabled={busy || !refineQuery.trim()}>
                Buscar
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
