export class MusicFolderRequiredError extends Error {
  readonly code = "MUSIC_FOLDER_REQUIRED" as const;
  readonly reason: string;

  constructor(reason: string, message: string) {
    super(message);
    this.name = "MusicFolderRequiredError";
    this.reason = reason;
  }
}

export class FolderRecoveryCancelledError extends Error {
  readonly code = "MUSIC_FOLDER_RECOVERY_CANCELLED" as const;

  constructor(message = "Seleção da pasta de músicas cancelada.") {
    super(message);
    this.name = "FolderRecoveryCancelledError";
  }
}

const MUSIC_FOLDER_REQUIRED_RE = /MUSIC_FOLDER_REQUIRED:([^:]+):([\s\S]*)/;

export function parseMusicFolderRequiredError(err: unknown): MusicFolderRequiredError | null {
  if (err instanceof MusicFolderRequiredError) {
    return err;
  }
  if (err && typeof err === "object") {
    const rec = err as Record<string, unknown>;
    if (rec.code === "MUSIC_FOLDER_REQUIRED") {
      const reason = typeof rec.reason === "string" && rec.reason.trim() ? rec.reason.trim() : "not_configured";
      const message =
        typeof rec.message === "string" && rec.message.trim()
          ? rec.message.trim()
          : "Configure uma pasta de músicas válida para continuar.";
      return new MusicFolderRequiredError(reason, message);
    }
  }
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : err && typeof err === "object" && typeof (err as Record<string, unknown>).message === "string"
          ? String((err as Record<string, unknown>).message)
          : "";
  if (!raw) return null;
  const match = raw.match(MUSIC_FOLDER_REQUIRED_RE);
  if (!match) return null;
  const reason = (match[1] ?? "not_configured").trim() || "not_configured";
  const message = (match[2] ?? "").trim() || "Configure uma pasta de músicas válida para continuar.";
  return new MusicFolderRequiredError(reason, message);
}

export function isMusicFolderRequiredError(err: unknown): err is MusicFolderRequiredError {
  return parseMusicFolderRequiredError(err) !== null;
}

export function isFolderRecoveryCancelledError(err: unknown): err is FolderRecoveryCancelledError {
  if (err instanceof FolderRecoveryCancelledError) return true;
  return Boolean(
    err && typeof err === "object" && (err as { code?: unknown }).code === "MUSIC_FOLDER_RECOVERY_CANCELLED",
  );
}
