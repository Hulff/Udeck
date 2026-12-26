import { describe, expect, it } from "vitest";
import { createTauriEngine } from "../src/engine/tauriEngine";

describe("F-24: remove silent MPD ok:true stub in tauriEngine", () => {
  it("reports external MPD unavailable instead of returning a silent ok:true stub", async () => {
    const engine = createTauriEngine();

    const result = await engine.testMpdConnection();
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/indispon|não está disponível/i);

    await expect(engine.saveMpdSettings({ host: "127.0.0.1", port: 6600 })).rejects.toThrow(
      /não está disponível/i,
    );
  });
});
