import { z } from "zod";
import type { Track } from "./schemas.js";

export const TrackTagsPatchSchema = z.object({
  title: z.string().optional(),
  artist: z.string().optional(),
  albumArtist: z.string().optional(),
  album: z.string().optional(),
  year: z.number().int().nullable().optional(),
  trackNumber: z.number().int().nullable().optional(),
  discNumber: z.number().int().nullable().optional(),
  genre: z.string().optional(),
  coverRef: z.string().nullable().optional(),
  labels: z.array(z.string()).optional(),
  writeToFile: z.boolean().optional(),
});
export type TrackTagsPatch = z.infer<typeof TrackTagsPatchSchema>;

export type MusicBrainzReleaseOption = {
  releaseId: string;
  releaseGroupId?: string | null;
  title: string;
  albumArtist: string;
  year?: number | null;
  primaryType?: string | null;
  secondaryTypes?: string[];
  isCompilation: boolean;
  isOwnArtist: boolean;
  trackNumber?: number | null;
  discNumber?: number | null;
  coverUrl?: string | null;
};

export type MusicBrainzMetadataSuggestion = {
  matched: boolean;
  releaseGroupId?: string;
  releaseId?: string;
  recordingId?: string;
  selectedReleaseId?: string | null;
  releaseOptions?: MusicBrainzReleaseOption[];
  confidence?: "high" | "medium";
  attempted?: {
    album_searched?: string | null;
    album_used?: string | null;
    best_album_similarity?: number;
    title_similarity?: number;
    local_duration_ms?: number;
    catalog_duration_ms?: number;
    catalog_durations_ms?: number[];
    similar_tracks_found?: number;
  };
  failure?: {
    reason: "incomplete_metadata" | "no_album_match" | "ambiguous_album" | "no_track_match" | "duration_mismatch" | "ambiguous_track" | "missing_catalog_ids" | "catalog_unavailable";
    local_duration_ms?: number;
    catalog_durations_ms?: number[];
    similar_tracks_found?: number;
    catalog_status?: number;
  };
  before?: Record<string, string | number | boolean | null>;
  after?: Record<string, string | number | boolean | null>;
  patch?: TrackTagsPatch;
};

export const BulkEditPlanSchema = z.object({
  trackIds: z.array(z.string().min(1)).min(1),
  patch: TrackTagsPatchSchema,
  addLabels: z.array(z.string()).optional(),
  removeLabels: z.array(z.string()).optional(),
});
export type BulkEditPlan = z.infer<typeof BulkEditPlanSchema>;

export type MetadataSuggestField = "artist" | "album" | "genre" | "label";

export const TrackJsonSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Track",
  type: "object",
  required: ["id", "path", "title", "artist", "album", "duration_sec", "bitrate_kbps", "codec", "file_size_bytes", "has_cover", "is_live", "created_at"],
  properties: {
    id: { type: "string" },
    path: { type: "string" },
    title: { type: "string" },
    artist: { type: "string" },
    album: { type: "string" },
    albumArtist: { type: "string" },
    album_artist: { type: "string" },
    trackNumber: { type: ["integer", "null"] },
    discNumber: { type: ["integer", "null"] },
    track_number: { type: ["integer", "null"] },
    disc_number: { type: ["integer", "null"] },
    year: { type: ["integer", "null"] },
    genre: { type: "string" },
    labels: { type: "array", items: { type: "string" } },
    tagsComplete: { type: "boolean" },
    coverRef: { type: ["string", "null"] },
    duration_sec: { type: "number" },
    bitrate_kbps: { type: "number" },
    codec: { type: "string" },
    file_size_bytes: { type: "number" },
    has_cover: { type: "boolean" },
    fingerprint: { type: ["string", "null"] },
    is_live: { type: "boolean" },
    status: { type: "string", enum: ["present", "missing"] },
    created_at: { type: ["integer", "string"] },
  },
} as const;

export const TrackTagsPatchJsonSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "TrackTagsPatch",
  type: "object",
  properties: {
    title: { type: "string" },
    artist: { type: "string" },
    albumArtist: { type: "string" },
    album: { type: "string" },
    year: { type: ["integer", "null"] },
    trackNumber: { type: ["integer", "null"] },
    discNumber: { type: ["integer", "null"] },
    genre: { type: "string" },
    coverRef: { type: ["string", "null"] },
    labels: { type: "array", items: { type: "string" } },
    writeToFile: { type: "boolean" },
  },
} as const;

export const BulkEditPlanJsonSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "BulkEditPlan",
  type: "object",
  required: ["trackIds", "patch"],
  properties: {
    trackIds: { type: "array", items: { type: "string" }, minItems: 1 },
    patch: TrackTagsPatchJsonSchema,
    addLabels: { type: "array", items: { type: "string" } },
    removeLabels: { type: "array", items: { type: "string" } },
  },
} as const;

export function normalizeTagText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

