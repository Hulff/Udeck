import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  LOOPBACK_HOSTS,
  isLoopbackHost,
  PlayerStateSchema,
  QueueItemSchema,
  PlayerOptionsPatchSchema,
  EnqueueModeSchema,
  MpdSettingsSchema,
  MpdSettingsPatchSchema,
  MpdConnectionTestResultSchema,
  ChatEventSchema,
  formatChatEventPtBr,
  mapLibraryRelToMpdUri,
} from "../src/index.js";

interface ValidMappingCase {
  name: string;
  libraryRootPosix: string;
  mpdMusicDirPosix: string;
  libraryRelPath: string;
  expectedUri: string;
}

interface InvalidMappingCase {
  name: string;
  libraryRootPosix: string;
  mpdMusicDirPosix: string;
  libraryRelPath: string;
  expectedError: string;
}

describe("MPD Playback Contracts & Path Mapping", () => {
  it("maps library-relative paths to MPD URIs matching parity fixtures", () => {
    const fixturePath = path.resolve(
      import.meta.dirname,
      "../fixtures/mpd_path_mapping.json"
    );
    const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as {
      valid: ValidMappingCase[];
      invalid: InvalidMappingCase[];
    };

    expect(fixture.valid.length).toBeGreaterThanOrEqual(4);
    expect(fixture.invalid.length).toBeGreaterThanOrEqual(5);

    for (const item of fixture.valid) {
      expect(
        mapLibraryRelToMpdUri(
          item.libraryRootPosix,
          item.mpdMusicDirPosix,
          item.libraryRelPath
        ),
        item.name
      ).toBe(item.expectedUri);
    }

    for (const item of fixture.invalid) {
      expect(
        () =>
          mapLibraryRelToMpdUri(
            item.libraryRootPosix,
            item.mpdMusicDirPosix,
            item.libraryRelPath
          ),
        item.name
      ).toThrow(item.expectedError);
    }
  });

  it("validates PlayerStateSchema, QueueItemSchema, options, and enqueue mode", () => {
    const state = PlayerStateSchema.parse({
      status: "play",
      state: "play",
      trackId: "track-1",
      songId: "42",
      elapsedSec: 42.5,
      durationSec: 210,
      volume: 80,
      repeat: false,
      single: false,
      random: true,
      consume: false,
      queueVersion: 3,
      errorCode: null,
      errorMessage: null,
    });
    expect(state.status).toBe("play");
    expect(state.state).toBe("play");
    expect(state.songId).toBe("42");
    expect(state.volume).toBe(80);

    const streamPlaying = PlayerStateSchema.parse({
      status: "play",
      trackId: null,
      songId: null,
      elapsedSec: 12,
      durationSec: null,
      volume: 50,
      repeat: false,
      random: false,
      consume: false,
      queueVersion: 1,
    });
    expect(streamPlaying.durationSec).toBeNull();

    const offline = PlayerStateSchema.parse({
      status: "offline",
      state: "offline",
      songId: null,
      elapsedSec: 0,
      durationSec: null,
      volume: null,
      repeat: false,
      random: false,
      consume: false,
      queueVersion: 0,
      errorCode: "MPD_OFFLINE",
      errorMessage: "MPD indisponível",
    });
    expect(offline.status).toBe("offline");
    expect(offline.durationSec).toBeNull();

    expect(() =>
      PlayerStateSchema.parse({
        ...state,
        volume: 120,
      })
    ).toThrow();

    expect(() =>
      PlayerStateSchema.parse({
        ...state,
        elapsedSec: -1,
      })
    ).toThrow();

    const queueItem = QueueItemSchema.parse({
      position: 0,
      trackId: "track-1",
      songId: "42",
      title: "Águas de Março",
      artist: "Tom Jobim",
      durationSec: 212,
    });
    expect(queueItem.position).toBe(0);
    expect(queueItem.songId).toBe("42");

    expect(PlayerOptionsPatchSchema.parse({ repeat: true })).toEqual({ repeat: true });
    expect(PlayerOptionsPatchSchema.parse({ repeat: true, single: true })).toEqual({ repeat: true, single: true });
    expect(EnqueueModeSchema.parse("next")).toBe("next");
    expect(EnqueueModeSchema.parse("end")).toBe("end");
  });

  it("enforces loopback-only MPD hosts in MpdSettingsSchema and MpdSettingsPatchSchema", () => {
    expect(LOOPBACK_HOSTS).toEqual(["127.0.0.1", "localhost", "::1"]);
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
    expect(isLoopbackHost("192.168.1.25")).toBe(false);

    for (const host of LOOPBACK_HOSTS) {
      const parsed = MpdSettingsSchema.parse({
        socketPath: null,
        host,
        port: 6600,
        hasPassword: false,
        musicDirectoryConfigured: true,
      });
      expect(parsed.host).toBe(host);
    }

    for (const badHost of ["0.0.0.0", "192.168.0.10", "music.example.com", ""]) {
      expect(() =>
        MpdSettingsSchema.parse({
          host: badHost,
          port: 6600,
          hasPassword: false,
        })
      ).toThrow("Host do MPD deve usar apenas loopback");

      expect(() =>
        MpdSettingsPatchSchema.parse({
          host: badHost,
        })
      ).toThrow("Host do MPD deve usar apenas loopback");
    }

    expect(() =>
      MpdSettingsSchema.parse({
        host: "127.0.0.1",
        port: 70000,
        hasPassword: false,
      })
    ).toThrow();

    const testResult = MpdConnectionTestResultSchema.parse({
      ok: true,
      banner: "OK MPD 0.23.15",
      endpointLabel: "127.0.0.1:6600",
      libraryInsideMusicDir: true,
    });
    expect(testResult.ok).toBe(true);
  });

  it("validates playback_started and playback_enqueued ChatEvent variants", () => {
    const started = ChatEventSchema.parse({
      id: "ev-pb-1",
      chatId: "chat-1",
      ts: "2026-12-06T02:30:00.000Z",
      type: "playback_started",
      actor: "engine",
      payload: {
        trackIds: ["t1"],
        count: 1,
        title: "Playing God",
      },
    });
    expect(started.type).toBe("playback_started");
    expect(formatChatEventPtBr(started)).toEqual({
      label: "Reprodução iniciada",
      detail: "Playing God",
    });

    const enqueued = ChatEventSchema.parse({
      id: "ev-pb-2",
      chatId: "chat-1",
      ts: "2026-12-06T02:31:00.000Z",
      type: "playback_enqueued",
      actor: "user",
      payload: {
        trackIds: ["t2", "t3"],
        count: 2,
        mode: "next",
      },
    });
    expect(enqueued.type).toBe("playback_enqueued");
    expect(formatChatEventPtBr(enqueued)).toEqual({
      label: "2 faixas adicionadas a seguir",
    });

    expect(() =>
      ChatEventSchema.parse({
        id: "ev-pb-bad",
        chatId: "chat-1",
        ts: "2026-12-06T02:32:00.000Z",
        type: "playback_started",
        actor: "engine",
        payload: {
          trackIds: [],
          count: 0,
        },
      })
    ).toThrow();
  });
});
