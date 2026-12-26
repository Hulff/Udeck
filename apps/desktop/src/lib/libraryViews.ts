import { getMissingTagFields as getContractMissingTagFields, normalizeLibraryText, type Track } from "@udeck/contracts";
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

export function stripArtistChannelSuffix(raw: string): string {
  let out = raw.replace(/\s+-\s+topic$/i, "").trim();
  const vevoMatch = out.match(/^(.*?)(?:[\s._-]+)?vevo$/i);
  if (vevoMatch && vevoMatch[1].trim().length > 0) {
    out = vevoMatch[1].trim();
  }
  return out;
}

export function stripTopicSuffix(raw: string): string {
  return stripArtistChannelSuffix(raw);
}

function hasDiacritics(name: string): boolean {
  return name !== name.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

export function normalizeArtistKey(raw: string): string {
  return stripArtistChannelSuffix(raw)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase();
}

function isMixedCaseName(name: string): boolean {
  const letters = name.replace(/[^\p{L}]/gu, "");
  if (letters.length < 2) return false;
  return (
    letters !== letters.toLocaleLowerCase() &&
    letters !== letters.toLocaleUpperCase()
  );
}

export function pickCanonicalArtistName(variants: Iterable<string>): string {
  const counts = new Map<string, number>();
  for (const raw of variants) {
    const cleaned = stripArtistChannelSuffix(raw).replace(/\s+/g, " ").trim();
    if (!cleaned) continue;
    counts.set(cleaned, (counts.get(cleaned) ?? 0) + 1);
  }
  let best = "";
  let bestCount = -1;
  for (const [name, count] of counts.entries()) {
    if (count > bestCount) {
      best = name;
      bestCount = count;
      continue;
    }
    if (count === bestCount) {
      const nameAccented = hasDiacritics(name);
      const bestAccented = hasDiacritics(best);
      if (nameAccented && !bestAccented) {
        best = name;
        continue;
      }
      if (nameAccented !== bestAccented) {
        continue;
      }
      const nameMixed = isMixedCaseName(name);
      const bestMixed = isMixedCaseName(best);
      if (nameMixed && !bestMixed) {
        best = name;
      } else if (nameMixed === bestMixed && name.localeCompare(best, "pt-BR") < 0) {
        best = name;
      }
    }
  }
  return best;
}

export interface InvalidAlbumEntry {
  track: Track;
}

export function findInvalidAlbumTracks(tracks: Track[]): InvalidAlbumEntry[] {
  const albumCounts = new Map<string, number>();
  for (const track of tracks) {
    const cleanAlbum = stripTopicSuffix((track.album || "").trim());
    if (!cleanAlbum) continue;
    const key = `${normalizeArtistKey(track.albumArtist || track.album_artist || track.artist || "")}\u0000${cleanAlbum.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase()}`;
    albumCounts.set(key, (albumCounts.get(key) ?? 0) + 1);
  }

  const invalid: InvalidAlbumEntry[] = [];
  for (const track of tracks) {
    const cleanAlbum = stripTopicSuffix((track.album || "").trim());
    if (!cleanAlbum) continue;
    const key = `${normalizeArtistKey(track.albumArtist || track.album_artist || track.artist || "")}\u0000${cleanAlbum.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase()}`;
    if ((albumCounts.get(key) ?? 0) === 1) {
      invalid.push({ track });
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
      equalsArtistWithoutAlbumSignals;
    if (isFakeArtistAlbum) {
      noAlbumTracks.push(track);
      continue;
    }
    const key = `${normalizeArtistKey(rawAlbumArtist || rawArtist)}\u0000${cleanAlbum.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase()}`;
    const existing = groups.get(key);
    if (existing) {
      existing.push(track);
    } else {
      groups.set(key, [track]);
    }
  }

  for (const [key, groupTracks] of Array.from(groups.entries())) {
    if (groupTracks.length === 1) {
      const only = groupTracks[0];
      const cleanAlbum = stripTopicSuffix((only.album || "").trim()).toLowerCase();
      const rawArtist = stripTopicSuffix((only.artist || "").trim()).toLowerCase();
      const rawAlbumArtist = stripTopicSuffix(
        (only.albumArtist || only.album_artist || "").trim(),
      ).toLowerCase();
      const isDistinctAlbum =
        cleanAlbum !== "" &&
        cleanAlbum !== rawArtist &&
        cleanAlbum !== rawAlbumArtist;
      if (!isDistinctAlbum) {
        noAlbumTracks.push(only);
        groups.delete(key);
      }
    }
  }

  const buildGroup = (key: string, rawTracks: Track[], isNoAlbum: boolean): AlbumGroup => {
    const sortedTracks = [...rawTracks].sort(compareAlbumTracks);
    const first = sortedTracks[0];
    const title = isNoAlbum ? "Sem álbum" : stripTopicSuffix((first.album || "").trim());
    let artist = "";
    if (!isNoAlbum) {
      const albumArtistVariants: string[] = [];
      const albumArtistKeys = new Set<string>();
      const trackArtistVariants: string[] = [];
      const trackArtistKeys = new Set<string>();
      for (const t of sortedTracks) {
        const aa = stripTopicSuffix((t.albumArtist || t.album_artist || "").trim());
        const ta = stripTopicSuffix((t.artist || "").trim());
        if (aa) {
          albumArtistVariants.push(aa);
          albumArtistKeys.add(normalizeArtistKey(aa));
        }
        if (ta) {
          trackArtistVariants.push(ta);
          trackArtistKeys.add(normalizeArtistKey(ta));
        }
      }
      if (albumArtistKeys.size === 1) {
        artist = pickCanonicalArtistName(albumArtistVariants);
      } else if (trackArtistKeys.size === 1) {
        artist = pickCanonicalArtistName(trackArtistVariants);
      } else if (trackArtistKeys.size > 1 || albumArtistKeys.size > 1) {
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

export interface ArtistAlbumSection {
  key: string;
  title: string;
  isNoAlbum: boolean;
  year: number | null;
  coverRef: string | null;
  totalDurationSec: number;
  tracks: Track[];
  playableTrackIds: string[];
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

export function groupArtistTracksByAlbum(tracks: Track[]): ArtistAlbumSection[] {
  const groups = new Map<string, Track[]>();
  const noAlbumTracks: Track[] = [];

  for (const track of tracks) {
    const cleanAlbum = stripTopicSuffix((track.album || "").trim());
    if (!cleanAlbum) {
      noAlbumTracks.push(track);
      continue;
    }
    const key = cleanAlbum.normalize("NFC").toLocaleLowerCase();
    const existing = groups.get(key);
    if (existing) {
      existing.push(track);
    } else {
      groups.set(key, [track]);
    }
  }

  const buildSection = (key: string, rawTracks: Track[], isNoAlbum: boolean): ArtistAlbumSection => {
    const sortedTracks = [...rawTracks].sort(compareAlbumTracks);
    const title = isNoAlbum ? "Sem álbum" : stripTopicSuffix((sortedTracks[0].album || "").trim());
    let year: number | null = null;
    let coverRef: string | null = null;
    let totalDurationSec = 0;
    const playableTrackIds: string[] = [];

    for (const t of sortedTracks) {
      if (!isNoAlbum && year === null && typeof t.year === "number" && t.year >= 1920) {
        year = t.year;
      }
      if (coverRef === null) {
        coverRef = resolveSafeCoverUrl(t.coverRef);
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
      year,
      coverRef,
      totalDurationSec: Math.round(totalDurationSec),
      tracks: sortedTracks,
      playableTrackIds,
    };
  };

  const sections = Array.from(groups.entries())
    .map(([key, groupTracks]) => buildSection(key, groupTracks, false))
    .sort((a, b) => {
      if (a.year !== null && b.year !== null && a.year !== b.year) {
        return b.year - a.year;
      }
      if (a.year !== null && b.year === null) return -1;
      if (a.year === null && b.year !== null) return 1;
      return a.title.localeCompare(b.title, "pt-BR", { sensitivity: "base" });
    });

  if (noAlbumTracks.length > 0) {
    sections.push(buildSection("__no_album__", noAlbumTracks, true));
  }

  return sections;
}

export function groupTracksByArtist(tracks: Track[]): ArtistGroup[] {
  const groups = new Map<string, Track[]>();
  const unknownTracks: Track[] = [];

  for (const track of tracks) {
    const cleanArtist = stripTopicSuffix(
      (track.artist || track.albumArtist || track.album_artist || "").trim(),
    );
    const key = normalizeArtistKey(cleanArtist);
    if (!key) {
      unknownTracks.push(track);
      continue;
    }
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
      : pickCanonicalArtistName(
          sortedTracks.map(
            (t) => t.artist || t.albumArtist || t.album_artist || "",
          ),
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

export function trackMatchesLibrarySearch(track: Track, normQuery: string): boolean {
  if (!normQuery) return true;
  const hay = normalizeLibraryText(
    `${track.title} ${track.artist} ${track.albumArtist ?? track.album_artist ?? ""} ${track.album} ${track.genre ?? ""}`,
  );
  return hay.includes(normQuery);
}

export function filterAlbumGroupsByQuery(groups: AlbumGroup[], query: string): AlbumGroup[] {
  const normQuery = normalizeLibraryText(query);
  if (!normQuery) return groups;

  const matched: AlbumGroup[] = [];
  for (const group of groups) {
    if (!group.isNoAlbum) {
      const groupHay = normalizeLibraryText(`${group.title} ${group.artist}`);
      if (groupHay.includes(normQuery) || group.tracks.some((t) => trackMatchesLibrarySearch(t, normQuery))) {
        matched.push(group);
      }
      continue;
    }

    const matchingTracks = group.tracks.filter((t) => trackMatchesLibrarySearch(t, normQuery));
    if (matchingTracks.length > 0) {
      matched.push({
        ...group,
        tracks: matchingTracks,
        playableTrackIds: matchingTracks.filter((t) => t.status !== "missing").map((t) => t.id),
        totalDurationSec: Math.round(
          matchingTracks.reduce((sum, t) => sum + Math.max(0, Number(t.duration_sec) || 0), 0),
        ),
      });
    }
  }
  return matched;
}

export function filterArtistGroupsByQuery(groups: ArtistGroup[], query: string): ArtistGroup[] {
  const normQuery = normalizeLibraryText(query);
  if (!normQuery) return groups;

  const matched: ArtistGroup[] = [];
  for (const group of groups) {
    if (!group.isUnknown) {
      if (
        normalizeLibraryText(group.name).includes(normQuery) ||
        group.tracks.some((t) => trackMatchesLibrarySearch(t, normQuery))
      ) {
        matched.push(group);
      }
      continue;
    }

    const matchingTracks = group.tracks.filter((t) => trackMatchesLibrarySearch(t, normQuery));
    if (matchingTracks.length > 0) {
      const albums = new Set<string>();
      for (const t of matchingTracks) {
        const cleanAlbum = stripTopicSuffix((t.album || "").trim());
        if (cleanAlbum) albums.add(cleanAlbum.toLowerCase());
      }
      matched.push({
        ...group,
        albumCount: albums.size,
        tracks: matchingTracks,
        playableTrackIds: matchingTracks.filter((t) => t.status !== "missing").map((t) => t.id),
        totalDurationSec: Math.round(
          matchingTracks.reduce((sum, t) => sum + Math.max(0, Number(t.duration_sec) || 0), 0),
        ),
      });
    }
  }
  return matched;
}

export function expandSearchTracksForViewMode(
  allTracks: Track[],
  query: string,
  viewMode: LibraryViewMode,
): Track[] {
  if (!query.trim() || (viewMode !== "albums" && viewMode !== "artists")) {
    return allTracks;
  }
  if (viewMode === "albums") {
    return filterAlbumGroupsByQuery(groupTracksByAlbum(allTracks), query).flatMap((g) => g.tracks);
  }
  return filterArtistGroupsByQuery(groupTracksByArtist(allTracks), query).flatMap((g) => g.tracks);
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
