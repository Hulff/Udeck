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

export function isJobYoutubeAuthFailed(job: DownloadJob): boolean {
  if (job.status !== "failed" && job.status !== "error") return false;
  if (isYoutubeAuthError(getJobErrorMessage(job))) return true;
  return (job.log_tail ?? []).some((line) => isYoutubeAuthError(line));
}

export async function retryAllAuthFailedJobs(
  jobs: DownloadJob[],
  status: YtdlpCookiesStatus,
  retryJob: (jobId: string) => Promise<unknown>,
  priorityJobId?: string,
): Promise<number> {
  if (
    !status.configured ||
    status.cancelled ||
    status.sessionCheckStatus === "rejected" ||
    status.sessionCheckStatus === "ytdlp_error"
  ) {
    return 0;
  }
  const seen = new Set<string>();
  const targets: DownloadJob[] = [];

  if (priorityJobId) {
    const priorityJob = jobs.find(
      (job) =>
        job.job_id === priorityJobId &&
        (job.status === "failed" || job.status === "error"),
    );
    if (priorityJob) {
      seen.add(priorityJob.job_id);
      targets.push(priorityJob);
    }
  }

  for (const job of jobs) {
    if (seen.has(job.job_id)) continue;
    if (isJobYoutubeAuthFailed(job)) {
      seen.add(job.job_id);
      targets.push(job);
    }
  }

  for (const job of targets) {
    await retryJob(job.job_id);
  }
  return targets.length;
}
