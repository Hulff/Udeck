#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const manifestPath = path.join(__dirname, "desktop-bins-manifest.json");
const baseOutDir = path.join(repoRoot, "apps", "desktop", "src-tauri", "resources", "bin");

function defaultTarget() {
  return process.platform === "win32"
    ? "x86_64-pc-windows-msvc"
    : "x86_64-unknown-linux-gnu";
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

export function verifyBinaryFile(filePath, { target, minBytes = 102400, sha256 = null }) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing binary: ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    throw new Error(`Not a regular file: ${filePath}`);
  }
  if (stat.size < minBytes) {
    throw new Error(
      `Binary too small (${stat.size} bytes < ${minBytes} bytes): ${filePath}`,
    );
  }

  const fd = fs.openSync(filePath, "r");
  const header = Buffer.alloc(Math.min(stat.size, 4096));
  try {
    fs.readSync(fd, header, 0, header.length, 0);
  } finally {
    fs.closeSync(fd);
  }

  const headText = header.subarray(0, 64).toString("utf8").trimStart().toLowerCase();
  if (headText.startsWith("<!doctype") || headText.startsWith("<html")) {
    throw new Error(`Binary is an HTML error page instead of executable: ${filePath}`);
  }

  if (target === "x86_64-pc-windows-msvc") {
    if (header.length < 0x40 || header[0] !== 0x4d || header[1] !== 0x5a) {
      throw new Error(
        `Invalid Windows binary (missing MZ header, got 0x${header.subarray(0, 4).toString("hex")}): ${filePath}`,
      );
    }
    const eLfanew = header.readUInt32LE(0x3c);
    if (eLfanew + 6 > header.length) {
      throw new Error(`Invalid PE e_lfanew offset (${eLfanew}) in ${filePath}`);
    }
    if (
      header[eLfanew] !== 0x50 ||
      header[eLfanew + 1] !== 0x45 ||
      header[eLfanew + 2] !== 0x00 ||
      header[eLfanew + 3] !== 0x00
    ) {
      throw new Error(`Invalid PE signature in ${filePath}`);
    }
    const machine = header.readUInt16LE(eLfanew + 4);
    if (machine !== 0x8664) {
      throw new Error(
        `Unsupported Windows COFF machine 0x${machine.toString(16)} (expected 0x8664 x64) in ${filePath}`,
      );
    }
  } else if (target === "x86_64-unknown-linux-gnu") {
    if (
      header.length < 20 ||
      header[0] !== 0x7f ||
      header[1] !== 0x45 ||
      header[2] !== 0x4c ||
      header[3] !== 0x46
    ) {
      throw new Error(
        `Invalid Linux ELF binary (got 0x${header.subarray(0, 4).toString("hex")}): ${filePath}`,
      );
    }
    const eMachine = header.readUInt16LE(18);
    if (eMachine !== 0x003e) {
      throw new Error(
        `Unsupported ELF e_machine 0x${eMachine.toString(16)} (expected 0x003e x86_64) in ${filePath}`,
      );
    }
  }

  if (sha256) {
    const actual = sha256File(filePath);
    if (actual.toLowerCase() !== sha256.toLowerCase()) {
      throw new Error(`SHA-256 mismatch for ${filePath}: expected ${sha256}, got ${actual}`);
    }
  }
}

function runSmokeTest(filePath, item, target) {
  const hostTarget = defaultTarget();
  if (hostTarget !== target) {
    return;
  }
  if (!Array.isArray(item.smokeArgs) || item.smokeArgs.length === 0) {
    return;
  }
  const stdout = execFileSync(filePath, item.smokeArgs, {
    cwd: path.dirname(filePath),
    encoding: "utf8",
    timeout: 15000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (item.smokeExpectedStdout !== undefined) {
    if (stdout.trim() !== item.smokeExpectedStdout) {
      throw new Error(
        `Smoke test stdout mismatch for ${item.filename}: expected ${JSON.stringify(item.smokeExpectedStdout)}, got ${JSON.stringify(stdout.trim())}`,
      );
    }
  }
  if (item.name === "qjs") {
    execFileSync(filePath, ["--help"], {
      cwd: path.dirname(filePath),
      encoding: "utf8",
      timeout: 15000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  }
}

function parseArgs(argv) {
  let target = defaultTarget();
  let skipSmoke = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--target" && argv[i + 1]) {
      target = argv[++i];
    } else if (argv[i] === "--skip-smoke") {
      skipSmoke = true;
    }
  }
  return { target, skipSmoke };
}

function main() {
  const { target, skipSmoke } = parseArgs(process.argv.slice(2));
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const targetCfg = manifest.targets?.[target];
  if (!targetCfg || !Array.isArray(targetCfg.binaries)) {
    console.error(`Unknown target triple in manifest: ${target}`);
    process.exit(1);
  }
  const outDir = path.join(baseOutDir, targetCfg.platformDir);
  for (const item of targetCfg.binaries) {
    const binPath = path.join(outDir, item.filename);
    verifyBinaryFile(binPath, {
      target,
      minBytes: item.minBytes ?? 102400,
      sha256: item.sha256 ?? null,
    });
    if (!skipSmoke) {
      runSmokeTest(binPath, item, target);
    }
    console.log(`  [ok] ${item.filename} (${targetCfg.platformDir})`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}
