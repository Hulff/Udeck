import { z } from "zod";
import { TrackSchema, type Track } from "./schemas.js";
import { deriveTrackTagsComplete } from "./libraryMetadata.js";

export const LibraryFormatSchema = z.enum(["m4a", "opus", "mp3"]);
export type LibraryFormat = z.infer<typeof LibraryFormatSchema>;

export const LibraryStatusFilterSchema = z.enum([
  "all",
  "present",
  "duplicates",
  "missing",
  "incomplete_tags",
]);
export type LibraryStatusFilter = z.infer<typeof LibraryStatusFilterSchema>;

export const LibraryAddedPresetSchema = z.enum([
  "all",
  "today",
  "7d",
  "30d",
  "year",
  "custom",
]);
export type LibraryAddedPreset = z.infer<typeof LibraryAddedPresetSchema>;

export const LibrarySortKeySchema = z.enum([
  "recent",
  "title",
  "artist",
  "album",
  "duration",
  "size",
]);
export type LibrarySortKey = z.infer<typeof LibrarySortKeySchema>;

export const LibrarySortOrderSchema = z.enum(["asc", "desc"]);
export type LibrarySortOrder = z.infer<typeof LibrarySortOrderSchema>;

export const LibraryFiltersSchema = z.object({
  q: z.string().default(""),
  artists: z.array(z.string()).default([]),
  albums: z.array(z.string()).default([]),
  genres: z.array(z.string()).default([]),
  labels: z.array(z.string()).default([]),
  formats: z.array(LibraryFormatSchema).default([]),
  status: LibraryStatusFilterSchema.default("all"),
  addedPreset: LibraryAddedPresetSchema.default("all"),
  addedFrom: z.string().default(""),
  addedTo: z.string().default(""),
  durationMin: z.number().int().min(0).nullable().default(null),
  durationMax: z.number().int().min(0).nullable().default(null),
  yearMin: z.number().int().min(1900).nullable().default(null),
  yearMax: z.number().int().min(1900).nullable().default(null),
  sort: LibrarySortKeySchema.default("recent"),
  order: LibrarySortOrderSchema.default("desc"),
});
export type LibraryFilters = z.infer<typeof LibraryFiltersSchema>;

export const DEFAULT_LIBRARY_FILTERS: LibraryFilters = {
  q: "",
  artists: [],
  albums: [],
  genres: [],
  labels: [],
  formats: [],
  status: "all",
  addedPreset: "all",
  addedFrom: "",
  addedTo: "",
  durationMin: null,
  durationMax: null,
  yearMin: null,
  yearMax: null,
  sort: "recent",
  order: "desc",
};

export const LibraryFacetOptionSchema = z.object({
  value: z.string(),
  count: z.number().int().min(0),
});
export type LibraryFacetOption = z.infer<typeof LibraryFacetOptionSchema>;

export const LibraryFacetsSchema = z.object({
  artists: z.array(LibraryFacetOptionSchema),
  albums: z.array(LibraryFacetOptionSchema),
  genres: z.array(LibraryFacetOptionSchema).default([]),
  labels: z.array(LibraryFacetOptionSchema).default([]),
  formats: z.array(LibraryFacetOptionSchema),
  statuses: z.array(LibraryFacetOptionSchema),
});
export type LibraryFacets = z.infer<typeof LibraryFacetsSchema>;

export const LibraryQueryResultSchema = z.object({
  items: z.array(TrackSchema),
  filtered_count: z.number().int().min(0),
  total_count: z.number().int().min(0),
  total_duration_sec: z.number().int().min(0),
  next_cursor: z.string().nullable(),
  facets: LibraryFacetsSchema,
});
export type LibraryQueryResult = z.infer<typeof LibraryQueryResultSchema>;

export function defaultOrderForSort(sort: LibrarySortKey): LibrarySortOrder {
  return sort === "recent" ? "desc" : "asc";
}

