import {
  ChatListResponseSchema,
  LibraryQueryResultSchema,
  PlayerStateSchema,
  QueueItemSchema,
} from "@udeck/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTauriEngine } from "../src/engine/tauriEngine";
import { resolveSafeCoverUrl } from "../src/lib/media";

describe("TauriEngine & udeck:// cover protocol (UI-01..UI-03)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("invokes Tauri IPC commands without calling fetch and resolves udeck:// covers", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const invokeMock = vi.fn(async (cmd: string) => {
      if (cmd === "get_runtime_capabilities") {
        return {
          llm: false,
          externalMpd: false,
          mprisOverride: false,
          ytdlpUpdate: true,
          folderPicker: "saf",
        };
      }
      if (cmd === "library_list") {
        return [
          {
            id: "trk-1",
            path: "/music/Polyphia - ABC.opus",
            title: "ABC",
            artist: "Polyphia",
            album: "RTYWD",
            duration_sec: 152,
            bitrate_kbps: 160,
            codec: "opus",
            file_size_bytes: 3000000,
            has_cover: true,
            is_live: false,
            created_at: 1760000000,
          },
        ];
      }
      return null;
    });

    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const engine = createTauriEngine();
    const caps = await engine.getCapabilities?.();
    expect(caps?.llm).toBe(false);
    expect(caps?.folderPicker).toBe("saf");

    const tracks = await engine.listLibrary();
    expect(tracks).toHaveLength(1);
    expect(tracks[0].coverRef).toBe("udeck://cover/track/trk-1");
    expect(resolveSafeCoverUrl(tracks[0].coverRef)).toBe("udeck://cover/track/trk-1");
    expect(resolveSafeCoverUrl("udeck://cover/track/../secret")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("maps Rust DTOs (library_query, player_state, player_queue, llm_status, listChats) to @udeck/contracts schemas", async () => {
    const invokeMock = vi.fn(async (cmd: string) => {
      if (cmd === "library_query") {
        return {
          items: [
            {
              id: "trk-1",
              path: "/music/Polyphia - ABC.opus",
              title: "ABC",
              artist: "Polyphia",
              album: "RTYWD",
              album_artist: "Polyphia",
              track_number: 1,
              disc_number: 1,
              year: 2022,
              genre: "Prog",
              labels: [],
              duration_sec: 152,
              bitrate_kbps: 160,
              codec: "opus",
              file_size_bytes: 3000000,
              has_cover: true,
              fingerprint: null,
              is_live: false,
              status: "present",
              created_at: 1760000000,
            },
          ],
          total: 1,
          nextCursor: null,
          facets: {
            artists: [{ value: "Polyphia", count: 1 }],
            albums: [{ value: "RTYWD", count: 1 }],
            formats: [{ value: "opus", count: 1 }],
            statuses: { all: 1, present: 1, duplicates: 0, missing: 0, incompleteTags: 0 },
          },
        };
      }
      if (cmd === "player_state") {
        return {
          status: "stopped",
          currentTrackId: null,
          queuePosition: null,
          elapsedSec: 0,
          durationSec: null,
          volume: 78,
          options: { random: false, repeat: false, single: false, consume: false },
        };
      }
      if (cmd === "player_queue") {
        return [
          {
            trackId: "trk-1",
            path: "/music/Polyphia - ABC.opus",
            title: "ABC",
            artist: "Polyphia",
            durationSec: 152,
          },
        ];
      }
      if (cmd === "llm_status") {
        return { available: false, enabled: false, loaded: false, modelName: null };
      }
      return null;
    });

    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const engine = createTauriEngine();

    const lib = await engine.queryLibrary();
    expect(() => LibraryQueryResultSchema.parse(lib)).not.toThrow();
    expect(lib.facets.statuses[0]).toEqual({ value: "all", count: 1 });

    const st = await engine.getPlayerState();
    expect(() => PlayerStateSchema.parse(st)).not.toThrow();
    expect(st.status).toBe("stop");

    const queue = await engine.getQueue();
    expect(() => QueueItemSchema.parse(queue[0])).not.toThrow();
    expect(queue[0].position).toBe(0);

    const llm = await engine.getModelStatus();
    expect(llm.installed).toBe(false);
    expect(llm.free_ram_mb).toBe(0);

    const chats = await engine.listChats();
    expect(() => ChatListResponseSchema.parse(chats)).not.toThrow();
  });
});
