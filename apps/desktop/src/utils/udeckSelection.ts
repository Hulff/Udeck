import { normalizeLibraryText, type Track } from "@udeck/contracts";

export interface UdeckTrackEntry {
  title: string;
  artist: string;
  album: string;
  trackNumber: number | null;
  durationSec: number;
  videoId: string | null;
  coverUrl: string | null;
}

export interface UdeckSelection {
  version: 1;
  name?: string;
  tracks: UdeckTrackEntry[];
}

export interface MatchedUdeckTrack {
  entry: UdeckTrackEntry;
  index: number;
  alreadyInLibrary: boolean;
  matchedTrackId?: string;
}

function toPublicHttpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

function readTrackVideoId(track: Track): string | null {
  const ext = track as Track & { videoId?: unknown; youtube_id?: unknown };
  const raw = ext.videoId ?? ext.youtube_id;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Serializes a list of library tracks into the portable `.udeck` v1 format.
 * Never includes audio bytes or local file paths.
 */
export function serializeUdeckSelection(
  tracks: Track[],
  options?: { name?: string },
): UdeckSelection {
  const cleanName = options?.name?.trim();
  const entries: UdeckTrackEntry[] = tracks.map((track, idx) => {
    const rawNum = track.trackNumber ?? track.track_number;
    const trackNumber =
      typeof rawNum === "number" && Number.isFinite(rawNum) ? rawNum : idx + 1;
    const durationSec = Math.max(0, Math.round(Number(track.duration_sec) || 0));
    return {
      title: String(track.title ?? "").trim(),
      artist: String(track.artist ?? "").trim(),
      album: String(track.album ?? "").trim(),
      trackNumber,
      durationSec,
      videoId: readTrackVideoId(track),
      coverUrl: toPublicHttpUrl(track.coverRef),
    };
  });

  return {
    version: 1,
    ...(cleanName ? { name: cleanName } : {}),
    tracks: entries,
  };
}

/**
 * Parses and validates `.udeck` JSON text.
 */
export function parseUdeckSelection(rawText: string): UdeckSelection {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Arquivo .udeck inválido: JSON malformado.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Arquivo .udeck inválido: estrutura raiz inválida.");
  }

  const record = parsed as Record<string, unknown>;
  if (record.version !== 1) {
    throw new Error("Versão .udeck não suportada (esperado version: 1).");
  }

  if (!Array.isArray(record.tracks)) {
    throw new Error("Arquivo .udeck inválido: lista de faixas ausente.");
  }

  const name =
    typeof record.name === "string" && record.name.trim().length > 0
      ? record.name.trim()
      : undefined;

  const tracks: UdeckTrackEntry[] = record.tracks.map((item, idx) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`Faixa #${idx + 1} inválida no arquivo .udeck.`);
    }
    const row = item as Record<string, unknown>;
    const title = typeof row.title === "string" ? row.title.trim() : "";
    const artist = typeof row.artist === "string" ? row.artist.trim() : "";
    if (!title) {
      throw new Error(`Faixa #${idx + 1} sem título no arquivo .udeck.`);
    }
    const album = typeof row.album === "string" ? row.album.trim() : "";
    const trackNumber =
      typeof row.trackNumber === "number" && Number.isFinite(row.trackNumber)
        ? row.trackNumber
        : null;
    const durationSec =
      typeof row.durationSec === "number" && Number.isFinite(row.durationSec)
        ? Math.max(0, Math.round(row.durationSec))
        : 0;
    const videoId =
      typeof row.videoId === "string" && row.videoId.trim().length > 0
        ? row.videoId.trim()
        : null;
    const coverUrl = toPublicHttpUrl(row.coverUrl);

    return {
      title,
      artist,
      album,
      trackNumber,
      durationSec,
      videoId,
      coverUrl,
    };
  });

  return {
    version: 1,
    ...(name ? { name } : {}),
    tracks,
  };
}

function normalizedArtistTitleKey(artist: string, title: string): string {
  return `${normalizeLibraryText(artist)}::${normalizeLibraryText(title)}`;
}

/**
 * Matches imported `.udeck` entries against existing library tracks
 * by `videoId` or normalized `artist` + `title` to skip duplicates.
 */
export function matchUdeckTracksAgainstLibrary(
  entries: UdeckTrackEntry[],
  libraryTracks: Track[],
): MatchedUdeckTrack[] {
  const byVideoId = new Map<string, string>();
  const byArtistTitle = new Map<string, string>();

  for (const track of libraryTracks) {
    const vid = readTrackVideoId(track);
    if (vid && !byVideoId.has(vid)) {
      byVideoId.set(vid, track.id);
    }
    const key = normalizedArtistTitleKey(track.artist, track.title);
    if (key !== "::" && !byArtistTitle.has(key)) {
      byArtistTitle.set(key, track.id);
    }
  }

  return entries.map((entry, index) => {
    let matchedTrackId: string | undefined;
    if (entry.videoId && byVideoId.has(entry.videoId)) {
      matchedTrackId = byVideoId.get(entry.videoId);
    } else {
      const key = normalizedArtistTitleKey(entry.artist, entry.title);
      if (key !== "::" && byArtistTitle.has(key)) {
        matchedTrackId = byArtistTitle.get(key);
      }
    }

    return {
      entry,
      index,
      alreadyInLibrary: matchedTrackId !== undefined,
      matchedTrackId,
    };
  });
}

export function buildUdeckFilename(selection: UdeckSelection): string {
  const base = (selection.name || "selecao-udeck")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return `${base || "selecao-udeck"}.udeck`;
}

/**
 * Shares a `.udeck` selection via Web Share API (File) when supported,
 * falling back to downloading a `.udeck` file via Blob + `<a download>`.
 */
export async function shareOrDownloadUdeckSelection(
  selection: UdeckSelection,
): Promise<"shared" | "downloaded"> {
  const json = JSON.stringify(selection, null, 2);
  const filename = buildUdeckFilename(selection);

  if (
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof File !== "undefined"
  ) {
    const file = new File([json], filename, { type: "application/json" });
    const canShareFiles =
      typeof navigator.canShare === "function"
        ? navigator.canShare({ files: [file] })
        : true;

    if (canShareFiles) {
      try {
        await navigator.share({
          files: [file],
          title: selection.name || "Seleção Udeck",
        });
        return "shared";
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          return "shared";
        }
        // Fall through to Blob download on unsupported share errors
      }
    }
  }

  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
  return "downloaded";
}