export function normalizeLibraryText(text: string): string {
  if (!text) return "";
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeTrackFormat(track: Pick<Track, "codec" | "path">): LibraryFormat | null {
  const codec = (track.codec || "").toLowerCase().trim();
  const path = (track.path || "").toLowerCase();
  if (codec === "m4a" || codec === "aac" || path.endsWith(".m4a")) return "m4a";
  if (codec === "opus" || path.endsWith(".opus")) return "opus";
  if (codec === "mp3" || path.endsWith(".mp3")) return "mp3";
  return null;
}

export function trackHasCompleteTags(
  track: Pick<Track, "title" | "artist" | "album" | "year" | "has_cover" | "coverRef" | "tagsComplete">
): boolean {
  if (typeof track.tagsComplete === "boolean") return track.tagsComplete;
  return deriveTrackTagsComplete(track);
}

export function parseTrackTimestampSec(createdAt: number | string): number {
  if (typeof createdAt === "number") {
    if (!Number.isFinite(createdAt)) return 0;
    return createdAt > 1e12 ? Math.floor(createdAt / 1000) : Math.floor(createdAt);
  }
  const trimmed = String(createdAt || "").trim();
  if (!trimmed) return 0;
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    return n > 1e12 ? Math.floor(n / 1000) : n;
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? 0 : Math.floor(parsed / 1000);
}

function parseDateInputToSec(value: string, endOfDay: boolean): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split("-").map(Number);
    const dt = endOfDay
      ? new Date(y, m - 1, d, 23, 59, 59, 999)
      : new Date(y, m - 1, d, 0, 0, 0, 0);
    return Math.floor(dt.getTime() / 1000);
  }
  const ms = Date.parse(trimmed);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

export function resolveAddedDateBounds(
  filters: Pick<LibraryFilters, "addedPreset" | "addedFrom" | "addedTo">,
  now: Date = new Date()
): { fromSec: number | null; toSec: number | null } {
  const preset = filters.addedPreset;
  if (preset === "all") return { fromSec: null, toSec: null };
  if (preset === "today") {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    return { fromSec: Math.floor(start.getTime() / 1000), toSec: null };
  }
  if (preset === "7d") {
    return { fromSec: Math.floor(now.getTime() / 1000) - 7 * 86400, toSec: null };
  }
  if (preset === "30d") {
    return { fromSec: Math.floor(now.getTime() / 1000) - 30 * 86400, toSec: null };
  }
  if (preset === "year") {
    const start = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
    return { fromSec: Math.floor(start.getTime() / 1000), toSec: null };
  }
  return {
    fromSec: parseDateInputToSec(filters.addedFrom, false),
    toSec: parseDateInputToSec(filters.addedTo, true),
  };
}

export function hasActiveLibraryFilters(filters: LibraryFilters): boolean {
  return (
    filters.q.trim().length > 0 ||
    filters.artists.length > 0 ||
    filters.albums.length > 0 ||
    filters.genres.length > 0 ||
    filters.labels.length > 0 ||
    filters.formats.length > 0 ||
    filters.status !== "all" ||
    filters.addedPreset !== "all" ||
    filters.durationMin !== null ||
    filters.durationMax !== null ||
    filters.yearMin !== null ||
    filters.yearMax !== null
  );
}

export function countActiveLibraryFilterGroups(filters: LibraryFilters): number {
  let count = 0;
  if (filters.artists.length > 0) count += 1;
  if (filters.albums.length > 0) count += 1;
  if (filters.genres.length > 0) count += 1;
  if (filters.labels.length > 0) count += 1;
  if (filters.formats.length > 0) count += 1;
  if (filters.status !== "all") count += 1;
  if (filters.addedPreset !== "all") count += 1;
  if (filters.durationMin !== null || filters.durationMax !== null) count += 1;
  if (filters.yearMin !== null || filters.yearMax !== null) count += 1;
  return count;
}

