#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateManifestItem,
  verifyBinaryFile,
  verifySha256Buffer,
} from "./verify-desktop-bins.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const manifestPath = path.join(__dirname, "desktop-bins-manifest.json");
const baseOutDir = path.join(repoRoot, "apps", "desktop", "src-tauri", "resources", "bin");

function defaultTarget() {
  return process.platform === "win32"
    ? "x86_64-pc-windows-msvc"
    : "x86_64-unknown-linux-gnu";
}

function parseArgs(argv) {
  let target = defaultTarget();
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dry-run") {
      dryRun = true;
    } else if (argv[i] === "--target" && argv[i + 1]) {
      target = argv[++i];
    }
  }
  return { target, dryRun };
}

function buildGithubHeaders() {
  const headers = {
    "User-Agent": "Udeck-Binary-Fetcher",
    Accept: "application/vnd.github+json",
  };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function resolveDownloadUrl(item) {
  validateManifestItem(item);
  if (item.url) {
    return { url: item.url, label: item.url };
  }
  if (item.githubRelease) {
    const { repo, assetRegex, tag } = item.githubRelease;
    const apiUrl = `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`;
    const resp = await fetch(apiUrl, { headers: buildGithubHeaders() });
    if (!resp.ok) {
      throw new Error(`GitHub release lookup failed (${resp.status}) for ${repo}@${tag}`);
    }
    const release = await resp.json();
    const re = new RegExp(assetRegex);
    const asset = (release.assets ?? []).find((a) => re.test(a.name));
    if (!asset) {
      throw new Error(
        `No asset matching ${assetRegex} in ${repo}@${release.tag_name ?? tag}`,
      );
    }
    return { url: asset.browser_download_url, label: `${repo}@${release.tag_name}/${asset.name}` };
  }
  throw new Error(`Binary ${item.name} has neither url nor githubRelease`);
}

export function isUnsafeArchiveEntryPath(entryPath) {
  if (typeof entryPath !== "string" || entryPath.length === 0) {
    return true;
  }
  if (entryPath.includes("\0")) {
    return true;
  }
  const normalized = entryPath.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    return true;
  }
  const segments = normalized.split("/");
  return segments.some((seg) => seg === "..");
}

