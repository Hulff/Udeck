import { useEffect, useRef } from "react";
import type { PlayerState } from "@udeck/contracts";
import { resolveSafeCoverUrl } from "../lib/media";

export interface MediaSessionTrackInfo {
  title: string;
  artist: string;
  album?: string | null;
  coverRef?: string | null;
}

export interface UseMediaSessionOptions {
  enabled: boolean;
  status: PlayerState["status"];
  track: MediaSessionTrackInfo | null;
  onPlay: () => void;
  onPause: () => void;
  onNext: () => void;
  onPrev: () => void;
  onSeek: (elapsedSec: number) => void;
}

function getMediaSession(): MediaSession | null {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator) || !navigator.mediaSession) {
    return null;
  }
  return navigator.mediaSession;
}

export function useMediaSession({
  enabled,
  status,
  track,
  onPlay,
  onPause,
  onNext,
  onPrev,
  onSeek,
}: UseMediaSessionOptions): void {
  const callbacksRef = useRef({ onPlay, onPause, onNext, onPrev, onSeek });
  callbacksRef.current = { onPlay, onPause, onNext, onPrev, onSeek };

  const title = track?.title ?? null;
  const artist = track?.artist ?? null;
  const album = track?.album ?? null;
  const coverRef = track?.coverRef ?? null;

  useEffect(() => {
    const mediaSession = getMediaSession();
    if (!mediaSession || !enabled) return;

    mediaSession.playbackState =
      status === "play" ? "playing" : status === "pause" ? "paused" : "none";

    if (typeof MediaMetadata !== "undefined") {
      if (title) {
        const safeArtworkUrl = resolveSafeCoverUrl(coverRef);
        const init: MediaMetadataInit = {
          title,
          artist: artist || "",
          album: album || "",
          ...(safeArtworkUrl ? { artwork: [{ src: safeArtworkUrl }] } : {}),
        };
        mediaSession.metadata = new MediaMetadata(init);
      } else {
        mediaSession.metadata = null;
      }
    }
  }, [enabled, status, title, artist, album, coverRef]);

  useEffect(() => {
    const mediaSession = getMediaSession();
    if (!mediaSession || !enabled) return;

    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
      ["play", () => callbacksRef.current.onPlay()],
      ["pause", () => callbacksRef.current.onPause()],
      ["nexttrack", () => callbacksRef.current.onNext()],
      ["previoustrack", () => callbacksRef.current.onPrev()],
      [
        "seekto",
        (details) => {
          if (typeof details.seekTime === "number" && Number.isFinite(details.seekTime)) {
            callbacksRef.current.onSeek(details.seekTime);
          }
        },
      ],
    ];

    for (const [action, handler] of handlers) {
      try {
        mediaSession.setActionHandler(action, handler);
      } catch {
        /* ignore unsupported action */
      }
    }

    return () => {
      for (const [action] of handlers) {
        try {
          mediaSession.setActionHandler(action, null);
        } catch {
          /* ignore unsupported action */
        }
      }
    };
  }, [enabled]);
}
