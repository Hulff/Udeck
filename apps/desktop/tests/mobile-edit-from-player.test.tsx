import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueueItem, Track } from "@udeck/contracts";
import { App } from "../src/App";
import { resetPlaybackClockStore } from "../src/lib/playbackClock";
import { mockEngine, resetMockPlayback, type PrototypePlaybackEngine } from "../src/mockEngine";

function mockMobileMatchMedia() {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("767px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "track-x",
    path: "Music/Artist X/Track X.m4a",
    title: "Track X Title",
    artist: "Artist X",
    album: "Album X",
    album_artist: "Artist X",
    albumArtist: "Artist X",
    track_number: 1,
    trackNumber: 1,
    disc_number: 1,
    discNumber: 1,
    year: 2024,
    genre: "Indie",
    labels: [],
    tagsComplete: true,
    duration_sec: 200,
    bitrate_kbps: 256,
    codec: "AAC",
    file_size_bytes: 6_000_000,
    has_cover: false,
    fingerprint: "fp-x",
    is_live: false,
    created_at: "2026-12-04T12:00:00Z",
    ...overrides,
  };
}

function createTestEngine(initialTrack: Track): {
  engine: PrototypePlaybackEngine;
  getStoredTrack: () => Track;
} {
  let storedTrack = { ...initialTrack };
  const queueItem: QueueItem = {
    position: 0,
    songId: "song-x",
    trackId: storedTrack.id,
    file: storedTrack.path,
    title: storedTrack.title,
    artist: storedTrack.artist,
    album: storedTrack.album,
    durationSec: storedTrack.duration_sec ?? 200,
  };

  const engine: PrototypePlaybackEngine = {
    ...mockEngine,
    listLibrary: vi.fn(async () => [storedTrack]),
    queryLibrary: vi.fn(async () => ({
      items: [storedTrack],
      filtered_count: 1,
      total_count: 1,
      total_duration_sec: storedTrack.duration_sec ?? 200,
      next_cursor: null,
      facets: {
        artists: [{ value: storedTrack.artist, count: 1 }],
        albums: storedTrack.album ? [{ value: storedTrack.album, count: 1 }] : [],
        genres: storedTrack.genre ? [{ value: storedTrack.genre, count: 1 }] : [],
        labels: [],
        formats: [{ value: storedTrack.codec, count: 1 }],
        statuses: [{ value: "ready", count: 1 }],
      },
    })),
    getTracksByIds: vi.fn(async (ids: string[]) =>
      ids.includes(storedTrack.id) ? [storedTrack] : [],
    ),
    getQueue: vi.fn(async () => [queueItem]),
    getPlayerState: vi.fn(async () => ({
      status: "play" as const,
      trackId: storedTrack.id,
      songId: "song-x",
      elapsedSec: 12,
      durationSec: 200,
      volume: 80,
      repeat: false,
      single: false,
      random: false,
      consume: false,
      queueVersion: 1,
      errorCode: null,
      errorMessage: null,
    })),
    subscribePlayer: vi.fn((cb) => {
      cb({
        status: "play",
        trackId: storedTrack.id,
        songId: "song-x",
        elapsedSec: 12,
        durationSec: 200,
        volume: 80,
        repeat: false,
        single: false,
        random: false,
        consume: false,
        queueVersion: 1,
        errorCode: null,
        errorMessage: null,
      });
      return () => {};
    }),
    subscribeQueue: vi.fn((cb) => {
      cb([queueItem]);
      return () => {};
    }),
    suggestMetadata: vi.fn(async () => []),
    suggestMusicBrainzMetadata: vi.fn(async () => ({ candidates: [] })),
    updateTrackTags: vi.fn(async (_trackId, patch) => {
      storedTrack = {
        ...storedTrack,
        title: patch.title ?? storedTrack.title,
        artist: patch.artist ?? storedTrack.artist,
        album: patch.album ?? storedTrack.album,
      };
      return storedTrack;
    }),
    listActivity: vi.fn(async () => []),
  };

  return { engine, getStoredTrack: () => storedTrack };
}

