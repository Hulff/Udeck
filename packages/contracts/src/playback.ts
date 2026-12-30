import { z } from "zod";

export const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "::1"] as const;

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return (LOOPBACK_HOSTS as readonly string[]).includes(normalized);
}

export const PlayerStatusSchema = z.enum(["play", "pause", "stop", "offline"]);
export type PlayerStatus = z.infer<typeof PlayerStatusSchema>;

export const PlayerStateSchema = z.object({
  status: PlayerStatusSchema,
  state: PlayerStatusSchema.optional(),
  trackId: z.string().nullable().optional(),
  songId: z.string().nullable().optional(),
  elapsedSec: z.number().min(0),
  durationSec: z.number().min(0).nullable(),
  volume: z.number().min(0).max(100).nullable(),
  repeat: z.boolean(),
  single: z.boolean().optional(),
  random: z.boolean(),
  consume: z.boolean(),
  queueVersion: z.number().int().min(0),
  canRestoreOrder: z.boolean().optional(),
  errorCode: z.string().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
});
export type PlayerState = z.infer<typeof PlayerStateSchema>;

export const QueueItemSchema = z.object({
  position: z.number().int().min(0),
  trackId: z.string().nullable(),
  songId: z.string().nullable().optional(),
  title: z.string(),
  artist: z.string(),
  durationSec: z.number().min(0).nullable(),
});
export type QueueItem = z.infer<typeof QueueItemSchema>;

export const PlayerOptionsPatchSchema = z.object({
  repeat: z.boolean().optional(),
  single: z.boolean().optional(),
  random: z.boolean().optional(),
  consume: z.boolean().optional(),
});
export type PlayerOptionsPatch = z.infer<typeof PlayerOptionsPatchSchema>;

export const EnqueueModeSchema = z.enum(["end", "next"]);
export type EnqueueMode = z.infer<typeof EnqueueModeSchema>;

export const MpdSettingsSchema = z.object({
  socketPath: z.string().nullable().optional(),
  host: z.string().refine(isLoopbackHost, "Host do MPD deve usar apenas loopback"),
  port: z.number().int().min(1).max(65535),
  hasPassword: z.boolean(),
  musicDirectoryConfigured: z.boolean().optional(),
  mode: z.enum(["external", "managed"]).optional(),
  managedAvailable: z.boolean().optional(),
  managedRunning: z.boolean().optional(),
});
export type MpdSettings = z.infer<typeof MpdSettingsSchema>;

export const MpdSettingsPatchSchema = z.object({
  socketPath: z.string().nullable().optional(),
  host: z.string().refine(isLoopbackHost, "Host do MPD deve usar apenas loopback").optional(),
  port: z.number().int().min(1).max(65535).optional(),
  password: z.string().nullable().optional(),
  musicDirectory: z.string().nullable().optional(),
  mode: z.enum(["external", "managed"]).optional(),
});
export type MpdSettingsPatch = z.infer<typeof MpdSettingsPatchSchema>;

export const MpdConnectionTestResultSchema = z.object({
  ok: z.boolean(),
  banner: z.string().nullable().optional(),
  endpointLabel: z.string().nullable().optional(),
  libraryInsideMusicDir: z.boolean().nullable().optional(),
  errorCode: z.string().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
});
export type MpdConnectionTestResult = z.infer<typeof MpdConnectionTestResultSchema>;

function normalizePosixRoot(raw: string, label: string): string {
  if (!raw || raw.trim().length === 0) {
    throw new Error(`${label} não pode ser vazio`);
  }
  const normalized = raw.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  const stripped = normalized === "/" ? "/" : normalized.replace(/\/+$/, "");
  if (!stripped) {
    throw new Error(`${label} inválido`);
  }
  const segments = stripped.split("/");
  if (segments.some((seg) => seg === "..")) {
    throw new Error(`${label} não pode conter '..'`);
  }
  return stripped;
}

