import {
  ChatListResponseSchema,
  LibraryQueryResultSchema,
  PlayerStateSchema,
  QueueItemSchema,
} from "@udeck/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTauriEngine, normalizeDownloadEvent } from "../src/engine/tauriEngine";
import { tauriInvoke } from "../src/lib/tauriBridge";
import { buildIntentSummaryChips } from "../src/lib/intentSummary";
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

  it("normalizes Rust intent_parse output and music folder commands without undefined.artist errors", async () => {
    const invokeMock = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "intent_parse") {
        return {
          intent: "search_track",
          slots: {
            track: "ABC",
            album: null,
            artist: "Polyphia",
            count: null,
            kind: null,
            include: null,
            exclude: null,
            range: null,
            tracks: [{ artist: "Polyphia", title: "ABC" }],
          },
          clarification: "",
          clarification_options: [],
          source: "rules",
        };
      }
      if (cmd === "get_music_folder") return "content://com.android.externalstorage.documents/tree/primary%3AMusic";
      if (cmd === "pick_music_folder") return args?.path ?? "content://picked";
      return null;
    });

    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const engine = createTauriEngine();
    const proposal = await engine.parseIntent({ text: "polyphia abc" });
    expect(proposal.intent).toBe("search_track");
    expect(proposal.needs_choice).toEqual([]);
    expect(proposal.inferred_slots).toEqual([]);
    expect(proposal.slots.artist).toBe("Polyphia");
    expect(buildIntentSummaryChips(proposal).some((c) => c.value === "Polyphia")).toBe(true);

    expect(await engine.getMusicFolder?.()).toContain("content://");
    expect(await engine.pickMusicFolder?.()).toBe("content://picked");
  });

  it("wraps non-Error Tauri IPC rejections into Error instances with message", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: vi.fn(async () => {
        throw "yt-dlp falhou: HTTP Error 429";
      }),
    };

    await expect(tauriInvoke("search_tracks", { query: "test" })).rejects.toThrow(
      "yt-dlp falhou: HTTP Error 429",
    );
  });

  it("forwards MusicBrainz search overrides and forceRefresh flag to suggest_musicbrainz_metadata", async () => {
    const invokeMock = vi.fn(async () => ({ matched: false, failure: { reason: "no_track_match" } }));
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const engine = createTauriEngine();
    await (engine.suggestMusicBrainzMetadata as (id: string, overrides?: Record<string, unknown>) => Promise<unknown>)(
      "trk-1",
      { title: "Joga", artist: "Bjork", forceRefresh: true },
    );

    expect(invokeMock).toHaveBeenCalledWith("suggest_musicbrainz_metadata", {
      trackId: "trk-1",
      title: "Joga",
      artist: "Bjork",
      album: null,
      forceRefresh: true,
    });
  });

  it("normalizes download events without turning indeterminate stages or -1 percent into 0%", () => {
    const neg = normalizeDownloadEvent({
      jobId: "j-neg",
      query: "Track",
      format: "m4a",
      status: "downloading",
      stage: "downloading",
      percent: -1,
    });
    expect(neg).not.toBeNull();
    expect(neg!.progress).toBeNull();

    // Small positive percentage (e.g. 0.5%) must NOT be multiplied by 100
    const halfPct = normalizeDownloadEvent({
      jobId: "j-half",
      query: "Track",
      format: "m4a",
      status: "downloading",
      stage: "downloading",
      percent: 0.5,
      speed: 1_572_864,
      eta: 12,
      stageDetail: "Parte 1/17",
    });
    expect(halfPct!.progress).toBe(1);
    expect(halfPct!.speed).toBe(1_572_864);
    expect(halfPct!.eta).toBe(12);
    expect(halfPct!.stageDetail).toBe("Parte 1/17");

    const challenge = normalizeDownloadEvent({
      jobId: "j-chal",
      query: "Track",
      format: "m4a",
      status: "resolving",
      stage: "solving_challenge",
      stageDetail: "Desafio 2",
      progress: null,
      percent: null,
    });
    expect(challenge!.progress).toBeNull();
    expect(challenge!.progress_pct).toBe(12);
    expect(challenge!.stageDetail).toBe("Desafio 2");

    const done = normalizeDownloadEvent({
      jobId: "j-done",
      query: "Track",
      format: "m4a",
      status: "completed",
      stage: "saving",
      percent: 100,
    });
    expect(done!.status).toBe("done");
    expect(done!.progress).toBe(100);
    expect(done!.stage).toBeUndefined();
  });

  it("exposes getMusicFolderStatus, confirmMusicFolder, and throws MusicFolderRequiredError cleanly", async () => {
    const invokeMock = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "get_music_folder_status") {
        return {
          configured: false,
          valid: false,
          path: null,
          suggestedPath: "/home/hugo/Music/Udeck",
          isSaf: false,
          reason: "not_configured",
          message: "Confirme a pasta padrão.",
        };
      }
      if (cmd === "confirm_music_folder") {
        return {
          configured: true,
          valid: true,
          path: (args?.path as string | null) ?? "/home/hugo/Music/Udeck",
          suggestedPath: "/home/hugo/Music/Udeck",
          isSaf: false,
          reason: null,
          message: null,
        };
      }
      if (cmd === "download_start") {
        throw "MUSIC_FOLDER_REQUIRED:permission_revoked:Autorize a pasta novamente.";
      }
      return null;
    });
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const engine = createTauriEngine();
    const status = await engine.getMusicFolderStatus?.();
    expect(status?.valid).toBe(false);
    expect(status?.suggestedPath).toBe("/home/hugo/Music/Udeck");

    const confirmed = await engine.confirmMusicFolder?.(null);
    expect(confirmed?.valid).toBe(true);
    expect(confirmed?.path).toBe("/home/hugo/Music/Udeck");

    await expect(
      engine.startDownload({ query: "Daft Punk", format: "m4a" }),
    ).rejects.toMatchObject({
      code: "MUSIC_FOLDER_REQUIRED",
      reason: "permission_revoked",
      message: "Autorize a pasta novamente.",
    });
  });
});
