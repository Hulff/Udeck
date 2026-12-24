/**
 * Pure title noise, `//` separator, leading track number, and capitalization rules
 * for single-track normalization.
 */

export const NOISE_TERMS = new Set<string>([
  "official",
  "oficial",
  "officiel",
  "audio",
  "video",
  "clipe",
  "clip",
  "music",
  "lyric",
  "lyrics",
  "letra",
  "visualizer",
  "vizualizer",
  "mv",
  "4k",
  "hd",
  "hq",
  "full",
  "explicit",
  "clean",
  "legendado",
  "traducao",
  "subtitled",
  "com",
  "with",
  "de",
  "version",
  "versao",
]);

const PROTECTED_TERMS = new Set<string>([
  "remaster",
  "remastered",
  "bonus",
  "acoustic",
  "acustico",
  "remix",
  "live",
  "ao",
  "vivo",
  "demo",
  "instrumental",
]);

const LOWER_PORTUGUESE_WORDS = new Set<string>([
  "de",
  "da",
  "do",
  "das",
  "dos",
  "e",
  "em",
  "na",
  "no",
  "nas",
  "nos",
  "a",
  "o",
  "as",
  "os",
  "para",
  "por",
  "com",
  "of",
  "the",
  "and",
  "in",
  "on",
  "at",
  "to",
  "for",
  "feat",
  "ft",
]);

