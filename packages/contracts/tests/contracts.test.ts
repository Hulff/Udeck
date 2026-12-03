import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  TrackSchema,
  DownloadJobSchema,
  LlmDuplicateVerdictSchema,
  normalizeText,
  cleanTitleNoise,
  detectIsLive,
  evaluateDuplicateGroup,
  type DuplicateCopyInput,
} from "../src/index.js";

describe("Contracts & Rules Parity Tests", () => {
  it("normalizes and cleans titles identically to fixtures", () => {
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../fixtures/normalization.json"
    );
    const data = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as Array<{
      input: string;
      expected_normalized: string;
      expected_cleaned: string;
    }>;

    expect(data).toHaveLength(15);
    for (const item of data) {
      expect(normalizeText(item.input)).toBe(item.expected_normalized);
      expect(cleanTitleNoise(item.input)).toBe(item.expected_cleaned);
    }
  });

  it("detects live tracks identically to fixtures", () => {
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../fixtures/live_detection.json"
    );
    const data = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as Array<{
      title: string;
      tags_text: string;
      duration_sec: number | null;
      reference_duration_sec: number | null;
      expected_is_live: boolean;
    }>;

    expect(data).toHaveLength(10);
    for (const item of data) {
      expect(
        detectIsLive(
          item.title,
          item.tags_text,
          item.duration_sec,
          item.reference_duration_sec
        )
      ).toBe(item.expected_is_live);
    }
  });

  it("evaluates all 12 duplicate groups identically to fixtures", () => {
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../fixtures/duplicates.json"
    );
    const data = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as Array<{
      group_id: string;
      has_chromaprint: boolean;
      copies: DuplicateCopyInput[];
      expected_is_live: boolean[];
      expected_tier: "high" | "possible";
      expected_keep_index: number;
      expected_trash_indices: number[];
    }>;

    expect(data).toHaveLength(12);
    for (const group of data) {
      const result = evaluateDuplicateGroup(group);
      expect(result.is_live, group.group_id).toEqual(group.expected_is_live);
      expect(result.confidence_tier, group.group_id).toBe(group.expected_tier);
      expect(result.rule_winner_index, group.group_id).toBe(
        group.expected_keep_index
      );
      expect(result.suggested_trash_indices, group.group_id).toEqual(
        group.expected_trash_indices
      );
    }
  });

  it("enforces Zod schemas and rejects >3 LLM actions", () => {
    const track = {
      id: "t1",
      path: "/music/song.mp3",
      title: "Song",
      artist: "Artist",
      album: "Album",
      duration_sec: 200,
      bitrate_kbps: 320,
      codec: "mp3",
      file_size_bytes: 8000000,
      has_cover: true,
      fingerprint: null,
      is_live: false,
      created_at: 1700000000,
    };
    expect(TrackSchema.parse(track)).toEqual(track);

    const job = {
      job_id: "j1",
      query: "Queen Under Pressure",
      source_url: "https://youtube.com/watch?v=x",
      format: "m4a",
      status: "canceled",
      progress_pct: 50,
      output_path: "",
      error_message: "Canceled by user",
      created_at: 1700000000,
    };
    expect(DownloadJobSchema.parse(job)).toEqual(job);

    const tooManyActions = {
      keep_index: 0,
      confidence: 0.9,
      reason: "Too many",
      actions: [
        { type: "rename", target_index: 0, artist: "A", title: "B" },
        { type: "write_tags", target_index: 0, artist: "A", title: "B" },
        { type: "embed_cover", target_index: 0, artist: "A", title: "B" },
        { type: "move_to_trash", target_index: 1, artist: "", title: "" },
      ],
    };
    expect(() => LlmDuplicateVerdictSchema.parse(tooManyActions)).toThrow();
  });
});
