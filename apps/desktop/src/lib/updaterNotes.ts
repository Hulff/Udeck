import bundledChangelog from "../data/changelog.json";

declare const __UDECK_APP_VERSION__: string | undefined;

export function getInstalledAppVersionFallback(): string {
  if (typeof __UDECK_APP_VERSION__ === "string" && __UDECK_APP_VERSION__.trim()) {
    return __UDECK_APP_VERSION__.trim();
  }
  return "4.10.0";
}

export interface ReleaseNoteEntry {
  version: string;
  date: string | null;
  notes: string;
  isPrerelease?: boolean;
}

export interface AvailableAppUpdate {
  version: string;
  currentVersion: string;
  date: string | null;
  notes: string;
  isPrerelease: boolean;
  installMode: "tauri_updater" | "android_apk" | "external_release" | string;
  downloadUrl: string | null;
  sha256: string | null;
  releasePageUrl: string;
}

export interface AppUpdateSettings {
  currentVersion: string;
  includePrereleases: boolean;
  lastCheckedAt: number | null;
  shouldAutoCheck: boolean;
  cachedReleases: ReleaseNoteEntry[];
  platformInstallMode: string;
}

export interface AppUpdateCheckResult {
  currentVersion: string;
  channel: string;
  update: AvailableAppUpdate | null;
  checkedAt: number;
  cachedReleases: ReleaseNoteEntry[];
  error: string | null;
}

export interface AppUpdateProgress {
  stage: string;
  downloaded: number;
  total: number | null;
  percent: number | null;
}

export interface AppUpdateInstallResult {
  status: string;
  message: string;
  releasePageUrl: string;
}

export interface ParsedNoteBlock {
  kind: "heading" | "bullet" | "paragraph";
  text: string;
}

function normalizeVersion(raw: string): string {
  return String(raw ?? "").trim().replace(/^[vV]+/, "");
}

function compareSemverDesc(a: string, b: string): number {
  const parse = (v: string) => {
    const cleaned = normalizeVersion(v).split("+")[0];
    const [core, pre] = cleaned.split("-", 2);
    const parts = core.split(".").map((n) => Number.parseInt(n, 10) || 0);
    return {
      major: parts[0] ?? 0,
      minor: parts[1] ?? 0,
      patch: parts[2] ?? 0,
      pre: pre ? pre.trim() : null,
    };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pb.major !== pa.major) return pb.major - pa.major;
  if (pb.minor !== pa.minor) return pb.minor - pa.minor;
  if (pb.patch !== pa.patch) return pb.patch - pa.patch;
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === null) return -1;
  if (pb.pre === null) return 1;
  return pb.pre.localeCompare(pa.pre);
}

/**
 * Parses release notes into plain-text React blocks without interpreting HTML.
 * Any HTML/script tags stay literal escaped text inside React nodes.
 */
export function parseSafeReleaseNotes(markdown: string): ParsedNoteBlock[] {
  const lines = String(markdown ?? "").split(/\r?\n/);
  const blocks: ParsedNoteBlock[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (/^#{1,6}\s+/.test(trimmed)) {
      blocks.push({
        kind: "heading",
        text: trimmed.replace(/^#{1,6}\s+/, "").replace(/\*\*/g, ""),
      });
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      blocks.push({
        kind: "bullet",
        text: trimmed.replace(/^[-*+]\s+/, "").replace(/\*\*/g, ""),
      });
      continue;
    }

    blocks.push({
      kind: "paragraph",
      text: trimmed.replace(/\*\*/g, ""),
    });
  }

  return blocks;
}

export function mergeOfflineReleaseNotes(
  cached: ReleaseNoteEntry[] = [],
): ReleaseNoteEntry[] {
  const byVersion = new Map<string, ReleaseNoteEntry>();

  const bundled = Array.isArray(bundledChangelog)
    ? (bundledChangelog as ReleaseNoteEntry[])
    : [];

  for (const entry of bundled) {
    const key = normalizeVersion(entry.version);
    if (!key) continue;
    byVersion.set(key, {
      version: key,
      date: entry.date ?? null,
      notes: String(entry.notes ?? ""),
      isPrerelease: Boolean(entry.isPrerelease),
    });
  }

  for (const entry of cached) {
    const key = normalizeVersion(entry.version);
    if (!key) continue;
    byVersion.set(key, {
      version: key,
      date: entry.date ?? null,
      notes: String(entry.notes ?? ""),
      isPrerelease: Boolean(entry.isPrerelease),
    });
  }

  return Array.from(byVersion.values())
    .sort((a, b) => compareSemverDesc(a.version, b.version))
    .slice(0, 20);
}

export function formatUpdateDate(date: string | null): string | null {
  if (!date) return null;
  const trimmed = date.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return trimmed;
  return `${match[3]}/${match[2]}/${match[1]}`;
}
