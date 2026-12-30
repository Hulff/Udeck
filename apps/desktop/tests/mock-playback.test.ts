import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlaybackEngine, PlayerState } from "@udeck/contracts";
import {
  mockEngine,
  resetMockChatSessions,
  resetMockPlayback,
  setMockMpdOffline,
} from "../src/mockEngine";

describe("mockEngine PlaybackEngine implementation", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetMockChatSessions(false);
    resetMockPlayback();
    vi.useFakeTimers();
  });

  afterEach(() => {
    resetMockPlayback();
    vi.useRealTimers();
  });

  it("satisfies PlaybackEngine contract and starts in stopped default state", async () => {
    const engine: PlaybackEngine = mockEngine;
    const state = await engine.getPlayerState();
    expect(state).toEqual({
      status: "stop",
      trackId: null,
      elapsedSec: 0,
      durationSec: 0,
      volume: 78,
      repeat: false,
      random: false,
      consume: false,
      single: false,
      queueVersion: 0,
      canRestoreOrder: false,
      errorCode: null,
      errorMessage: null,
    });
    expect(await engine.getQueue()).toEqual([]);
    expect(await engine.getMpdSettings()).toEqual({
      socketPath: "~/.config/mpd/socket",
      host: "127.0.0.1",
      port: 6600,
      hasPassword: false,
      musicDirectoryConfigured: true,
      mode: "external",
      managedAvailable: true,
      managedRunning: false,
    });
  });

  it("notifies subscribePlayer immediately and on updates with fresh shallow copies", async () => {
    const snapshots: PlayerState[] = [];
    const unsubscribe = mockEngine.subscribePlayer((s) => snapshots.push(s));

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].status).toBe("stop");

    // Mutate received copy to confirm internal state is isolated
    snapshots[0].volume = 1;
    expect((await mockEngine.getPlayerState()).volume).toBe(78);

    await mockEngine.play(["track-dreams", "track-pressure"]);
    expect(snapshots.length).toBeGreaterThanOrEqual(2);
    const latest = snapshots[snapshots.length - 1];
    expect(latest.status).toBe("play");
    expect(latest.trackId).toBe("track-dreams");
    expect(latest.durationSec).toBe(257);

    unsubscribe();
  });

  it("supports play, pause, resume, next, prev, seek, setVolume, and setOptions", async () => {
    await mockEngine.play(["track-dreams", "track-pressure"], 0);
    let state = await mockEngine.getPlayerState();
    expect(state.status).toBe("play");
    expect(state.trackId).toBe("track-dreams");

    state = await mockEngine.seek(42);
    expect(state.elapsedSec).toBe(42);

    state = await mockEngine.pause();
    expect(state.status).toBe("pause");

    state = await mockEngine.resume();
    expect(state.status).toBe("play");

    state = await mockEngine.next();
    expect(state.trackId).toBe("track-pressure");
    expect(state.elapsedSec).toBe(0);

    state = await mockEngine.prev();
    expect(state.trackId).toBe("track-dreams");

    state = await mockEngine.setVolume(105);
    expect(state.volume).toBe(100);
    state = await mockEngine.setVolume(-10);
    expect(state.volume).toBe(0);

    state = await mockEngine.setOptions({ repeat: true, random: true, consume: true });
    expect(state.repeat).toBe(true);
    expect(state.random).toBe(true);
    expect(state.consume).toBe(true);
  });

  it("advances elapsedSec on timer and auto-advances respecting repeat and consume", async () => {
    await mockEngine.play(["track-dreams", "track-pressure"]);
    await mockEngine.seek(255);

    vi.advanceTimersByTime(1000);
    expect((await mockEngine.getPlayerState()).elapsedSec).toBe(256);

    // Next second reaches 257 >= durationSec -> auto-advance to track-pressure
    vi.advanceTimersByTime(1000);
    let state = await mockEngine.getPlayerState();
    expect(state.trackId).toBe("track-pressure");
    expect(state.elapsedSec).toBe(0);
    expect(state.status).toBe("play");

    // Enable consume + disable repeat -> finishing track-pressure consumes it and stops
    await mockEngine.setOptions({ consume: true, repeat: false });
    await mockEngine.seek(247);
    vi.advanceTimersByTime(1000);

    state = await mockEngine.getPlayerState();
    expect(state.status).toBe("stop");
    expect(state.trackId).toBeNull();
    expect(await mockEngine.getQueue()).toHaveLength(1);
  });

  it("supports enqueue(next/end), moveQueueItem, removeQueueItem, and clearQueue", async () => {
    await mockEngine.play(["track-dreams"]);
    let queue = await mockEngine.enqueue(["track-pressure"], "end");
    expect(queue.map((q) => q.trackId)).toEqual(["track-dreams", "track-pressure"]);

    queue = await mockEngine.enqueue(["custom-track"], "next");
    expect(queue.map((q) => q.trackId)).toEqual(["track-dreams", "custom-track", "track-pressure"]);

    queue = await mockEngine.moveQueueItem(2, 0);
    expect(queue.map((q) => q.trackId)).toEqual(["track-pressure", "track-dreams", "custom-track"]);
    expect(queue.map((q) => q.position)).toEqual([0, 1, 2]);

    queue = await mockEngine.removeQueueItem(0);
    expect(queue.map((q) => q.trackId)).toEqual(["track-dreams", "custom-track"]);
    expect((await mockEngine.getPlayerState()).trackId).toBe("track-dreams");

    queue = await mockEngine.clearQueue();
    expect(queue).toEqual([]);
    expect((await mockEngine.getPlayerState()).status).toBe("stop");
  });

  it("emits playback_started and playback_enqueued chat events when chatId is passed", async () => {
    const chat = await mockEngine.createChat({ title: "Teste Playback" });
    await mockEngine.play(["track-dreams"], 0, { chatId: chat.id });
    await mockEngine.enqueue(["track-pressure"], "next", { chatId: chat.id });

    const { items } = await mockEngine.listChatEvents(chat.id);
    expect(items.map((ev) => ev.type)).toEqual(["playback_started", "playback_enqueued"]);
    expect(items[0].payload).toEqual({
      trackIds: ["track-dreams"],
      count: 1,
      title: "Dreams",
    });
    expect(items[1].payload).toEqual({
      trackIds: ["track-pressure"],
      count: 1,
      mode: "next",
    });
  });

  it("validates loopback hosts and MPD musicDirectory via testMpdConnection", async () => {
    await expect(
      mockEngine.saveMpdSettings({ host: "192.168.1.10" })
    ).rejects.toThrow("Host do MPD deve usar apenas loopback");

    const healthy = await mockEngine.testMpdConnection();
    expect(healthy.ok).toBe(true);
    expect(healthy.libraryInsideMusicDir).toBe(true);

    await mockEngine.saveMpdSettings({ musicDirectory: "/var/lib/mpd/music" });
    const outside = await mockEngine.testMpdConnection();
    expect(outside).toMatchObject({
      ok: false,
      libraryInsideMusicDir: false,
      errorCode: "LIBRARY_OUTSIDE_MPD",
      errorMessage: "Biblioteca fora do music_directory do MPD",
    });
    expect((await mockEngine.getPlayerState()).errorCode).toBe("LIBRARY_OUTSIDE_MPD");

    await mockEngine.saveMpdSettings({ musicDirectory: "/Music/Udeck" });
    const recovered = await mockEngine.testMpdConnection();
    expect(recovered.ok).toBe(true);
    expect((await mockEngine.getPlayerState()).errorCode).toBeNull();

    setMockMpdOffline(true);
    const offline = await mockEngine.testMpdConnection();
    expect(offline.ok).toBe(false);
    expect(offline.errorCode).toBe("MPD_OFFLINE");
    expect((await mockEngine.getPlayerState()).status).toBe("offline");
  });
});
