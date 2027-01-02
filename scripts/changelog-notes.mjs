import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Normalizes a version string by stripping an optional leading "v".
 */
export function normalizeVersion(raw) {
  return String(raw ?? "").trim().replace(/^v/i, "");
}

/**
 * Parses `## [X.Y.Z] - YYYY-MM-DD` entries from CHANGELOG.md.
 */
export function parseChangelogEntries(markdown) {
  const lines = String(markdown ?? "").split(/\r?\n/);
  const entries = [];
  let current = null;

  for (const line of lines) {
    const match = line.match(/^##\s+\[([^\]]+)\](?:\s*-\s*(\d{4}-\d{2}-\d{2}))?\s*$/);
    if (match) {
      if (current) {
        current.notes = current.lines.join("\n").trim();
        delete current.lines;
        entries.push(current);
      }
      current = {
        version: normalizeVersion(match[1]),
        date: match[2] ?? null,
        lines: [],
      };
      continue;
    }
    if (current) {
      current.lines.push(line);
    }
  }

  if (current) {
    current.notes = current.lines.join("\n").trim();
    delete current.lines;
    entries.push(current);
  }

  return entries;
}

/**
 * Extracts release notes for a specific version from CHANGELOG.md.
 * Throws if the version is missing or has empty notes.
 */
export function extractReleaseNotes(markdown, version) {
  const target = normalizeVersion(version);
  if (!target) {
    throw new Error("Versão não informada.");
  }
  const entries = parseChangelogEntries(markdown);
  const found = entries.find((entry) => entry.version === target);
  if (!found || !found.notes) {
    throw new Error(`Entrada de release ausente ou vazia no CHANGELOG.md para a versão ${target}.`);
  }
  return found.notes;
}

/**
 * Builds the `latest-android.json` manifest published with each release.
 */
export function buildAndroidUpdateManifest({ version, date = null, notes, apkUrl, sha256 }) {
  const cleanVersion = normalizeVersion(version);
  const cleanSha = String(sha256 ?? "").trim().toLowerCase();
  if (!cleanVersion) throw new Error("Versão inválida para manifest Android.");
  if (!String(notes ?? "").trim()) throw new Error("Notas obrigatórias para manifest Android.");
  if (!String(apkUrl ?? "").trim()) throw new Error("URL do APK obrigatória para manifest Android.");
  if (!/^[a-f0-9]{64}$/.test(cleanSha)) {
    throw new Error("SHA-256 inválido para manifest Android.");
  }
  return {
    version: cleanVersion,
    pub_date: date ?? new Date().toISOString(),
    notes: String(notes).trim(),
    url: String(apkUrl).trim(),
    sha256: cleanSha,
  };
}

function getArgValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return null;
  return args[idx + 1];
}

function runCli(argv) {
  const changelogPath = getArgValue(argv, "--changelog") ?? path.resolve(process.cwd(), "CHANGELOG.md");
  const markdown = fs.readFileSync(changelogPath, "utf8");

  const exportJsonPath = getArgValue(argv, "--export-json");
  if (exportJsonPath) {
    const entries = parseChangelogEntries(markdown);
    fs.mkdirSync(path.dirname(exportJsonPath), { recursive: true });
    fs.writeFileSync(exportJsonPath, JSON.stringify(entries, null, 2) + "\n", "utf8");
    return;
  }

  const version = getArgValue(argv, "--version");
  const outPath = getArgValue(argv, "--out");
  const isAndroidManifest = argv.includes("--android-manifest");

  if (!version) {
    throw new Error("Informe --version <X.Y.Z> ou --export-json <arquivo>.");
  }

  const entries = parseChangelogEntries(markdown);
  const cleanVersion = normalizeVersion(version);
  const entry = entries.find((item) => item.version === cleanVersion);
  const notes = extractReleaseNotes(markdown, cleanVersion);

  if (isAndroidManifest) {
    const apkUrl = getArgValue(argv, "--apk-url");
    const sha256 = getArgValue(argv, "--sha256");
    const manifest = buildAndroidUpdateManifest({
      version: cleanVersion,
      date: entry?.date ? `${entry.date}T00:00:00Z` : null,
      notes,
      apkUrl,
      sha256,
    });
    const payload = JSON.stringify(manifest, null, 2) + "\n";
    if (outPath) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, payload, "utf8");
    } else {
      process.stdout.write(payload);
    }
    return;
  }

  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, notes + "\n", "utf8");
  } else {
    process.stdout.write(notes + "\n");
  }
}

const isDirectRun =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  try {
    runCli(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
