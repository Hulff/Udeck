import { getMissingTagFields as getContractMissingTagFields, type Track } from "@udeck/contracts";
import { resolveSafeCoverUrl } from "./media";

export type LibraryViewMode = "list" | "albums" | "grid";

export const LIBRARY_VIEW_STORAGE_KEY = "udeck.desktop.libraryView.v1";

export function loadPersistedLibraryView(): LibraryViewMode {
  try {
    const raw = window.localStorage.getItem(LIBRARY_VIEW_STORAGE_KEY);
    if (raw === "list" || raw === "albums" || raw === "grid") {
      return raw;
    }
    return "list";
  } catch {
    return "list";
  }
}

export function savePersistedLibraryView(mode: LibraryViewMode): void {
  try {
    window.localStorage.setItem(LIBRARY_VIEW_STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function getMissingTagFields(
  track: Pick<Track, "title" | "artist" | "album" | "year" | "has_cover" | "coverRef">
): string[] {
  return getContractMissingTagFields(track).map((field) => field.toLowerCase());
}

export function formatMissingTagsTooltip(fields: string[]): string {
  if (fields.length === 0) return "";
  return `Faltam: ${fields.join(", ")}`;
}

export interface AlbumGroup {
  key: string;
  title: string;
  isNoAlbum: boolean;
  artist: string;
  year: number | null;
  missingYear: boolean;
  coverRef: string | null;
  hasCover: boolean;
  totalDurationSec: number;
  tracks: Track[];
  playableTrackIds: string[];
}

function getTrackNumber(track: Track): number | null {
  const num = track.trackNumber !== undefined ? track.trackNumber : (track.track_number ?? null);
  if (typeof num === "number" && Number.isFinite(num) && num >= 0) {
    return num;
  }
  return null;
}

function compareAlbumTracks(a: Track, b: Track): number {
  const aNum = getTrackNumber(a);
  const bNum = getTrackNumber(b);
  if (aNum !== null && bNum !== null && aNum !== bNum) {
    return aNum - bNum;
  }
  if (aNum !== null && bNum === null) return -1;
  if (aNum === null && bNum !== null) return 1;
  return a.title.localeCompare(b.title, "pt-BR", { sensitivity: "base" });
}

export function stripTopicSuffix(raw: string): string {
  return raw.replace(/\s+-\s+topic$/i, "").trim();
}

export function groupTracksByAlbum(tracks: Track[]): AlbumGroup[] {
  const groups = new Map<string, Track[]>();
  const noAlbumTracks: Track[] = [];

  for (const track of tracks) {
    const rawArtist = stripTopicSuffix((track.artist || "").trim());
    const rawAlbumArtist = stripTopicSuffix(
      (track.albumArtist || track.album_artist || "").trim(),
    );
    const rawAlbum = (track.album || "").trim();
    const cleanAlbum = stripTopicSuffix(rawAlbum);
    const hasLegitAlbumSignals =
      (typeof track.year === "number" && track.year >= 1920) ||
      (typeof track.track_number === "number" && track.track_number > 0) ||
      (typeof track.trackNumber === "number" && track.trackNumber > 0);
    const equalsArtistWithoutAlbumSignals =
      !hasLegitAlbumSignals &&
      ((rawArtist !== "" && cleanAlbum.toLowerCase() === rawArtist.toLowerCase()) ||
        (rawAlbumArtist !== "" && cleanAlbum.toLowerCase() === rawAlbumArtist.toLowerCase()));
    const isFakeArtistAlbum =
      !cleanAlbum ||
      /\s+-\s+topic$/i.test(rawAlbum) ||
      equalsArtistWithoutAlbumSignals;
    if (isFakeArtistAlbum) {
      noAlbumTracks.push(track);
      continue;
    }
    const key = cleanAlbum.toLowerCase();
    const existing = groups.get(key);
    if (existing) {
      existing.push(track);
    } else {
      groups.set(key, [track]);
    }
  }

  const buildGroup = (key: string, rawTracks: Track[], isNoAlbum: boolean): AlbumGroup => {
    const sortedTracks = [...rawTracks].sort(compareAlbumTracks);
    const first = sortedTracks[0];
    const title = isNoAlbum ? "Sem álbum" : stripTopicSuffix((first.album || "").trim());
    let artist = "";
    if (!isNoAlbum) {
      const albumArtists = new Set<string>();
      const trackArtists = new Set<string>();
      for (const t of sortedTracks) {
        const aa = stripTopicSuffix((t.albumArtist || t.album_artist || "").trim());
        const ta = stripTopicSuffix((t.artist || "").trim());
        if (aa) albumArtists.add(aa);
        if (ta) trackArtists.add(ta);
      }
      if (albumArtists.size === 1) {
        artist = Array.from(albumArtists)[0];
      } else if (trackArtists.size === 1) {
        artist = Array.from(trackArtists)[0];
      } else if (trackArtists.size > 1 || albumArtists.size > 1) {
        artist = "Vários artistas";
      } else {
        artist = "Artista desconhecido";
      }
    }

    let year: number | null = null;
    let coverRef: string | null = null;
    let hasCover = false;
    let totalDurationSec = 0;
    const playableTrackIds: string[] = [];

    for (const t of sortedTracks) {
      if (!isNoAlbum && year === null && typeof t.year === "number" && t.year >= 1920) {
        year = t.year;
      }
      if (coverRef === null) {
        coverRef = resolveSafeCoverUrl(t.coverRef);
      }
      if (t.has_cover || coverRef !== null) {
        hasCover = true;
      }
      totalDurationSec += Math.max(0, Number(t.duration_sec) || 0);
      if (t.status !== "missing") {
        playableTrackIds.push(t.id);
      }
    }

    return {
      key,
      title,
      isNoAlbum,
      artist,
      year,
      missingYear: !isNoAlbum && year === null,
      coverRef,
      hasCover,
      totalDurationSec: Math.round(totalDurationSec),
      tracks: sortedTracks,
      playableTrackIds,
    };
  };

  const result: AlbumGroup[] = [];
  for (const [key, groupTracks] of groups.entries()) {
    result.push(buildGroup(key, groupTracks, false));
  }
  if (noAlbumTracks.length > 0) {
    result.push(buildGroup("__no_album__", noAlbumTracks, true));
  }
  return result;
}

export function getGridColumnCount(width: number): 5 | 4 | 3 | 2 {
  if (width >= 1280) return 5;
  if (width >= 900) return 4;
  if (width >= 600) return 3;
  return 2;
}

export function getGridFillerSpan(count: number, columns: number): number {
  if (count <= 0 || columns <= 0) return 0;
  const remainder = count % columns;
  return remainder === 0 ? 0 : columns - remainder;
}

export const GRID_BATCH_THRESHOLD = 200;

export function getInitialGridRows(columns: number): number {
  const safeCols = Math.max(1, columns);
  return Math.max(1, Math.floor(GRID_BATCH_THRESHOLD / safeCols));
}

export function computeVisibleGridCount(total: number, columns: number, loadedRows: number): number {
  if (total <= 0) return 0;
  if (total <= GRID_BATCH_THRESHOLD) return total;
  const safeCols = Math.max(1, columns);
  const safeRows = Math.max(1, loadedRows);
  return Math.min(total, safeCols * safeRows);
}
