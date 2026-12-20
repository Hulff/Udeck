#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyBinaryFile } from "./verify-desktop-bins.mjs";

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

async function resolveDownloadUrl(item) {
  if (item.url) {
    return { url: item.url, label: item.url };
  }
  if (item.githubRelease) {
    const { repo, assetRegex, tag } = item.githubRelease;
    const apiUrl = tag
      ? `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`
      : `https://api.github.com/repos/${repo}/releases/latest`;
    const resp = await fetch(apiUrl, { headers: buildGithubHeaders() });
    if (!resp.ok) {
      throw new Error(`GitHub release lookup failed (${resp.status}) for ${repo}`);
    }
    const release = await resp.json();
    const re = new RegExp(assetRegex);
    const asset = (release.assets ?? []).find((a) => re.test(a.name));
    if (!asset) {
      throw new Error(
        `No asset matching ${assetRegex} in ${repo}@${release.tag_name ?? "latest"}`,
      );
    }
    return { url: asset.browser_download_url, label: `${repo}@${release.tag_name}/${asset.name}` };
  }
  throw new Error(`Binary ${item.name} has neither url nor githubRelease`);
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

  const outDir = path.join(baseOutDir, targetCfg.platformDir);
  console.log(`Udeck desktop binary manifest (target=${target}, dir=${targetCfg.platformDir}, dryRun=${dryRun}):`);
  if (!dryRun) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  for (const item of targetCfg.binaries) {
    const dest = path.join(outDir, item.filename);
    if (dryRun) {
      const source = item.url ?? `${item.githubRelease?.repo}:${item.githubRelease?.assetRegex}`;
      console.log(`  - ${item.name} (${item.license}) [${source}] -> ${path.relative(repoRoot, dest)}`);
      continue;
    }

    const { url, label } = await resolveDownloadUrl(item);
    const buf = await downloadToBuffer(url, item.name);

    if (item.archiveExtract) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `udeck-bin-${item.name}-`));
      try {
        const archiveName = path.basename(new URL(url).pathname) || `${item.name}.archive`;
        const archivePath = path.join(tmpDir, archiveName);
        const extractDir = path.join(tmpDir, "extracted");
        fs.mkdirSync(extractDir, { recursive: true });
        fs.writeFileSync(archivePath, buf);
        execFileSync("tar", ["-xf", archivePath, "-C", extractDir], { stdio: "inherit" });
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
      sha256: item.sha256 ?? null,
    });

    const sizeMb = (fs.statSync(dest).size / (1024 * 1024)).toFixed(2);
    console.log(`  + ${item.filename} (${sizeMb} MB, ${item.license}) <- ${label}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