export function normalizeFeatForm(value: string): string {
  const collapsed = normalizeTagText(value);
  if (!collapsed) return "";
  return collapsed
    .replace(/\(\s*(?:ft\.?|feat\.?|featuring)\s+([^)]+)\)/gi, "(feat. $1)")
    .replace(/\b(?:ft\.?|feat\.?|featuring)\b\.?\s*/gi, "feat. ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeLabelsList(labels?: string[]): string[] {
  if (!labels) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of labels) {
    const clean = normalizeTagText(raw);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function getMissingTagFields(
  track: Pick<Track, "title" | "artist" | "album" | "year" | "has_cover" | "coverRef">
): Array<"Título" | "Artista" | "Álbum" | "Ano" | "Capa"> {
  const missing: Array<"Título" | "Artista" | "Álbum" | "Ano" | "Capa"> = [];
  if (!normalizeTagText(track.title || "")) missing.push("Título");
  const artist = normalizeTagText(track.artist || "");
  if (!artist || artist.toLowerCase() === "artista desconhecido") missing.push("Artista");
  if (!normalizeTagText(track.album || "")) missing.push("Álbum");
  if (!track.year || track.year < 1900) missing.push("Ano");
  if (!track.has_cover && !track.coverRef) missing.push("Capa");
  return missing;
}

export function deriveTrackTagsComplete(
  track: Pick<Track, "title" | "artist" | "album" | "year" | "has_cover" | "coverRef">
): boolean {
  return getMissingTagFields(track).length === 0;
}

export function validateTrackTagsPatch(
  patch: TrackTagsPatch,
  currentYear: number = new Date().getFullYear()
): { valid: boolean; errors: Partial<Record<keyof TrackTagsPatch, string>> } {
  const errors: Partial<Record<keyof TrackTagsPatch, string>> = {};
  if (patch.title !== undefined && normalizeTagText(patch.title).length === 0) {
    errors.title = "O título não pode ficar vazio.";
  }
  if (patch.year !== undefined && patch.year !== null) {
    if (!Number.isInteger(patch.year) || patch.year < 1900 || patch.year > currentYear) {
      errors.year = `O ano deve estar entre 1900 e ${currentYear}.`;
    }
  }
  if (patch.trackNumber !== undefined && patch.trackNumber !== null) {
    if (!Number.isInteger(patch.trackNumber) || patch.trackNumber < 1) {
      errors.trackNumber = "O número da faixa deve ser um inteiro positivo.";
    }
  }
  if (patch.discNumber !== undefined && patch.discNumber !== null) {
    if (!Number.isInteger(patch.discNumber) || patch.discNumber < 1) {
      errors.discNumber = "O número do disco deve ser um inteiro positivo.";
    }
  }
  return { valid: Object.keys(errors).length === 0, errors };
}

export function applyTrackTagsPatch(
  track: Track,
  patch: TrackTagsPatch,
  options: { addLabels?: string[]; removeLabels?: string[] } = {}
): Track {
  const nextTitle = patch.title !== undefined ? normalizeFeatForm(patch.title) : track.title;
  const nextArtist = patch.artist !== undefined ? normalizeFeatForm(patch.artist) : track.artist;
  const nextAlbumArtist =
    patch.albumArtist !== undefined
      ? normalizeFeatForm(patch.albumArtist)
      : track.albumArtist ?? track.album_artist ?? "";
  const nextAlbum = patch.album !== undefined ? normalizeTagText(patch.album) : track.album;
  const nextYear = patch.year !== undefined ? patch.year : track.year ?? null;
  const nextTrackNumber =
    patch.trackNumber !== undefined ? patch.trackNumber : track.trackNumber ?? track.track_number ?? null;
  const nextDiscNumber =
    patch.discNumber !== undefined ? patch.discNumber : track.discNumber ?? track.disc_number ?? null;
  const nextGenre = patch.genre !== undefined ? normalizeTagText(patch.genre) : track.genre ?? "";
  const nextCoverRef = patch.coverRef !== undefined ? patch.coverRef : track.coverRef ?? null;
  const nextHasCover = Boolean(track.has_cover || nextCoverRef);

  let nextLabels = patch.labels !== undefined ? normalizeLabelsList(patch.labels) : [...(track.labels ?? [])];
  if (options.addLabels?.length) {
    nextLabels = normalizeLabelsList([...nextLabels, ...options.addLabels]);
  }
  if (options.removeLabels?.length) {
    const removeSet = new Set(options.removeLabels.map((l) => normalizeTagText(l).toLowerCase()));
    nextLabels = nextLabels.filter((l) => !removeSet.has(l.toLowerCase()));
  }

  const updated: Track = {
    ...track,
    title: nextTitle,
    artist: nextArtist,
    album_artist: nextAlbumArtist,
    albumArtist: nextAlbumArtist,
    album: nextAlbum,
    year: nextYear,
    track_number: nextTrackNumber,
    trackNumber: nextTrackNumber,
    disc_number: nextDiscNumber,
    discNumber: nextDiscNumber,
    genre: nextGenre,
    labels: nextLabels,
    coverRef: nextCoverRef,
    has_cover: nextHasCover,
  };
  updated.tagsComplete = deriveTrackTagsComplete(updated);
  return updated;
}