export function foldText(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

function tokenizeFoldedWords(text: string): string[] {
  return foldText(text)
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

export function isPureNoiseExpression(text: string): boolean {
  const tokens = tokenizeFoldedWords(text);
  if (tokens.length === 0) return false;
  if (tokens.some((t) => PROTECTED_TERMS.has(t))) return false;
  return tokens.every((t) => NOISE_TERMS.has(t));
}

export function hasProtectedTerm(text: string): boolean {
  const tokens = tokenizeFoldedWords(text);
  return tokens.some((t) => PROTECTED_TERMS.has(t));
}

export interface LeadingTrackNumberMatch {
  trackNumber: number;
  strippedTitle: string;
  matchedPrefix: string;
}

/**
 * Extracts a leading track number ONLY when followed by an explicit separator
 * (e.g. "01 - Title", "01. Title", "01) Title").
 * Never matches plain numbers like "20 Ligações" or "1984".
 */
export function extractLeadingTrackNumber(title: string): LeadingTrackNumberMatch | null {
  const match = /^\s*(\d{1,3})\s*(?:\.\s+|\)\s+|[-–—]\s+)(.+)$/.exec(title);
  if (!match) return null;
  const num = Number.parseInt(match[1], 10);
  const rest = match[2].trim();
  if (!Number.isInteger(num) || num <= 0 || !rest) return null;
  return {
    trackNumber: num,
    strippedTitle: rest,
    matchedPrefix: title.slice(0, title.length - match[2].length).trim(),
  };
}

export interface DoubleSlashSplit {
  before: string;
  after: string;
  isPureNoise: boolean;
}

export function inspectDoubleSlash(title: string): DoubleSlashSplit | null {
  const idx = title.indexOf("//");
  if (idx < 0) return null;
  const before = title.slice(0, idx).trim();
  const after = title.slice(idx + 2).trim();
  if (!before || !after) return null;
  return {
    before,
    after,
    isPureNoise: isPureNoiseExpression(after),
  };
}

/**
 * Removes noise terms in any order/case/accent:
 * - Bracketed expressions `(...)`, `[...]`, `{...}` whose inner tokens are all noise terms
 * - Adjacent outside+inside trailing noise combinations like `Official (Audio)` or `(Audio) Official`
 * - Trailing unbracketed compound noise expressions (2+ noise words) or separator-prefixed noise (` - 4K`, ` - MV`)
 * Never removes standalone single words like `"Audio"` or `"Oficial"`, and never removes Remaster / Bonus Track.
 */
export function stripFlexibleNoiseTerms(title: string): { cleaned: string; removed: string[] } {
  let current = title;
  const removed: string[] = [];

  // 1. Remove trailing adjacent noise-word + bracketed-noise combinations (e.g. "Song Official (Audio)")
  let adjacentChanged = true;
  while (adjacentChanged) {
    adjacentChanged = false;
    const adjBefore = /\s+([^\s\(\[\{]+)\s+([\(\[\{])([^\)\]\}]*)([\)\]\}])\s*$/i.exec(current);
    if (adjBefore && isPureNoiseExpression(adjBefore[1]) && isPureNoiseExpression(adjBefore[3])) {
      const head = current.slice(0, adjBefore.index).trim();
      if (head.length > 0) {
        removed.push(adjBefore[0].trim());
        current = head;
        adjacentChanged = true;
        continue;
      }
    }
    const adjAfter = /\s+([\(\[\{])([^\)\]\}]*)([\)\]\}])\s+([^\s\(\[\{]+)\s*$/i.exec(current);
    if (adjAfter && isPureNoiseExpression(adjAfter[2]) && isPureNoiseExpression(adjAfter[4])) {
      const head = current.slice(0, adjAfter.index).trim();
      if (head.length > 0) {
        removed.push(adjAfter[0].trim());
        current = head;
        adjacentChanged = true;
      }
    }
  }

  // 2. Remove any bracketed group whose inner tokens are pure noise
  const bracketRe = /\s*([\(\[\{])([^\)\]\}]*)([\)\]\}])/g;
  current = current.replace(bracketRe, (full, _open, inner: string) => {
    if (isPureNoiseExpression(inner)) {
      removed.push(full.trim());
      return " ";
    }
    return full;
  });

  current = current.replace(/\s{2,}/g, " ").trim();

  // 2. Iteratively strip trailing separator-prefixed noise (e.g. "Song - 4K", "Song - MV", "Song - Official Audio")
  // or trailing unbracketed compound noise (2+ noise words, e.g. "Song Official Audio", "Song Clip Officiel")
  let changed = true;
  while (changed) {
    changed = false;

    const sepMatch = /\s*[-–—|]\s*([^-–—|]+)\s*$/.exec(current);
    if (sepMatch && isPureNoiseExpression(sepMatch[1])) {
      const candidate = current.slice(0, sepMatch.index).trim();
      if (candidate.length > 0) {
        removed.push(sepMatch[0].trim());
        current = candidate;
        changed = true;
        continue;
      }
    }

    // Trailing unbracketed compound noise (at least 2 noise tokens, so single-word titles like "Audio" are safe)
    const words = current.split(/\s+/).filter(Boolean);
    if (words.length >= 3) {
      for (let take = Math.min(5, words.length - 1); take >= 2; take -= 1) {
        const tail = words.slice(words.length - take).join(" ");
        if (isPureNoiseExpression(tail)) {
          const head = words.slice(0, words.length - take).join(" ").trim();
          if (head.length > 0) {
            removed.push(tail);
            current = head;
            changed = true;
            break;
          }
        }
      }
    }
  }

  // Clean stray separators left behind
  current = current
    .replace(/^\s*[-–—|]+\s*/g, "")
    .replace(/\s*[-–—|]+\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  return { cleaned: current, removed };
}

function isSlashAcronym(word: string): boolean {
  return /^[A-Z0-9]{1,4}(?:\/[A-Z0-9]{1,4})+$/.test(word);
}

export function needsCaseNormalization(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  // Preserve acronyms like "AC/DC"
  if (trimmed.split(/\s+/).every((w) => isSlashAcronym(w))) return false;

  const letters = trimmed.replace(/[^\p{L}]/gu, "");
  if (letters.length < 4) return false;

  const isAllUpper = letters === letters.toLocaleUpperCase("pt-BR");
  const isAllLower = letters === letters.toLocaleLowerCase("pt-BR");
  return isAllUpper || isAllLower;
}

export function toSmartTitleCase(text: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words
    .map((word, index) => {
      if (isSlashAcronym(word)) return word;
      const lower = word.toLocaleLowerCase("pt-BR");
      if (index > 0 && index < words.length - 1 && LOWER_PORTUGUESE_WORDS.has(lower)) {
        return lower;
      }
      return lower.replace(/^([\p{P}\p{S}]*)(\p{L})/u, (_m, prefix: string, first: string) => {
        return `${prefix}${first.toLocaleUpperCase("pt-BR")}`;
      });
    })
    .join(" ");
}
