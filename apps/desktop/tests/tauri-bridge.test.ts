import { describe, expect, it, vi } from "vitest";
import { getTauriApiConnection, isTauriRuntime } from "../src/lib/tauriBridge";

describe("tauriBridge", () => {
  it("returns false and null outside Tauri runtime", async () => {
    const browserWin = {};
    expect(isTauriRuntime(browserWin)).toBe(false);
    await expect(getTauriApiConnection(browserWin)).resolves.toBeNull();
  });

  it("returns validated loopback connection inside Tauri runtime", async () => {
    const invoke = vi.fn().mockResolvedValue({
      baseUrl: "http://127.0.0.1:41234",
      token: "ephemeral-secret-token",
    });
    const tauriWin = { __TAURI_INTERNALS__: { invoke } };

    expect(isTauriRuntime(tauriWin)).toBe(true);
    await expect(getTauriApiConnection(tauriWin)).resolves.toEqual({
      baseUrl: "http://127.0.0.1:41234",
      token: "ephemeral-secret-token",
    });
    expect(invoke).toHaveBeenCalledWith("get_api_connection");
  });

  it("rejects non-loopback URLs, missing port, or empty tokens", async () => {
    const nonLoopbackWin = {
      __TAURI_INTERNALS__: {
        invoke: vi.fn().mockResolvedValue({
          baseUrl: "http://192.168.1.25:41234",
          token: "ephemeral-secret-token",
        }),
      },
    };
    await expect(getTauriApiConnection(nonLoopbackWin)).resolves.toBeNull();

    const httpsRemoteWin = {
      __TAURI_INTERNALS__: {
        invoke: vi.fn().mockResolvedValue({
          baseUrl: "https://example.com:443",
          token: "ephemeral-secret-token",
        }),
      },
    };
    await expect(getTauriApiConnection(httpsRemoteWin)).resolves.toBeNull();

    const emptyTokenWin = {
      __TAURI_INTERNALS__: {
        invoke: vi.fn().mockResolvedValue({
          baseUrl: "http://127.0.0.1:41234",
          token: "   ",
        }),
      },
    };
    await expect(getTauriApiConnection(emptyTokenWin)).resolves.toBeNull();

    const failingInvokeWin = {
      __TAURI_INTERNALS__: {
        invoke: vi.fn().mockRejectedValue(new Error("sidecar failed")),
      },
    };
    await expect(getTauriApiConnection(failingInvokeWin)).resolves.toBeNull();
  });
});
