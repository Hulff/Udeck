import type { Track } from "@udeck/contracts";
import { stripTopicSuffix } from "./libraryViews";

export type RemovableKind = "artist" | "audio" | "lyric" | "quotes" | "dash" | "feat";

export interface TextSpan {
  start: number;
  end: number;
}

export interface TitleRemovable {
  id: string;
  kind: RemovableKind;
  label: string;
  matchedText: string;
  start: number;
  end: number;
  spans: TextSpan[];
  defaultSelected: boolean;
}

export interface NormalizableTrackEntry {
  track: Track;
  removables: TitleRemovable[];
  defaultSelectedIds: string[];
  defaultPreviewTitle: string;
}

export const REMOVABLE_KIND_META: Record<
  RemovableKind,
  { label: string; requiresApproval: boolean }
> = {
  artist: { label: "Artista no título", requiresApproval: false },
  audio: { label: "Áudio / Vídeo", requiresApproval: false },
  lyric: { label: "Letra / Lyric", requiresApproval: false },
  quotes: { label: "Aspas", requiresApproval: false },
  dash: { label: "Traços extras", requiresApproval: false },
  feat: { label: "Participação (feat)", requiresApproval: true },
};

const LYRIC_MARKERS = [
  "official lyric video",
  "lyric video",
  "lyrics video",
  "official lyric",
  "with lyrics",
  "letra oficial",
  "com letra",
  "lyrics",
  "lyric",
  "letra",
  "legendado",
  "traducao",
  "subtitled",
];

const AUDIO_MARKERS = [
  "official music video",
  "official video",
  "video oficial",
  "clipe oficial",
  "music video",
  "official audio",
  "audio oficial",
  "official visualizer",
  "visualizer",
  "vizualizer",
  "hq audio",
  "hd audio",
  "full audio",
  "explicit audio",
  "clean audio",
];

function foldForMatch(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

function foldWithMap(text: string): { folded: string; map: number[] } {
  let folded = "";
  const map: number[] = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const charLen = cp > 0xffff ? 2 : 1;
    const ch = text.slice(i, i + charLen);
    const stripped = ch
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase();
    for (let j = 0; j < stripped.length; j += 1) {
      folded += stripped[j];
      map.push(i);
    }
    i += charLen;
  }
  return { folded, map };
}

function overlapsAny(start: number, end: number, claimed: TextSpan[]): boolean {
  return claimed.some((span) => start < span.end && end > span.start);
}

