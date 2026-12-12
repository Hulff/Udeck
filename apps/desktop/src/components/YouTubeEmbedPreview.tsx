import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { formatClock } from "../lib/media";
import { WakeVolumeSlider } from "./WakeVolumeSlider";

export const YOUTUBE_EMBED_URL_RE =
  /^https:\/\/www\.(youtube-nocookie|youtube)\.com\/embed\/[A-Za-z0-9_-]{11}(\?.*)?$/;
const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_AGE_RESTRICTION_MESSAGE =
  "O YouTube exige confirmação de idade para esta faixa. Verifique no YouTube se a conta configurada no Udeck consegue reproduzi-la. As configurações de cookies são carregadas quando o Udeck inicia; reinicie o app após atualizá-las.";

function audioPreviewErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message === YOUTUBE_AGE_RESTRICTION_MESSAGE) {
    return error.message;
  }
  return "Não foi possível carregar a prévia de áudio.";
}

export interface YouTubeEmbedPreviewProps {
  candidateId?: string | null;
  /** Fallback 11-char YouTube ID only for active in-memory search results without candidateId. */
  videoId?: string | null;
  getCandidateAudioPreview?: (
    candidateId: string,
    signal?: AbortSignal,
  ) => Promise<Blob>;
  getCandidateEmbed?: (
    candidateId: string,
    signal?: AbortSignal,
  ) => Promise<{ embed_url: string }>;
  className?: string;
}

type AudioPreviewState =
  | { status: "loading"; blobUrl: null; errorMessage: null }
  | { status: "ready"; blobUrl: string; errorMessage: null }
  | { status: "error"; blobUrl: null; errorMessage: string };

type VideoPreviewState =
  | { status: "loading"; embedUrl: null; errorMessage: null }
  | { status: "ready"; embedUrl: string; errorMessage: null }
  | { status: "error"; embedUrl: null; errorMessage: string };

