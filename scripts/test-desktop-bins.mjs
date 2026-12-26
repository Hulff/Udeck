import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.join(__dirname, "desktop-bins-manifest.json");
const fetchScript = path.join(__dirname, "fetch-desktop-bins.mjs");
const verifyScript = path.join(__dirname, "verify-desktop-bins.mjs");

test("manifest has no null/missing/invalid sha256, no /latest/ URLs, and no unpinned githubRelease", () => {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  for (const [target, cfg] of Object.entries(manifest.targets ?? {})) {
    for (const item of cfg.binaries ?? []) {
      assert.equal(
        typeof item.sha256,
        "string",
        `${target}/${item.name} must have a pinned sha256 string`,
      );
      assert.match(
        item.sha256,
        /^[0-9a-f]{64}$/i,
        `${target}/${item.name} sha256 must be 64 hex chars`,
      );
      if (item.url) {
        assert.doesNotMatch(
          item.url,
          /\/latest\//i,
          `${target}/${item.name} url must not contain /latest/`,
        );
      }
      if (item.githubRelease) {
        assert.equal(
          typeof item.githubRelease.tag,
          "string",
          `${target}/${item.name} githubRelease must pin a tag`,
        );
        assert.ok(
          item.githubRelease.tag.length > 0 && item.githubRelease.tag.toLowerCase() !== "latest",
          `${target}/${item.name} githubRelease tag must not be empty or 'latest'`,
        );
      }
    }
  }
});

test("fetch-desktop-bins rejects manifest with missing sha256", async () => {
  const mod = await import("./verify-desktop-bins.mjs");
  assert.equal(typeof mod.validateManifestItem, "function", "validateManifestItem must be exported");
  assert.throws(
    () =>
      mod.validateManifestItem({
        name: "yt-dlp",
        url: "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp_linux",
        sha256: null,
      }),
    /sha256/i,
  );
  assert.throws(
    () =>
      mod.validateManifestItem({
        name: "yt-dlp",
        url: "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp_linux",
      }),
    /sha256/i,
  );
  assert.throws(
    () =>
      mod.validateManifestItem({
        name: "yt-dlp",
        url: "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp_linux",
        sha256: "not-a-valid-hash",
      }),
    /sha256/i,
  );
});

test("fetch-desktop-bins rejects manifest URL containing /latest/ and unpinned githubRelease", async () => {
  const mod = await import("./verify-desktop-bins.mjs");
  assert.equal(typeof mod.validateManifestItem, "function", "validateManifestItem must be exported");
  const validHash = "a".repeat(64);
  assert.throws(
    () =>
      mod.validateManifestItem({
        name: "yt-dlp",
        url: "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux",
        sha256: validHash,
      }),
    /latest/i,
  );
  assert.throws(
    () =>
      mod.validateManifestItem({
        name: "qjs",
        githubRelease: { repo: "quickjs-ng/quickjs", assetRegex: "^qjs-linux-x86_64$" },
        sha256: validHash,
      }),
    /tag/i,
  );
});

test("verifySha256Buffer accepts matching hash and rejects divergent hash", async () => {
  const mod = await import("./verify-desktop-bins.mjs");
  assert.equal(typeof mod.verifySha256Buffer, "function", "verifySha256Buffer must be exported");
  const payload = Buffer.from("udeck-supply-chain-test");
  const goodHash = crypto.createHash("sha256").update(payload).digest("hex");
  const badHash = "0".repeat(64);
  assert.doesNotThrow(() => mod.verifySha256Buffer(payload, goodHash, "test.bin"));
  assert.throws(() => mod.verifySha256Buffer(payload, badHash, "test.bin"), /mismatch/i);
});

