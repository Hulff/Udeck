import { useEffect, useState } from "react";
import { isTauriRuntime, tauriInvoke } from "../lib/tauriBridge";

export interface RawTrackSpectrum {
  trackId: string;
  fps: number;
  bands: number;
  frames: number[][];
  waveformPeaks?: number[];
}

export interface TrackAudioProfile {
  trackId: string;
  fps: number;
  frames: number[][] | null;
  waveformPeaks: number[] | null;
}

const EMPTY_PROFILE: TrackAudioProfile = {
  trackId: "",
  fps: 30,
  frames: null,
  waveformPeaks: null,
};

const profileCache = new Map<string, TrackAudioProfile>();
const inflightRequests = new Map<string, Promise<TrackAudioProfile | null>>();

function toAudioProfile(data: RawTrackSpectrum): TrackAudioProfile {
  const waveformPeaks =
    Array.isArray(data.waveformPeaks) && data.waveformPeaks.length > 0
      ? data.waveformPeaks.map((v) => Math.max(0, Math.min(1, Number(v) / 255)))
      : null;
  const frames =
    Array.isArray(data.frames) && data.frames.length > 0 ? data.frames : null;
  return {
    trackId: data.trackId,
    fps: data.fps > 0 ? data.fps : 30,
    frames,
    waveformPeaks,
  };
}

export function setTrackAudioProfileCacheForTests(
  trackId: string,
  profile: TrackAudioProfile | null,
): void {
  if (profile === null) {
    profileCache.delete(trackId);
  } else {
    profileCache.set(trackId, profile);
  }
}

export function clearTrackAudioProfileCache(): void {
  profileCache.clear();
  inflightRequests.clear();
}

export function useTrackAudioProfile(trackId: string | null | undefined): TrackAudioProfile {
  const [profile, setProfile] = useState<TrackAudioProfile>(() => {
    if (!trackId) return EMPTY_PROFILE;
    return profileCache.get(trackId) ?? EMPTY_PROFILE;
  });

  useEffect(() => {
    if (!trackId) {
      setProfile(EMPTY_PROFILE);
      return;
    }

    const cached = profileCache.get(trackId);
    if (cached) {
      setProfile(cached);
      return;
    }

    if (!isTauriRuntime()) {
      setProfile(EMPTY_PROFILE);
      return;
    }

    let cancelled = false;
    let promise = inflightRequests.get(trackId);
    if (!promise) {
      promise = tauriInvoke<RawTrackSpectrum>("get_track_spectrum", { trackId })
        .then((raw) => {
          if (!raw) return null;
          const parsed = toAudioProfile(raw);
          if (parsed.frames || parsed.waveformPeaks) {
            profileCache.set(trackId, parsed);
          }
          return parsed;
        })
        .catch((err) => {
          console.warn("[useTrackAudioProfile] get_track_spectrum failed:", err);
          return null;
        })
        .finally(() => {
          inflightRequests.delete(trackId);
        });
      inflightRequests.set(trackId, promise);
    }

    void promise.then((resolved) => {
      if (cancelled) return;
      setProfile(resolved ?? EMPTY_PROFILE);
    });

    return () => {
      cancelled = true;
    };
  }, [trackId]);

  return profile;
}
