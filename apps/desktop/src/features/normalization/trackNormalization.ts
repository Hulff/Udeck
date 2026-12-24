import type { Track, TrackTagsPatch } from "@udeck/contracts";
import { stripTopicSuffix } from "../../lib/libraryViews";
import {
  analyzeTrackTitle,
  applySelectedRemovables,
} from "../../lib/titleNormalizer";
import {
  extractLeadingTrackNumber,
  inspectDoubleSlash,
  needsCaseNormalization,
  stripFlexibleNoiseTerms,
  toSmartTitleCase,
} from "./titleNoiseRules";

export type NormalizationField =
  | "title"
  | "trackNumber"
  | "artist"
  | "albumArtist"
  | "album";

export interface NormalizationSuggestionItem {
  id: string;
  field: NormalizationField;
  label: string;
  reason: string;
  defaultSelected: boolean;
  previewBefore: string;
  previewAfter: string;
}

export interface TrackNormalizationPlan {
  track: Track;
  items: NormalizationSuggestionItem[];
}

export interface NormalizationFieldDiff {
  field: NormalizationField;
  label: string;
  before: string;
  after: string;
}

function cleanMetadataField(raw: string | null | undefined): string {
  return stripTopicSuffix((raw ?? "").replace(/\s+/g, " ").trim());
}

export function buildTrackNormalizationPlan(track: Track): TrackNormalizationPlan {
  const items: NormalizationSuggestionItem[] = [];
  let workingTitle = (track.title || "").replace(/\s+/g, " ").trim();

  // 1. Leading track number with explicit separator ("01 - ", "01. ", "01) ")
  const leadingNum = extractLeadingTrackNumber(workingTitle);
  if (leadingNum) {
    workingTitle = leadingNum.strippedTitle;
    const currentTrackNum =
      track.trackNumber !== undefined ? track.trackNumber : (track.track_number ?? null);
    if (currentTrackNum === null || currentTrackNum === undefined || currentTrackNum === leadingNum.trackNumber) {
      if (currentTrackNum !== leadingNum.trackNumber) {
        items.push({
          id: "move-leading-track-number",
          field: "trackNumber",
          label: "Faixa",
          reason: `Mover "${leadingNum.trackNumber}" do título para o campo Faixa`,
          defaultSelected: true,
          previewBefore: currentTrackNum ? String(currentTrackNum) : "—",
          previewAfter: String(leadingNum.trackNumber),
        });
      }
    }
  }

  // 2. `//` noise separator
  const slashSplit = inspectDoubleSlash(workingTitle);
  if (slashSplit) {
    if (slashSplit.isPureNoise) {
      workingTitle = slashSplit.before;
    } else {
      items.push({
        id: "double-slash-content",
        field: "title",
        label: "Trecho após //",
        reason: `Remover "// ${slashSplit.after}"`,
        defaultSelected: false,
        previewBefore: workingTitle,
        previewAfter: slashSplit.before,
      });
    }
  }

  // 3. Flexible noise terms (any order, case, accent; Remaster & Bonus Track kept)
  const { cleaned: afterFlexibleNoise } = stripFlexibleNoiseTerms(workingTitle);
  if (afterFlexibleNoise && afterFlexibleNoise !== workingTitle) {
    workingTitle = afterFlexibleNoise;
  }

  // 4. Existing titleNormalizer rules (artist in title, quotes, stray dashes)
  const existingRemovables = analyzeTrackTitle({ ...track, title: workingTitle });
  const autoRemovableIds = new Set(
    existingRemovables.filter((r) => r.defaultSelected).map((r) => r.id),
  );
  if (autoRemovableIds.size > 0) {
    const afterExisting = applySelectedRemovables(
      workingTitle,
      existingRemovables,
      autoRemovableIds,
    );
    if (afterExisting && afterExisting !== workingTitle) {
      workingTitle = afterExisting;
    }
  }

  const originalTitle = (track.title || "").trim();
  if (workingTitle && workingTitle !== originalTitle) {
    items.push({
      id: "title-cleanup",
      field: "title",
      label: "Título",
      reason: "Remover ruídos e espaços extras do título",
      defaultSelected: true,
      previewBefore: originalTitle,
      previewAfter: workingTitle,
    });
  }

  // 5. Capitalization suggestion (always unchecked by default)
  const baseForCase = workingTitle || originalTitle;
  if (needsCaseNormalization(baseForCase)) {
    const titleCased = toSmartTitleCase(baseForCase);
    if (titleCased !== baseForCase) {
      items.push({
        id: "title-case",
        field: "title",
        label: "Capitalização do título",
        reason: "Ajustar caixa (maiúsculas/minúsculas)",
        defaultSelected: false,
        previewBefore: baseForCase,
        previewAfter: titleCased,
      });
    }
  }

  // 6. Artist / AlbumArtist / Album cleanup
  const origArtist = track.artist || "";
  const cleanArtist = cleanMetadataField(origArtist);
  if (cleanArtist !== origArtist) {
    items.push({
      id: "artist-cleanup",
      field: "artist",
      label: "Artista",
      reason: "Limpar espaços extras / sufixo - Topic",
      defaultSelected: true,
      previewBefore: origArtist,
      previewAfter: cleanArtist,
    });
  }

  const origAlbumArtist = track.albumArtist ?? track.album_artist ?? "";
  const cleanAlbumArtist = cleanMetadataField(origAlbumArtist);
  if (origAlbumArtist && cleanAlbumArtist !== origAlbumArtist) {
    items.push({
      id: "album-artist-cleanup",
      field: "albumArtist",
      label: "Artista do álbum",
      reason: "Limpar espaços extras / sufixo - Topic",
      defaultSelected: true,
      previewBefore: origAlbumArtist,
      previewAfter: cleanAlbumArtist,
    });
  }

  const origAlbum = track.album || "";
  let cleanAlbum = cleanMetadataField(origAlbum);
  const hasRealAlbumSignal =
    (typeof track.year === "number" && track.year >= 1920) ||
    (typeof track.trackNumber === "number" && track.trackNumber > 0) ||
    (typeof track.track_number === "number" && track.track_number > 0);
  if (
    cleanAlbum &&
    !hasRealAlbumSignal &&
    cleanArtist &&
    cleanAlbum.toLocaleLowerCase() === cleanArtist.toLocaleLowerCase()
  ) {
    cleanAlbum = "";
  }
  if (cleanAlbum !== origAlbum) {
    items.push({
      id: "album-cleanup",
      field: "album",
      label: "Álbum",
      reason: cleanAlbum === "" ? "Remover álbum duplicado do nome do artista" : "Limpar espaços extras",
      defaultSelected: true,
      previewBefore: origAlbum || "—",
      previewAfter: cleanAlbum || "—",
    });
  }

  return { track, items };
}