test("extractArchiveSafely rejects tar-slip (../) and absolute paths", async () => {
  const mod = await import("./fetch-desktop-bins.mjs");
  assert.equal(typeof mod.extractArchiveSafely, "function", "extractArchiveSafely must be exported");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "udeck-tarslip-"));
  try {
    const evilTar = path.join(tmpDir, "evil.tar");
    const extractDir = path.join(tmpDir, "out");
    fs.mkdirSync(extractDir, { recursive: true });

    // Build a minimal tar archive with a '../escape.txt' entry via Python tarfile.
    execFileSync(
      "python3",
      [
        "-c",
        `import io, tarfile, sys
with tarfile.open(sys.argv[1], "w") as tf:
    data = b"pwned"
    info = tarfile.TarInfo(name="../escape.txt")
    info.size = len(data)
    tf.addfile(info, io.BytesIO(data))`,
        evilTar,
      ],
      { stdio: "pipe" },
    );

    assert.throws(() => mod.extractArchiveSafely(evilTar, extractDir), /unsafe|traversal|\.\.|escape/i);
    assert.equal(fs.existsSync(path.join(tmpDir, "escape.txt")), false);

    // Symlink escaping extractDir
    const evilLinkTar = path.join(tmpDir, "evil-link.tar");
    execFileSync(
      "python3",
      [
        "-c",
        `import tarfile, sys
with tarfile.open(sys.argv[1], "w") as tf:
    info = tarfile.TarInfo(name="badlink")
    info.type = tarfile.SYMTYPE
    info.linkname = "../../etc/passwd"
    tf.addfile(info)`,
        evilLinkTar,
      ],
      { stdio: "pipe" },
    );
    assert.throws(() => mod.extractArchiveSafely(evilLinkTar, extractDir), /symlink|unsafe|link/i);

    // Absolute symlink
    const absLinkTar = path.join(tmpDir, "abs-link.tar");
    execFileSync(
      "python3",
      [
        "-c",
        `import tarfile, sys
with tarfile.open(sys.argv[1], "w") as tf:
    info = tarfile.TarInfo(name="abslink")
    info.type = tarfile.SYMTYPE
    info.linkname = "/etc/passwd"
    tf.addfile(info)`,
        absLinkTar,
      ],
      { stdio: "pipe" },
    );
    assert.throws(() => mod.extractArchiveSafely(absLinkTar, extractDir), /symlink|unsafe|link/i);

    // Safe internal relative symlink (e.g. llama-server libggml.so -> libggml.so.1)
    const relLinkTar = path.join(tmpDir, "rel-link.tar");
    execFileSync(
      "python3",
      [
        "-c",
        `import io, tarfile, sys
with tarfile.open(sys.argv[1], "w") as tf:
    data = b"ggml-soname"
    f = tarfile.TarInfo(name="llama-b13526/libggml.so.1")
    f.size = len(data)
    tf.addfile(f, io.BytesIO(data))
    link = tarfile.TarInfo(name="llama-b13526/libggml.so")
    link.type = tarfile.SYMTYPE
    link.linkname = "libggml.so.1"
    tf.addfile(link)`,
        relLinkTar,
      ],
      { stdio: "pipe" },
    );
    assert.doesNotThrow(() => mod.extractArchiveSafely(relLinkTar, extractDir));
    assert.equal(
      fs.readFileSync(path.join(extractDir, "llama-b13526", "libggml.so"), "utf8"),
      "ggml-soname",
    );

    // Benign archive extracts cleanly
    const goodTar = path.join(tmpDir, "good.tar");
    execFileSync(
      "python3",
      [
        "-c",
        `import io, tarfile, sys
with tarfile.open(sys.argv[1], "w") as tf:
    data = b"hello"
    info = tarfile.TarInfo(name="sub/ok.txt")
    info.size = len(data)
    tf.addfile(info, io.BytesIO(data))`,
        goodTar,
      ],
      { stdio: "pipe" },
    );
    assert.doesNotThrow(() => mod.extractArchiveSafely(goodTar, extractDir));
    assert.equal(fs.readFileSync(path.join(extractDir, "sub", "ok.txt"), "utf8"), "hello");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("extractArchiveSafely rejects zip-slip (../)", async () => {
  const mod = await import("./fetch-desktop-bins.mjs");
  assert.equal(typeof mod.extractArchiveSafely, "function", "extractArchiveSafely must be exported");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "udeck-zipslip-"));
  try {
    const evilZip = path.join(tmpDir, "evil.zip");
    const extractDir = path.join(tmpDir, "out");
    fs.mkdirSync(extractDir, { recursive: true });

    execFileSync(
      "python3",
      [
        "-c",
        `import zipfile, sys
with zipfile.ZipFile(sys.argv[1], "w") as zf:
    zf.writestr("../escape.txt", "pwned")`,
        evilZip,
      ],
      { stdio: "pipe" },
    );

    assert.throws(() => mod.extractArchiveSafely(evilZip, extractDir), /unsafe|traversal|\.\.|escape/i);
    assert.equal(fs.existsSync(path.join(tmpDir, "escape.txt")), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("dry-run CLI succeeds for both desktop targets after manifest hardening", () => {
  for (const target of ["x86_64-unknown-linux-gnu", "x86_64-pc-windows-msvc"]) {
    const res = spawnSync(process.execPath, [fetchScript, "--dry-run", "--target", target], {
      encoding: "utf8",
    });
    assert.equal(res.status, 0, `dry-run failed for ${target}: ${res.stderr}`);
    assert.doesNotMatch(res.stdout, /\/latest\//i);
  }
});
