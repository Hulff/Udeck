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
});