async function openFullPlayerAndStartEditing(engine: PrototypePlaybackEngine) {
  render(<App initialEngineMode="demo" engineOverride={engine} enableMediaSession={false} />);

  // Navigate to Biblioteca first so we can verify we aren't dropped onto duplicates/chat
  const libraryBtn = await screen.findByRole("button", { name: "Biblioteca" });
  fireEvent.click(libraryBtn);

  // Expand PlayerPod bubble into MobileFullPlayer (pointerDown -> pointerUp -> click)
  const podBubble = await screen.findByTestId("pod-bubble");
  await act(async () => {
    fireEvent.pointerDown(podBubble, { button: 0, pointerType: "touch", pointerId: 1, clientX: 20, clientY: 20 });
    fireEvent.pointerUp(podBubble, { button: 0, pointerType: "touch", pointerId: 1, clientX: 20, clientY: 20 });
    fireEvent.click(podBubble);
  });

  const fullPlayer = await screen.findByTestId("mobile-full-player");
  await waitFor(() => {
    expect(fullPlayer).toHaveAttribute("aria-hidden", "false");
    expect(within(fullPlayer).getAllByText("Track X Title").length).toBeGreaterThan(0);
  });

  // Click the edit button inside MobileFullPlayer
  const editBtn = within(fullPlayer).getByRole("button", { name: "Editar faixa" });
  await act(async () => {
    fireEvent.click(editBtn);
  });

  // TrackTagEditorDrawer should now be open for Track X
  await screen.findByRole("button", { name: "Fechar editor" });
  return fullPlayer;
}

describe("Mobile 04: Edit track from MobileFullPlayer", () => {
  beforeEach(() => {
    mockMobileMatchMedia();
    resetMockPlayback();
    resetPlaybackClockStore();
    window.history.replaceState(null, "", "/");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetPlaybackClockStore();
  });

  it("returns directly to MobileFullPlayer on the same track when closing the editor", async () => {
    const trackX = makeTrack();
    const { engine } = createTestEngine(trackX);

    const fullPlayer = await openFullPlayerAndStartEditing(engine);

    const closeBtn = screen.getByRole("button", { name: "Fechar editor" });
    await act(async () => {
      fireEvent.click(closeBtn);
    });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Fechar editor" })).toBeNull();
      expect(fullPlayer).not.toHaveAttribute("aria-hidden", "true");
      expect(fullPlayer).toHaveClass("is-open");
      expect(within(fullPlayer).getAllByText("Track X Title").length).toBeGreaterThan(0);
    });
    expect(screen.queryByRole("heading", { name: "Duplicados" })).toBeNull();
  });

  it("returns directly to MobileFullPlayer on the same track when clicking Cancelar (Back)", async () => {
    const trackX = makeTrack();
    const { engine } = createTestEngine(trackX);

    const fullPlayer = await openFullPlayerAndStartEditing(engine);

    const cancelBtn = screen.getByRole("button", { name: "Cancelar" });
    await act(async () => {
      fireEvent.click(cancelBtn);
    });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Fechar editor" })).toBeNull();
      expect(fullPlayer).not.toHaveAttribute("aria-hidden", "true");
      expect(fullPlayer).toHaveClass("is-open");
      expect(within(fullPlayer).getAllByText("Track X Title").length).toBeGreaterThan(0);
    });
    expect(screen.queryByRole("heading", { name: "Duplicados" })).toBeNull();
  });

  it("returns directly to MobileFullPlayer on the same track after saving edits", async () => {
    const trackX = makeTrack();
    const { engine } = createTestEngine(trackX);

    const fullPlayer = await openFullPlayerAndStartEditing(engine);

    const titleInput = screen.getByDisplayValue("Track X Title");
    fireEvent.change(titleInput, { target: { value: "Track X Updated" } });

    const saveBtn = screen.getByRole("button", { name: "Salvar" });
    await act(async () => {
      fireEvent.click(saveBtn);
    });

    await waitFor(() => {
      expect(engine.updateTrackTags).toHaveBeenCalledWith("track-x", expect.objectContaining({
        title: "Track X Updated",
      }));
      expect(screen.queryByRole("button", { name: "Fechar editor" })).toBeNull();
      expect(fullPlayer).not.toHaveAttribute("aria-hidden", "true");
      expect(fullPlayer).toHaveClass("is-open");
      expect(within(fullPlayer).getAllByText("Track X Updated").length).toBeGreaterThan(0);
    });
    expect(screen.queryByRole("heading", { name: "Duplicados" })).toBeNull();
  });
});