export function filterAndSortLibraryTracks(
  allTracks: Track[],
  rawFilters: Partial<LibraryFilters> = {},
  options: {
    duplicateTrackIds?: Set<string>;
    cursor?: string | null;
    limit?: number;
    now?: Date;
  } = {}
): LibraryQueryResult {
  const filters: LibraryFilters = { ...DEFAULT_LIBRARY_FILTERS, ...rawFilters };
  const duplicateIds = options.duplicateTrackIds ?? new Set<string>();
  const now = options.now ?? new Date();
  const { fromSec, toSec } = resolveAddedDateBounds(filters, now);
  const normQuery = normalizeLibraryText(filters.q);

  const presentTracks = allTracks.filter((t) => t.status !== "missing");
  const missingTracks = allTracks.filter((t) => t.status === "missing");

  const matchesNonStatus = (
    track: Track,
    skip?: "q" | "artists" | "albums" | "genres" | "labels" | "formats"
  ): boolean => {
    if (skip !== "q" && normQuery) {
      const hay = normalizeLibraryText(`${track.title} ${track.artist} ${track.album} ${track.genre ?? ""}`);
      if (!hay.includes(normQuery)) return false;
    }
    if (skip !== "artists" && filters.artists.length > 0) {
      if (!filters.artists.includes(track.artist || "")) return false;
    }
    if (skip !== "albums" && filters.albums.length > 0) {
      if (!filters.albums.includes(track.album || "")) return false;
    }
    if (skip !== "genres" && filters.genres.length > 0) {
      if (!filters.genres.includes(track.genre || "")) return false;
    }
    if (skip !== "labels" && filters.labels.length > 0) {
      const trackLabels = track.labels ?? [];
      if (!filters.labels.some((lbl) => trackLabels.includes(lbl))) return false;
    }
    if (skip !== "formats" && filters.formats.length > 0) {
      const fmt = normalizeTrackFormat(track);
      if (!fmt || !filters.formats.includes(fmt)) return false;
    }
    if (fromSec !== null || toSec !== null) {
      const ts = parseTrackTimestampSec(track.created_at);
      if (fromSec !== null && ts < fromSec) return false;
      if (toSec !== null && ts > toSec) return false;
    }
    if (filters.durationMin !== null && track.duration_sec < filters.durationMin) return false;
    if (filters.durationMax !== null && track.duration_sec > filters.durationMax) return false;
    if (filters.yearMin !== null && (!track.year || track.year < filters.yearMin)) return false;
    if (filters.yearMax !== null && (!track.year || track.year > filters.yearMax)) return false;
    return true;
  };

  const matchesStatus = (track: Track, status: LibraryStatusFilter): boolean => {
    if (status === "missing") return track.status === "missing";
    if (track.status === "missing") return false;
    if (status === "duplicates") return duplicateIds.has(track.id);
    if (status === "incomplete_tags") return !trackHasCompleteTags(track);
    return true;
  };

  const baseUniverse = filters.status === "missing" ? missingTracks : presentTracks;

  const artistCounts = new Map<string, number>();
  const albumCounts = new Map<string, number>();
  const genreCounts = new Map<string, number>();
  const labelCounts = new Map<string, number>();
  const formatCounts = new Map<LibraryFormat, number>([
    ["m4a", 0],
    ["opus", 0],
    ["mp3", 0],
  ]);

  for (const track of baseUniverse) {
    if (!matchesStatus(track, filters.status)) continue;
    if (matchesNonStatus(track, "artists")) {
      const key = track.artist || "";
      if (key) artistCounts.set(key, (artistCounts.get(key) ?? 0) + 1);
    }
    if (matchesNonStatus(track, "albums")) {
      const key = track.album || "";
      if (key) albumCounts.set(key, (albumCounts.get(key) ?? 0) + 1);
    }
    if (matchesNonStatus(track, "genres")) {
      const key = track.genre || "";
      if (key) genreCounts.set(key, (genreCounts.get(key) ?? 0) + 1);
    }
    if (matchesNonStatus(track, "labels")) {
      for (const lbl of track.labels ?? []) {
        if (lbl) labelCounts.set(lbl, (labelCounts.get(lbl) ?? 0) + 1);
      }
    }
    if (matchesNonStatus(track, "formats")) {
      const fmt = normalizeTrackFormat(track);
      if (fmt) formatCounts.set(fmt, (formatCounts.get(fmt) ?? 0) + 1);
    }
  }

  let statusAllCount = 0;
  let statusPresentCount = 0;
  let statusDuplicatesCount = 0;
  let statusIncompleteCount = 0;
  let statusMissingCount = 0;

  for (const track of allTracks) {
    if (!matchesNonStatus(track)) continue;
    if (track.status === "missing") {
      statusMissingCount += 1;
    } else {
      statusAllCount += 1;
      statusPresentCount += 1;
      if (duplicateIds.has(track.id)) statusDuplicatesCount += 1;
      if (!trackHasCompleteTags(track)) statusIncompleteCount += 1;
    }
  }

  const filtered = baseUniverse.filter(
    (track) => matchesStatus(track, filters.status) && matchesNonStatus(track)
  );

  const dir = filters.order === "desc" ? -1 : 1;
  filtered.sort((a, b) => {
    let cmp = 0;
    if (filters.sort === "recent") {
      cmp = parseTrackTimestampSec(a.created_at) - parseTrackTimestampSec(b.created_at);
    } else if (filters.sort === "title") {
      cmp = normalizeLibraryText(a.title).localeCompare(normalizeLibraryText(b.title));
    } else if (filters.sort === "artist") {
      cmp =
        normalizeLibraryText(a.artist).localeCompare(normalizeLibraryText(b.artist)) ||
        normalizeLibraryText(a.album).localeCompare(normalizeLibraryText(b.album)) ||
        (a.disc_number ?? 0) - (b.disc_number ?? 0) ||
        (a.track_number ?? 0) - (b.track_number ?? 0) ||
        normalizeLibraryText(a.title).localeCompare(normalizeLibraryText(b.title));
    } else if (filters.sort === "album") {
      cmp =
        normalizeLibraryText(a.album).localeCompare(normalizeLibraryText(b.album)) ||
        (a.disc_number ?? 0) - (b.disc_number ?? 0) ||
        (a.track_number ?? 0) - (b.track_number ?? 0) ||
        normalizeLibraryText(a.title).localeCompare(normalizeLibraryText(b.title));
    } else if (filters.sort === "duration") {
      cmp = a.duration_sec - b.duration_sec;
    } else if (filters.sort === "size") {
      cmp = a.file_size_bytes - b.file_size_bytes;
    }
    if (cmp === 0) {
      cmp = normalizeLibraryText(a.title).localeCompare(normalizeLibraryText(b.title));
    }
    return cmp * dir;
  });

  const totalDurationSec = filtered.reduce((sum, t) => sum + (Number(t.duration_sec) || 0), 0);
  const offset = options.cursor ? Math.max(0, Number.parseInt(options.cursor, 10) || 0) : 0;
  const limit = options.limit ?? filtered.length;
  const pageItems = limit > 0 ? filtered.slice(offset, offset + limit) : filtered.slice(offset);
  const nextCursor = offset + pageItems.length < filtered.length ? String(offset + pageItems.length) : null;

  return {
    items: pageItems,
    filtered_count: filtered.length,
    total_count: presentTracks.length,
    total_duration_sec: Math.round(totalDurationSec),
    next_cursor: nextCursor,
    facets: {
      artists: [...artistCounts.entries()]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
      albums: [...albumCounts.entries()]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
      genres: [...genreCounts.entries()]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
      labels: [...labelCounts.entries()]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
      formats: (["m4a", "opus", "mp3"] as const).map((value) => ({
        value,
        count: formatCounts.get(value) ?? 0,
      })),
      statuses: [
        { value: "all", count: statusAllCount },
        { value: "present", count: statusPresentCount },
        { value: "duplicates", count: statusDuplicatesCount },
        { value: "missing", count: statusMissingCount },
        { value: "incomplete_tags", count: statusIncompleteCount },
      ],
    },
  };
}

/** Returns all track IDs matching `rawFilters` in query sort order, ignoring pagination. */
export function filterAndSortLibraryTrackIds(
  allTracks: Track[],
  rawFilters: Partial<LibraryFilters> = {},
  options: {
    duplicateTrackIds?: Set<string>;
    now?: Date;
  } = {}
): string[] {
  return filterAndSortLibraryTracks(allTracks, rawFilters, {
    ...options,
    cursor: null,
    limit: 0,
  }).items.map((t) => t.id);
}
