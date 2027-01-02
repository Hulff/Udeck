import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildAndroidUpdateManifest,
  extractReleaseNotes,
  parseChangelogEntries,
} from "./changelog-notes.mjs";

const SAMPLE_MD = `# Changelog

## [4.7.0] - 2027-01-02

### Novidades
- Atualização pelo próprio app.

### Correções
- Sem travamentos sem rede.

## [4.6.0] - 2026-12-31

### Melhorias
- Downloads paralelos.
`;

test("extractReleaseNotes extracts exact notes for tag with or without leading v", () => {
  const notes = extractReleaseNotes(SAMPLE_MD, "v4.7.0");
  assert.match(notes, /### Novidades/);
  assert.match(notes, /Atualização pelo próprio app/);
  assert.doesNotMatch(notes, /Downloads paralelos/);
});

test("extractReleaseNotes throws when version is missing in CHANGELOG", () => {
  assert.throws(() => extractReleaseNotes(SAMPLE_MD, "v9.9.9"), /ausente ou vazia/i);
});

test("parseChangelogEntries parses version, date, and notes in order", () => {
  const entries = parseChangelogEntries(SAMPLE_MD);
  assert.equal(entries.length, 2);
  assert.deepEqual(
    entries.map((e) => ({ version: e.version, date: e.date })),
    [
      { version: "4.7.0", date: "2027-01-02" },
      { version: "4.6.0", date: "2026-12-31" },
    ],
  );
});

test("buildAndroidUpdateManifest produces valid manifest with sha256", () => {
  const sha = "a".repeat(64);
  const manifest = buildAndroidUpdateManifest({
    version: "v4.7.0",
    date: "2027-01-02T00:00:00Z",
    notes: "### Novidades\n- Atualização.",
    apkUrl: "https://github.com/Hulff/Udeck/releases/download/v4.7.0/udeck-v4.7.0-arm64-v8a.apk",
    sha256: sha,
  });
  assert.equal(manifest.version, "4.7.0");
  assert.equal(manifest.sha256, sha);
  assert.match(manifest.url, /udeck-v4\.7\.0-arm64-v8a\.apk$/);
});

test("repo CHANGELOG.md contains 4.7.0 and 4.6.0 entries", () => {
  const repoMd = fs.readFileSync(path.resolve(process.cwd(), "CHANGELOG.md"), "utf8");
  assert.match(extractReleaseNotes(repoMd, "4.7.0"), /Atualizações/);
  assert.match(extractReleaseNotes(repoMd, "4.6.0"), /Carrossel 3D/);
});