/** Hybrid audio-first preview with optional YouTube embed fallback for candidate validation. */
export function YouTubeEmbedPreview({
  candidateId,
  videoId,
  getCandidateAudioPreview,
  getCandidateEmbed,
  className = "",
}: YouTubeEmbedPreviewProps) {
  const trimmedCandId = candidateId?.trim() ?? "";
  const trimmedVideoId = videoId?.trim() ?? "";
  const hasAudioSupport = Boolean(trimmedCandId && getCandidateAudioPreview);
  const hasVideoSupport = Boolean(
    (trimmedCandId && getCandidateEmbed) || YOUTUBE_VIDEO_ID_RE.test(trimmedVideoId),
  );

  const [mode, setMode] = useState<"audio" | "video">(hasAudioSupport ? "audio" : "video");
  const [audioState, setAudioState] = useState<AudioPreviewState>({
    status: "loading",
    blobUrl: null,
    errorMessage: null,
  });
  const [videoState, setVideoState] = useState<VideoPreviewState>({
    status: "loading",
    embedUrl: null,
    errorMessage: null,
  });
  const audioElementRef = useRef<HTMLAudioElement>(null);
  const [audioProgress, setAudioProgress] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [audioIsPlaying, setAudioIsPlaying] = useState(false);

  const getCandidateAudioPreviewRef = useRef(getCandidateAudioPreview);
  getCandidateAudioPreviewRef.current = getCandidateAudioPreview;
  const getCandidateEmbedRef = useRef(getCandidateEmbed);
  getCandidateEmbedRef.current = getCandidateEmbed;

  useEffect(() => {
    setMode(hasAudioSupport ? "audio" : "video");
  }, [trimmedCandId, trimmedVideoId, hasAudioSupport]);

  useEffect(() => {
    const fetchAudio = getCandidateAudioPreviewRef.current;
    if (mode !== "audio" || !trimmedCandId || !fetchAudio) {
      return;
    }

    const controller = new AbortController();
    let disposed = false;
    let objectUrl: string | null = null;

    setAudioState({ status: "loading", blobUrl: null, errorMessage: null });

    void fetchAudio(trimmedCandId, controller.signal)
      .then((blob) => {
        if (disposed || controller.signal.aborted) return;
        if (typeof URL.createObjectURL !== "function") {
          setAudioState({
            status: "error",
            blobUrl: null,
            errorMessage: "Prévia de áudio indisponível neste ambiente.",
          });
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setAudioState({ status: "ready", blobUrl: objectUrl, errorMessage: null });
      })
      .catch((error: unknown) => {
        if (disposed || controller.signal.aborted) return;
        setAudioState({
          status: "error",
          blobUrl: null,
          errorMessage: audioPreviewErrorMessage(error),
        });
      });

    return () => {
      disposed = true;
      controller.abort();
      if (objectUrl && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [mode, trimmedCandId, hasAudioSupport]);

  useEffect(() => {
    if (mode !== "video") {
      return;
    }

    const fetchEmbed = getCandidateEmbedRef.current;
    if (trimmedCandId && fetchEmbed) {
      const controller = new AbortController();
      setVideoState({ status: "loading", embedUrl: null, errorMessage: null });
      void fetchEmbed(trimmedCandId, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          if (typeof res?.embed_url === "string" && YOUTUBE_EMBED_URL_RE.test(res.embed_url)) {
            setVideoState({ status: "ready", embedUrl: res.embed_url, errorMessage: null });
          } else {
            setVideoState({
              status: "error",
              embedUrl: null,
              errorMessage: "Prévia indisponível.",
            });
          }
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setVideoState({
            status: "error",
            embedUrl: null,
            errorMessage: "Prévia expirada ou indisponível.",
          });
        });
      return () => controller.abort();
    }

    if (YOUTUBE_VIDEO_ID_RE.test(trimmedVideoId)) {
      const fallbackUrl = `https://www.youtube-nocookie.com/embed/${trimmedVideoId}?rel=0`;
      if (YOUTUBE_EMBED_URL_RE.test(fallbackUrl)) {
        setVideoState({ status: "ready", embedUrl: fallbackUrl, errorMessage: null });
        return;
      }
    }

    setVideoState({
      status: "error",
      embedUrl: null,
      errorMessage: "Prévia expirada ou indisponível.",
    });
  }, [mode, trimmedCandId, trimmedVideoId, hasVideoSupport]);

  return (
    <div
      data-testid="youtube-embed-preview"
      className={`youtube-embed-preview grid gap-2 w-full ${className}`.trim()}
    >
      {mode === "audio" ? (
        <div className="youtube-audio-preview-panel rounded-[10px] border border-border bg-bg p-2 grid gap-2">
          {audioState.status === "loading" && (
            <div
              data-testid="candidate-audio-loading"
              className="text-[12px] text-text-muted"
            >
              Carregando prévia de áudio…
            </div>
          )}
          {audioState.status === "ready" && (
            <div className="grid min-w-0 gap-1.5">
              <audio
                ref={audioElementRef}
                data-testid="candidate-audio-preview"
                preload="metadata"
                src={audioState.blobUrl}
                className="sr-only"
                onLoadedMetadata={(event) => setAudioDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
                onDurationChange={(event) => setAudioDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
                onTimeUpdate={(event) => setAudioProgress(event.currentTarget.currentTime)}
                onPlay={() => setAudioIsPlaying(true)}
                onPause={() => setAudioIsPlaying(false)}
                onEnded={() => setAudioIsPlaying(false)}
                onError={() =>
                  setAudioState({
                    status: "error",
                    blobUrl: null,
                    errorMessage: "Não foi possível carregar a prévia de áudio.",
                  })
                }
              />
              <div className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  aria-label={audioIsPlaying ? "Pausar prévia" : "Tocar prévia"}
                  disabled={audioDuration <= 0}
                  className="inline-grid min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-[10px] border border-border bg-surface text-text hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-45"
                  onClick={() => {
                    const audio = audioElementRef.current;
                    if (!audio) return;
                    if (audio.paused) void audio.play().catch(() => setAudioIsPlaying(false));
                    else audio.pause();
                  }}
                >
                  {audioIsPlaying ? <Pause size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
                </button>
                <span data-testid="candidate-audio-time" className="w-[74px] shrink-0 text-[11px] tabular-nums text-text-muted">
                  {formatClock(audioProgress)} / {formatClock(audioDuration)}
                </span>
                <WakeVolumeSlider
                  value={audioProgress}
                  min={0}
                  max={audioDuration}
                  step={0.1}
                  kind="seek"
                  density="wide"
                  ariaLabel="Progresso da prévia de áudio"
                  disabled={audioDuration <= 0}
                  onChange={(value) => {
                    if (audioElementRef.current) {
                      audioElementRef.current.currentTime = value;
                      setAudioProgress(value);
                    }
                  }}
                  className="flex-1 min-w-0"
                />
              </div>
            </div>
          )}
          {audioState.status === "error" && (
            <div
              data-testid="candidate-audio-error"
              className="text-[12px] text-text-muted"
            >
              {audioState.errorMessage}
            </div>
          )}
          {hasVideoSupport && (
            <button
              type="button"
              className="secondary-button min-h-[44px] justify-self-start px-3 text-[12px]"
              onClick={() => setMode("video")}
            >
              Ver vídeo no YouTube
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="aspect-video w-full overflow-hidden rounded-[10px] border border-border bg-bg">
            {videoState.status === "ready" ? (
              <iframe
                className="h-full w-full border-0"
                src={videoState.embedUrl}
                title="Prévia no YouTube"
                referrerPolicy="strict-origin-when-cross-origin"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
            ) : (
              <div
                data-testid={videoState.status === "loading" ? "youtube-embed-loading" : "youtube-embed-error"}
                className="flex h-full w-full items-center justify-center px-4 text-center text-[12px] text-text-muted"
              >
                {videoState.status === "loading" ? "Carregando prévia…" : videoState.errorMessage}
              </div>
            )}
          </div>
          {hasAudioSupport && (
            <button
              type="button"
              className="secondary-button min-h-[44px] justify-self-start px-3 text-[12px]"
              onClick={() => setMode("audio")}
            >
              Voltar para áudio
            </button>
          )}
        </>
      )}
    </div>
  );
}
