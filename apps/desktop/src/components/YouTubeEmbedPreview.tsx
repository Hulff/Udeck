import { useEffect, useState } from "react";

export const YOUTUBE_EMBED_URL_RE =
  /^https:\/\/www\.youtube-nocookie\.com\/embed\/[A-Za-z0-9_-]{11}(\?.*)?$/;
const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export interface YouTubeEmbedPreviewProps {
  candidateId?: string | null;
  /** Fallback 11-char YouTube ID only for active in-memory search results without candidateId. */
  videoId?: string | null;
  getCandidateEmbed?: (
    candidateId: string,
    signal?: AbortSignal,
  ) => Promise<{ embed_url: string }>;
  className?: string;
}

type PreviewState =
  | { status: "loading"; embedUrl: null; errorMessage: null }
  | { status: "ready"; embedUrl: string; errorMessage: null }
  | { status: "error"; embedUrl: null; errorMessage: string };

/** Optional privacy-enhanced YouTube nocookie embed preview for candidate validation. */
export function YouTubeEmbedPreview({
  candidateId,
  videoId,
  getCandidateEmbed,
  className = "",
}: YouTubeEmbedPreviewProps) {
  const [state, setState] = useState<PreviewState>({
    status: "loading",
    embedUrl: null,
    errorMessage: null,
  });

  useEffect(() => {
    const trimmedCandId = candidateId?.trim() ?? "";
    const trimmedVideoId = videoId?.trim() ?? "";

    if (trimmedCandId && getCandidateEmbed) {
      const controller = new AbortController();
      setState({ status: "loading", embedUrl: null, errorMessage: null });
      void getCandidateEmbed(trimmedCandId, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          if (typeof res?.embed_url === "string" && YOUTUBE_EMBED_URL_RE.test(res.embed_url)) {
            setState({ status: "ready", embedUrl: res.embed_url, errorMessage: null });
          } else {
            setState({
              status: "error",
              embedUrl: null,
              errorMessage: "Prévia indisponível.",
            });
          }
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setState({
            status: "error",
            embedUrl: null,
            errorMessage: "Prévia expirada ou indisponível.",
          });
        });
      return () => controller.abort();
    }

    if (!trimmedCandId && YOUTUBE_VIDEO_ID_RE.test(trimmedVideoId)) {
      const fallbackUrl = `https://www.youtube-nocookie.com/embed/${trimmedVideoId}?rel=0`;
      if (YOUTUBE_EMBED_URL_RE.test(fallbackUrl)) {
        setState({ status: "ready", embedUrl: fallbackUrl, errorMessage: null });
        return;
      }
    }

    if (trimmedCandId && !getCandidateEmbed && YOUTUBE_VIDEO_ID_RE.test(trimmedVideoId)) {
      const fallbackUrl = `https://www.youtube-nocookie.com/embed/${trimmedVideoId}?rel=0`;
      if (YOUTUBE_EMBED_URL_RE.test(fallbackUrl)) {
        setState({ status: "ready", embedUrl: fallbackUrl, errorMessage: null });
        return;
      }
    }

    setState({
      status: "error",
      embedUrl: null,
      errorMessage: "Prévia expirada ou indisponível.",
    });
  }, [candidateId, videoId, getCandidateEmbed]);

  return (
    <div
      data-testid="youtube-embed-preview"
      className={`aspect-video w-full overflow-hidden rounded-[10px] border border-border bg-bg ${className}`.trim()}
    >
      {state.status === "ready" ? (
        <iframe
          className="h-full w-full border-0"
          src={state.embedUrl}
          title="Prévia no YouTube"
          referrerPolicy="strict-origin-when-cross-origin"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
        />
      ) : (
        <div
          data-testid={state.status === "loading" ? "youtube-embed-loading" : "youtube-embed-error"}
          className="flex h-full w-full items-center justify-center px-4 text-center text-[12px] text-text-muted"
        >
          {state.status === "loading" ? "Carregando prévia…" : state.errorMessage}
        </div>
      )}
    </div>
  );
}