function isWithinDir(baseDir, candidatePath) {
  const rel = path.relative(baseDir, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function validateZipEntries(archivePath, extractDir) {
  const listOut = execFileSync("unzip", ["-Z", "-1", archivePath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const rawLine of listOut.split(/\r?\n/)) {
    const entry = rawLine.trim();
    if (!entry) continue;
    if (isUnsafeArchiveEntryPath(entry)) {
      throw new Error(`Unsafe archive entry path in ${archivePath}: ${entry}`);
    }
    const resolved = path.resolve(extractDir, entry);
    if (!isWithinDir(extractDir, resolved)) {
      throw new Error(`Archive entry escapes destination directory: ${entry}`);
    }
  }
  const verboseOut = execFileSync("unzip", ["-Z", "-l", archivePath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const rawLine of verboseOut.split(/\r?\n/)) {
    const line = rawLine.trimStart();
    if (/^l[rwxstST-]{9}\s/.test(line)) {
      throw new Error(`Unsafe symlink entry rejected in zip archive ${archivePath}: ${line}`);
    }
  }
}

function validateTarEntries(archivePath, extractDir) {
  const listOut = execFileSync("tar", ["-tf", archivePath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const entries = [];
  for (const rawLine of listOut.split(/\r?\n/)) {
    const entry = rawLine.trim();
    if (!entry) continue;
    if (isUnsafeArchiveEntryPath(entry)) {
      throw new Error(`Unsafe archive entry path in ${archivePath}: ${entry}`);
    }
    const resolved = path.resolve(extractDir, entry);
    if (!isWithinDir(extractDir, resolved)) {
      throw new Error(`Archive entry escapes destination directory: ${entry}`);
    }
    entries.push(entry);
  }

  const verboseOut = execFileSync("tar", ["-tvf", archivePath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const verboseLines = verboseOut
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (let i = 0; i < verboseLines.length; i++) {
    const line = verboseLines[i];
    const typeChar = line[0];
    if (typeChar === "h") {
      throw new Error(`Unsafe link entry rejected in tar archive ${archivePath}: ${line}`);
    }
    if (typeChar === "l") {
      if (verboseLines.length !== entries.length) {
        throw new Error(`Unsafe symlink entry rejected in tar archive ${archivePath}: ${line}`);
      }
      const entry = entries[i];
      const needle = `${entry} -> `;
      const idx = line.indexOf(needle);
      if (idx === -1) {
        throw new Error(`Unsafe symlink entry rejected in tar archive ${archivePath}: ${line}`);
      }
      const target = line.slice(idx + needle.length);
      if (
        !target ||
        target.includes("\0") ||
        target.startsWith("/") ||
        target.startsWith("\\") ||
        /^[a-zA-Z]:/.test(target)
      ) {
        throw new Error(`Unsafe symlink entry rejected in tar archive ${archivePath}: ${line}`);
      }
      const entryDir = path.dirname(path.resolve(extractDir, entry));
      const resolvedTarget = path.resolve(entryDir, target.replace(/\\/g, "/"));
      if (!isWithinDir(extractDir, resolvedTarget)) {
        throw new Error(`Unsafe symlink entry rejected in tar archive ${archivePath}: ${line}`);
      }
    }
  }
}

function assertExtractedTreeSafe(extractDir) {
  const realBase = fs.realpathSync(extractDir);
  const stack = [realBase];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const lstat = fs.lstatSync(full);
      if (lstat.isSymbolicLink()) {
        const realTarget = fs.realpathSync(full);
        if (!isWithinDir(realBase, realTarget)) {
          throw new Error(`Extracted symlink escapes destination directory: ${full} -> ${realTarget}`);
        }
        continue;
      }
      if (!isWithinDir(realBase, fs.realpathSync(full))) {
        throw new Error(`Extracted path escapes destination directory: ${full}`);
      }
      if (lstat.isDirectory()) {
        stack.push(full);
      }
    }
  }
}

export function extractArchiveSafely(archivePath, extractDir) {
  fs.mkdirSync(extractDir, { recursive: true });
  const absExtract = path.resolve(extractDir);
  const lower = archivePath.toLowerCase();
  if (lower.endsWith(".zip") && process.platform !== "win32") {
    validateZipEntries(archivePath, absExtract);
    execFileSync("unzip", ["-q", "-o", archivePath, "-d", absExtract], {
      stdio: ["ignore", "pipe", "pipe"],
    });
  } else {
    validateTarEntries(archivePath, absExtract);
    execFileSync("tar", ["-xf", archivePath, "-C", absExtract], {
      stdio: ["ignore", "pipe", "pipe"],
    });
  }
  assertExtractedTreeSafe(absExtract);
}

function findFileRecursive(dir, filename) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === filename) {
      return full;
    }
    if (entry.isDirectory()) {
      const nested = findFileRecursive(full, filename);
      if (nested) return nested;
    }
  }
  return null;
}

function isSharedLib(name) {
  return name.endsWith(".dll") || name.endsWith(".so") || name.includes(".so.");
}

async function downloadToBuffer(url, name) {
  const resp = await fetch(url, {
    redirect: "follow",
    headers: { "User-Agent": "Udeck-Binary-Fetcher" },
  });
  if (resp.status !== 200) {
    throw new Error(`Failed downloading ${name}: HTTP ${resp.status} from ${url}`);
  }
  const ct = (resp.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("text/html")) {
    throw new Error(`Unexpected text/html response for ${name} from ${url}`);
  }
  return Buffer.from(await resp.arrayBuffer());
}

async function main() {
  const { target, dryRun } = parseArgs(process.argv.slice(2));
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const targetCfg = manifest.targets?.[target];
  if (!targetCfg || !Array.isArray(targetCfg.binaries)) {
    console.error(`Unknown target triple in manifest: ${target}`);
    process.exit(1);
  }

  for (const item of targetCfg.binaries) {
    validateManifestItem(item, target);
  }

  const outDir = path.join(baseOutDir, targetCfg.platformDir);
  console.log(`Udeck desktop binary manifest (target=${target}, dir=${targetCfg.platformDir}, dryRun=${dryRun}):`);
  if (!dryRun) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  for (const item of targetCfg.binaries) {
    const dest = path.join(outDir, item.filename);
    if (dryRun) {
      const source = item.url ?? `${item.githubRelease?.repo}@${item.githubRelease?.tag}:${item.githubRelease?.assetRegex}`;
      console.log(`  - ${item.name} (${item.license}) [${source}] sha256=${item.sha256} -> ${path.relative(repoRoot, dest)}`);
      continue;
    }

    const { url, label } = await resolveDownloadUrl(item);
    const buf = await downloadToBuffer(url, item.name);

    // Verify SHA-256 of the downloaded bytes BEFORE extracting or installing.
    verifySha256Buffer(buf, item.sha256, `${item.name} (${label})`);

    if (item.archiveExtract) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `udeck-bin-${item.name}-`));
      try {
        const archiveName = path.basename(new URL(url).pathname) || `${item.name}.archive`;
        const archivePath = path.join(tmpDir, archiveName);
        const extractDir = path.join(tmpDir, "extracted");
        fs.writeFileSync(archivePath, buf);
        extractArchiveSafely(archivePath, extractDir);
        const found = findFileRecursive(extractDir, item.archiveExtract);
        if (!found) {
          throw new Error(`Could not find ${item.archiveExtract} inside archive ${label}`);
        }
        fs.copyFileSync(found, dest);
        if (item.copySiblingLibs) {
          const siblingDir = path.dirname(found);
          for (const sibling of fs.readdirSync(siblingDir)) {
            if (isSharedLib(sibling)) {
              fs.copyFileSync(path.join(siblingDir, sibling), path.join(outDir, sibling));
            }
          }
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    } else {
      fs.writeFileSync(dest, buf);
    }

    if (item.executable && process.platform !== "win32") {
      fs.chmodSync(dest, 0o755);
    }

    verifyBinaryFile(dest, {
      target,
      minBytes: item.minBytes ?? 102400,
      sha256: item.archiveExtract ? null : item.sha256,
    });

    const sizeMb = (fs.statSync(dest).size / (1024 * 1024)).toFixed(2);
    console.log(`  + ${item.filename} (${sizeMb} MB, ${item.license}) <- ${label}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