export function computeNormalizationResult(
  plan: TrackNormalizationPlan,
  selectedItemIds: ReadonlySet<string>,
): { diffs: NormalizationFieldDiff[]; patch: TrackTagsPatch } {
  const { track, items } = plan;
  const patch: TrackTagsPatch = {};
  const diffs: NormalizationFieldDiff[] = [];

  // Title resolution (order: title-cleanup -> double-slash-content -> title-case)
  let nextTitle = track.title || "";
  const cleanupItem = items.find((i) => i.id === "title-cleanup");
  if (cleanupItem && selectedItemIds.has(cleanupItem.id)) {
    nextTitle = cleanupItem.previewAfter;
  }
  const slashItem = items.find((i) => i.id === "double-slash-content");
  if (slashItem && selectedItemIds.has(slashItem.id)) {
    const split = inspectDoubleSlash(nextTitle);
    nextTitle = split ? split.before : slashItem.previewAfter;
  }
  const caseItem = items.find((i) => i.id === "title-case");
  if (caseItem && selectedItemIds.has(caseItem.id)) {
    nextTitle = toSmartTitleCase(nextTitle);
  }
  if (nextTitle !== (track.title || "")) {
    patch.title = nextTitle;
    diffs.push({
      field: "title",
      label: "Título",
      before: track.title || "",
      after: nextTitle,
    });
  }

  const trackNumItem = items.find((i) => i.id === "move-leading-track-number");
  if (trackNumItem && selectedItemIds.has(trackNumItem.id)) {
    const parsed = Number.parseInt(trackNumItem.previewAfter, 10);
    if (Number.isInteger(parsed)) {
      patch.trackNumber = parsed;
      diffs.push({
        field: "trackNumber",
        label: "Faixa",
        before: trackNumItem.previewBefore,
        after: trackNumItem.previewAfter,
      });
    }
  }

  const artistItem = items.find((i) => i.id === "artist-cleanup");
  if (artistItem && selectedItemIds.has(artistItem.id)) {
    patch.artist = artistItem.previewAfter;
    diffs.push({
      field: "artist",
      label: "Artista",
      before: artistItem.previewBefore,
      after: artistItem.previewAfter,
    });
  }

  const albumArtistItem = items.find((i) => i.id === "album-artist-cleanup");
  if (albumArtistItem && selectedItemIds.has(albumArtistItem.id)) {
    patch.albumArtist = albumArtistItem.previewAfter;
    diffs.push({
      field: "albumArtist",
      label: "Artista do álbum",
      before: albumArtistItem.previewBefore,
      after: albumArtistItem.previewAfter,
    });
  }

  const albumItem = items.find((i) => i.id === "album-cleanup");
  if (albumItem && selectedItemIds.has(albumItem.id)) {
    const nextAlbum = albumItem.previewAfter === "—" ? "" : albumItem.previewAfter;
    patch.album = nextAlbum;
    diffs.push({
      field: "album",
      label: "Álbum",
      before: albumItem.previewBefore,
      after: albumItem.previewAfter,
    });
  }

  return { diffs, patch };
}