function splitRootSegments(rootPosix: string): { isAbsolutePosix: boolean; segments: string[] } {
  const isAbsolutePosix = rootPosix.startsWith("/");
  if (rootPosix === "/") {
    return { isAbsolutePosix: true, segments: [] };
  }
  const trimmed = isAbsolutePosix ? rootPosix.slice(1) : rootPosix;
  const segments = trimmed.split("/").filter((seg) => seg.length > 0 && seg !== ".");
  return { isAbsolutePosix, segments };
}

/**
 * Maps a library-relative track path into a POSIX URI relative to MPD's music_directory.
 * Rejects empty paths, absolute relative paths, traversal (".."), and libraries outside music_directory.
 */
export function mapLibraryRelToMpdUri(
  libraryRootPosix: string,
  mpdMusicDirPosix: string,
  libraryRelPath: string
): string {
  const libRoot = normalizePosixRoot(libraryRootPosix, "Raiz da biblioteca");
  const mpdRoot = normalizePosixRoot(mpdMusicDirPosix, "music_directory do MPD");

  if (!libraryRelPath || libraryRelPath.trim().length === 0) {
    throw new Error("Caminho relativo da faixa não pode ser vazio");
  }

  const relNormalized = libraryRelPath.trim().replace(/\\/g, "/");
  if (relNormalized.startsWith("/") || /^[a-zA-Z]:/.test(relNormalized)) {
    throw new Error("Caminho relativo da faixa não pode ser absoluto");
  }

  const rawRelSegments = relNormalized.split("/");
  if (rawRelSegments.some((seg) => seg === "..")) {
    throw new Error("Caminho relativo da faixa não pode conter '..'");
  }
  const relSegments = rawRelSegments.filter((seg) => seg.length > 0 && seg !== ".");
  if (relSegments.length === 0) {
    throw new Error("Caminho relativo da faixa não pode ser vazio");
  }

  const libParsed = splitRootSegments(libRoot);
  const mpdParsed = splitRootSegments(mpdRoot);

  if (
    libParsed.isAbsolutePosix !== mpdParsed.isAbsolutePosix ||
    libParsed.segments.length < mpdParsed.segments.length
  ) {
    throw new Error("Biblioteca fora do music_directory do MPD");
  }

  for (let i = 0; i < mpdParsed.segments.length; i += 1) {
    if (libParsed.segments[i] !== mpdParsed.segments[i]) {
      throw new Error("Biblioteca fora do music_directory do MPD");
    }
  }

  const subSegments = libParsed.segments.slice(mpdParsed.segments.length);
  return [...subSegments, ...relSegments].join("/");
}

export interface PlaybackEngine {
  getPlayerState(): Promise<PlayerState>;
  subscribePlayer?(onEvent: (state: PlayerState) => void): () => void;
  play(trackIds: string[], startIndex?: number): Promise<PlayerState>;
  enqueue(trackIds: string[], mode: EnqueueMode): Promise<QueueItem[]>;
  pause(): Promise<PlayerState>;
  resume(): Promise<PlayerState>;
  next(): Promise<PlayerState>;
  prev(): Promise<PlayerState>;
  seek(elapsedSec: number): Promise<PlayerState>;
  setVolume(volume: number): Promise<PlayerState>;
  setOptions(options: PlayerOptionsPatch): Promise<PlayerState>;
  restoreQueueOrder?(): Promise<PlayerState>;
  getQueue(): Promise<QueueItem[]>;
  moveQueueItem(fromPosition: number, toPosition: number): Promise<QueueItem[]>;
  removeQueueItem(position: number): Promise<QueueItem[]>;
  clearQueue(): Promise<QueueItem[]>;
  getMpdSettings(): Promise<MpdSettings>;
  saveMpdSettings(patch: MpdSettingsPatch): Promise<MpdSettings>;
  testMpdConnection(): Promise<MpdConnectionTestResult>;
}
