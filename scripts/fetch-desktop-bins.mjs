#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const manifestPath = path.join(__dirname, "desktop-bins-manifest.json");
const outDir = path.join(repoRoot, "apps", "desktop", "src-tauri", "resources", "bin");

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

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

async function main() {
  const { target, dryRun } = parseArgs(process.argv.slice(2));
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const entries = manifest.targets?.[target];
  if (!Array.isArray(entries)) {
    console.error(`Unknown target triple in manifest: ${target}`);
    process.exit(1);
  }

  console.log(`Udeck desktop binary manifest (target=${target}, dryRun=${dryRun}):`);
  if (!dryRun) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  for (const item of entries) {
    const dest = path.join(outDir, item.filename);
    if (dryRun) {
      console.log(`  - ${item.name} (${item.license}) -> ${path.relative(repoRoot, dest)}`);
      continue;
    }
    const resp = await fetch(item.url);
    if (!resp.ok) {
      throw new Error(`Failed downloading ${item.name} (${resp.status}) from ${item.url}`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    fs.writeFileSync(dest, buf);
    if (item.sha256) {
      const actual = sha256File(dest);
      if (actual.toLowerCase() !== item.sha256.toLowerCase()) {
        fs.unlinkSync(dest);
        throw new Error(`SHA-256 mismatch for ${item.name}: expected ${item.sha256}, got ${actual}`);
      }
    }
    if (item.executable && process.platform !== "win32") {
      fs.chmodSync(dest, 0o755);
    }
    const sizeMb = (buf.byteLength / (1024 * 1024)).toFixed(2);
    console.log(`  + ${item.filename} (${sizeMb} MB, ${item.license})`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