function hasAlnum(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

function classifyBracketInner(rawInner: string): RemovableKind | null {
  const folded = foldForMatch(rawInner).replace(/\s+/g, " ").trim();
  if (!folded) return null;

  if (
    /^(?:feat\.?|ft\.?|featuring|part\.?|participacao|prod\.?)(?:\s|$)/i.test(
      folded,
    )
  ) {
    return "feat";
  }

  for (const marker of LYRIC_MARKERS) {
    if (folded.includes(marker)) {
      return "lyric";
    }
  }

  if (folded === "audio") {
    return "audio";
  }
  for (const marker of AUDIO_MARKERS) {
    if (folded.includes(marker)) {
      return "audio";
    }
  }

  return null;
}

function findArtistSpan(
  title: string,
  artistRaw: string,
  claimed: TextSpan[],
): TextSpan | null {
  const artistClean = stripTopicSuffix(artistRaw.trim());
  if (!artistClean) return null;

  const foldedArtist = foldForMatch(artistClean).replace(/\s+/g, " ").trim();
  if (!foldedArtist) return null;

  const { folded, map } = foldWithMap(title);
  const sepChars = new Set(["-", "–", "—", ":", "|"]);

  // 1. Prefix: "<artist> <sep> ..."
  if (folded.startsWith(foldedArtist)) {
    let afterIdx = foldedArtist.length;
    while (afterIdx < folded.length && /\s/.test(folded[afterIdx])) {
      afterIdx += 1;
    }
    if (afterIdx < folded.length && sepChars.has(folded[afterIdx])) {
      afterIdx += 1;
      while (afterIdx < folded.length && /\s/.test(folded[afterIdx])) {
        afterIdx += 1;
      }
      const endOrig = afterIdx < map.length ? map[afterIdx] : title.length;
      const remainder = title.slice(endOrig);
      if (hasAlnum(remainder) && !overlapsAny(0, endOrig, claimed)) {
        return { start: 0, end: endOrig };
      }
    }
  }

  // 2. Suffix: "... <sep> <artist>"
  if (folded.endsWith(foldedArtist)) {
    const artistStartFold = folded.length - foldedArtist.length;
    let beforeIdx = artistStartFold - 1;
    while (beforeIdx >= 0 && /\s/.test(folded[beforeIdx])) {
      beforeIdx -= 1;
    }
    if (beforeIdx >= 0 && sepChars.has(folded[beforeIdx])) {
      beforeIdx -= 1;
      while (beforeIdx >= 0 && /\s/.test(folded[beforeIdx])) {
        beforeIdx -= 1;
      }
      const startOrig =
        beforeIdx + 1 < map.length ? map[beforeIdx + 1] : map[artistStartFold];
      const remainder = title.slice(0, startOrig);
      if (hasAlnum(remainder) && !overlapsAny(startOrig, title.length, claimed)) {
        return { start: startOrig, end: title.length };
      }
    }
  }

  return null;
}

export function analyzeTrackTitle(
  track: Pick<Track, "id" | "title" | "artist" | "album_artist" | "albumArtist">,
): TitleRemovable[] {
  const title = track.title || "";
  if (!title.trim()) return [];

  const removables: TitleRemovable[] = [];
  const claimed: TextSpan[] = [];
  let seq = 0;

  const pushRemovable = (
    kind: RemovableKind,
    matchedText: string,
    spans: TextSpan[],
  ) => {
    if (spans.length === 0) return;
    const start = Math.min(...spans.map((s) => s.start));
    const end = Math.max(...spans.map((s) => s.end));
    const meta = REMOVABLE_KIND_META[kind];
    seq += 1;
    removables.push({
      id: `${track.id}:${kind}:${seq}`,
      kind,
      label: meta.label,
      matchedText,
      start,
      end,
      spans,
      defaultSelected: !meta.requiresApproval,
    });
  };

  // 1. Artist in title
  const artistCandidates = [
    track.artist || "",
    track.albumArtist || track.album_artist || "",
  ].filter(Boolean);
  for (const candidate of artistCandidates) {
    const artistSpan = findArtistSpan(title, candidate, claimed);
    if (artistSpan) {
      claimed.push(artistSpan);
      pushRemovable(
        "artist",
        title.slice(artistSpan.start, artistSpan.end).trim(),
        [artistSpan],
      );
      break;
    }
  }

  // 2. Bracketed audio, lyric, and feat markers
  const bracketRe = /[\(\[\{]([^\)\]\}]*)[\)\]\}]/g;
  for (const match of title.matchAll(bracketRe)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (overlapsAny(start, end, claimed)) continue;
    const kind = classifyBracketInner(match[1] ?? "");
    if (!kind) continue;
    claimed.push({ start, end });
    pushRemovable(kind, match[0], [{ start, end }]);
  }

  // 3. Unbracketed trailing audio/lyric after separator (-, –, —, |)
  const trailingNoiseRe =
    /\s*[-–—|]\s*((?:official\s+)?(?:music\s+video|audio|lyric(?:\s+video)?|lyrics|clipe\s+oficial|v[ií]deo\s+oficial|[aá]udio\s+oficial|letra(?:\s+oficial)?))\s*$/i;
  const trailingMatch = trailingNoiseRe.exec(title);
  if (trailingMatch && trailingMatch.index !== undefined) {
    const start = trailingMatch.index;
    const end = start + trailingMatch[0].length;
    if (!overlapsAny(start, end, claimed)) {
      const kind = classifyBracketInner(trailingMatch[1] ?? "") ?? "audio";
      claimed.push({ start, end });
      pushRemovable(kind, trailingMatch[0].trim(), [{ start, end }]);
    }
  }

  // 4. Unbracketed feat (stops before brackets, pipe, or claimed spans)
  const unbracketedFeatRe =
    /(?:^|\s)((?:feat\.?|ft\.?|featuring|part\.?|participa[cç][aã]o|prod\.?\s*(?:by)?)\s+[^(\[{|\n]+)/gi;
  for (const match of title.matchAll(unbracketedFeatRe)) {
    const fullStart = match.index ?? 0;
    const leadingWsLen = match[0].length - match[1].length;
    const start = fullStart + leadingWsLen;
    let end = fullStart + match[0].length;

    // Trim at earliest overlapping claimed span if any
    for (const span of claimed) {
      if (span.start > start && span.start < end) {
        end = span.start;
      }
    }
    while (end > start && /\s/.test(title[end - 1])) {
      end -= 1;
    }
    if (end <= start || overlapsAny(start, end, claimed)) continue;
    const matched = title.slice(start, end).trim();
    if (!hasAlnum(matched)) continue;
    claimed.push({ start, end });
    pushRemovable("feat", matched, [{ start, end }]);
  }

  // 5. Quotes (" “ ” « »)
  const quoteSpans: TextSpan[] = [];
  for (let i = 0; i < title.length; i += 1) {
    if ('"“”«»'.includes(title[i])) {
      quoteSpans.push({ start: i, end: i + 1 });
    }
  }
  if (quoteSpans.length > 0) {
    pushRemovable("quotes", '""', quoteSpans);
  }

  // 6. Stray dashes / pipes outside claimed spans
  const dashSpans: TextSpan[] = [];
  const dashPatterns = [
    /^\s*[-–—|]+\s*/g,
    /\s*[-–—|]+\s*$/g,
    /\s*[-–—]{2,}\s*/g,
    /\s*\|\s*/g,
  ];
  for (const pattern of dashPatterns) {
    for (const match of title.matchAll(pattern)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (end <= start) continue;
      if (overlapsAny(start, end, claimed) || overlapsAny(start, end, dashSpans)) {
        continue;
      }
      dashSpans.push({ start, end });
    }
  }
  if (dashSpans.length > 0) {
    dashSpans.sort((a, b) => a.start - b.start);
    const preview = dashSpans
      .map((s) => title.slice(s.start, s.end).trim())
      .filter(Boolean)
      .join(" ");
    pushRemovable("dash", preview || "-", dashSpans);
  }

  return removables.sort((a, b) => a.start - b.start);
}

function mergeSpans(spans: TextSpan[]): TextSpan[] {
  if (spans.length === 0) return [];
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: TextSpan[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr.start <= prev.end) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

export function applySelectedRemovables(
  originalTitle: string,
  removables: TitleRemovable[],
  selectedIds: ReadonlySet<string>,
): string {
  const active = removables.filter((r) => selectedIds.has(r.id));
  if (active.length === 0) {
    return originalTitle.trim();
  }

  const allSpans = mergeSpans(active.flatMap((r) => r.spans));
  let result = "";
  let cursor = 0;
  for (const span of allSpans) {
    if (span.start > cursor) {
      result += originalTitle.slice(cursor, span.start);
    }
    result += " ";
    cursor = Math.max(cursor, span.end);
  }
  if (cursor < originalTitle.length) {
    result += originalTitle.slice(cursor);
  }

  result = result
    .replace(/\(\s*\)|\[\s*\]|\{\s*\}/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-–—|:\s]+|[-–—|:\s]+$/g, "")
    .trim();

  return result || originalTitle.trim();
}

export function findNormalizableTracks(tracks: Track[]): NormalizableTrackEntry[] {
  const entries: NormalizableTrackEntry[] = [];
  for (const track of tracks) {
    const removables = analyzeTrackTitle(track);
    if (removables.length === 0) continue;
    const defaultSelectedIds = removables
      .filter((r) => r.defaultSelected)
      .map((r) => r.id);
    const defaultPreviewTitle = applySelectedRemovables(
      track.title,
      removables,
      new Set(defaultSelectedIds),
    );
    entries.push({
      track,
      removables,
      defaultSelectedIds,
      defaultPreviewTitle,
    });
  }
  return entries;
}
