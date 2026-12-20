import { getMissingTagFields as getContractMissingTagFields, type Track } from "@udeck/contracts";
import { resolveSafeCoverUrl } from "./media";

export type LibraryViewMode = "list" | "albums" | "artists" | "grid";

export const LIBRARY_VIEW_STORAGE_KEY = "udeck.desktop.libraryView.v1";

export function loadPersistedLibraryView(): LibraryViewMode {
  try {
    const raw = window.localStorage.getItem(LIBRARY_VIEW_STORAGE_KEY);
    if (raw === "list" || raw === "albums" || raw === "artists" || raw === "grid") {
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

const VIDEO_AFFIX_RE =
  /\s*(?:\((?:official\s+(?:audio|music\s+video|video|lyric\s+video|visualizer)|audio|video|lyric\s+video|lyrics|visualizer|hd|hq)\)|\[(?:official\s+(?:audio|music\s+video|video|lyric\s+video|visualizer)|audio|video|lyric\s+video|lyrics|visualizer|hd|hq)\])\s*/gi;

export function normalizeTitleForCompare(raw: string): string {
  return stripTopicSuffix(raw)
    .replace(VIDEO_AFFIX_RE, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function isAlbumSameAsTrackTitle(track: Pick<Track, "title" | "album">): boolean {
  const cleanAlbum = stripTopicSuffix((track.album || "").trim());
  if (!cleanAlbum) return false;
  const normAlbum = normalizeTitleForCompare(cleanAlbum);
  const normTitle = normalizeTitleForCompare(track.title || "");
  return Boolean(normAlbum && normTitle && normAlbum === normTitle);
}

export interface InvalidAlbumEntry {
  track: Track;
  reason: "album_equals_title" | "single_track_album";
}

export function findInvalidAlbumTracks(tracks: Track[]): InvalidAlbumEntry[] {
  const albumCounts = new Map<string, number>();
  for (const track of tracks) {
    const cleanAlbum = stripTopicSuffix((track.album || "").trim());
    if (!cleanAlbum) continue;
    if (isAlbumSameAsTrackTitle(track)) continue;
    const key = cleanAlbum.toLowerCase();
    albumCounts.set(key, (albumCounts.get(key) ?? 0) + 1);
  }

  const invalid: InvalidAlbumEntry[] = [];
  for (const track of tracks) {
    const cleanAlbum = stripTopicSuffix((track.album || "").trim());
    if (!cleanAlbum) continue;
    if (isAlbumSameAsTrackTitle(track)) {
      invalid.push({ track, reason: "album_equals_title" });
    } else if ((albumCounts.get(cleanAlbum.toLowerCase()) ?? 0) === 1) {
      invalid.push({ track, reason: "single_track_album" });
    }
  }
  return invalid;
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
      equalsArtistWithoutAlbumSignals ||
      isAlbumSameAsTrackTitle(track);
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

  for (const [key, groupTracks] of Array.from(groups.entries())) {
    if (groupTracks.length <= 1) {
      noAlbumTracks.push(...groupTracks);
      groups.delete(key);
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

export interface ArtistGroup {
  key: string;
  name: string;
  isUnknown: boolean;
  albumCount: number;
  coverRef: string | null;
  totalDurationSec: number;
  tracks: Track[];
  playableTrackIds: string[];
}

export function groupTracksByArtist(tracks: Track[]): ArtistGroup[] {
  const groups = new Map<string, Track[]>();
  const unknownTracks: Track[] = [];

  for (const track of tracks) {
    const cleanArtist = stripTopicSuffix(
      (track.artist || track.albumArtist || track.album_artist || "").trim(),
    );
    if (!cleanArtist) {
      unknownTracks.push(track);
      continue;
    }
    const key = cleanArtist.toLowerCase();
    const existing = groups.get(key);
    if (existing) {
      existing.push(track);
    } else {
      groups.set(key, [track]);
    }
  }

  const buildArtistGroup = (key: string, rawTracks: Track[], isUnknown: boolean): ArtistGroup => {
    const sortedTracks = [...rawTracks].sort((a, b) => {
      const aAlbum = stripTopicSuffix((a.album || "").trim());
      const bAlbum = stripTopicSuffix((b.album || "").trim());
      const albumCmp = aAlbum.localeCompare(bAlbum, "pt-BR", { sensitivity: "base" });
      if (albumCmp !== 0) return albumCmp;
      return compareAlbumTracks(a, b);
    });

    const albums = new Set<string>();
    let coverRef: string | null = null;
    let totalDurationSec = 0;
    const playableTrackIds: string[] = [];

    for (const t of sortedTracks) {
      const cleanAlbum = stripTopicSuffix((t.album || "").trim());
      if (cleanAlbum) albums.add(cleanAlbum.toLowerCase());
      if (coverRef === null) coverRef = resolveSafeCoverUrl(t.coverRef);
      totalDurationSec += Math.max(0, Number(t.duration_sec) || 0);
      if (t.status !== "missing") playableTrackIds.push(t.id);
    }

    const displayName = isUnknown
      ? "Artista desconhecido"
      : stripTopicSuffix(
          (
            sortedTracks[0].artist ||
            sortedTracks[0].albumArtist ||
            sortedTracks[0].album_artist ||
            ""
          ).trim(),
        );

    return {
      key,
      name: displayName,
      isUnknown,
      albumCount: albums.size,
      coverRef,
      totalDurationSec: Math.round(totalDurationSec),
      tracks: sortedTracks,
      playableTrackIds,
    };
  };

  const result: ArtistGroup[] = Array.from(groups.entries())
    .map(([key, groupTracks]) => buildArtistGroup(key, groupTracks, false))
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR", { sensitivity: "base" }));

  if (unknownTracks.length > 0) {
    result.push(buildArtistGroup("__unknown_artist__", unknownTracks, true));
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
