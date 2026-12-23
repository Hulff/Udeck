import { getJobErrorMessage, type DownloadJob, type YtdlpCookiesStatus } from "@udeck/contracts";

export const YOUTUBE_AUTH_FRIENDLY_MESSAGE =
  "O YouTube solicitou autenticação (cookies ausentes ou expirados). Configure ou atualize seu arquivo cookies.txt em Configurações → Cookies do YouTube.";

const YOUTUBE_AUTH_PATTERNS = [
  "please sign in",
  "sign in to confirm",
  "precondition check failed",
  "confirm you're not a bot",
  "confirm you’re not a bot",
  "not a bot",
  "cookies are no longer valid",
  "login_required",
  "age-restricted",
];

export function isYoutubeAuthError(message: string | null | undefined): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return YOUTUBE_AUTH_PATTERNS.some((pattern) => lower.includes(pattern));
}

export async function retryAllAuthFailedJobs(
  jobs: DownloadJob[],
  status: YtdlpCookiesStatus,
  retryJob: (jobId: string) => Promise<unknown>,
): Promise<number> {
  if (!status.configured || status.cancelled) {
    return 0;
  }
  const targets = jobs.filter(
    (job) =>
      (job.status === "failed" || job.status === "error") &&
      isYoutubeAuthError(getJobErrorMessage(job)),
  );
  for (const job of targets) {
    await retryJob(job.job_id);
  }
  return targets.length;
}
