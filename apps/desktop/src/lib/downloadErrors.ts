import { getJobErrorMessage, type DownloadJob } from "@udeck/contracts";
import { isYoutubeAuthError, YOUTUBE_AUTH_FRIENDLY_MESSAGE } from "./youtubeErrors";

export const NETWORK_ERROR_FRIENDLY_MESSAGE = "Sem conexão";

const NETWORK_ERROR_PATTERNS = [
  "[errno 7]",
  "no address associated with hostname",
  "enotfound",
  "eai_again",
  "econnrefused",
  "econnreset",
  "etimedout",
  "enetunreach",
  "ehostunreach",
  "err_internet_disconnected",
  "err_name_not_resolved",
  "temporary failure in name resolution",
  "getaddrinfo",
  "failed to fetch",
  "network",
  "offline",
];

export interface ClassifiedDownloadError {
  friendlyMessage: string | null;
  rawMessage: string | null;
  isNetworkError: boolean;
  isAuthError: boolean;
  hasDetails: boolean;
}

export function isNetworkDownloadError(message: string | null | undefined): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return NETWORK_ERROR_PATTERNS.some((pattern) => lower.includes(pattern));
}

export function isJobNetworkError(job: DownloadJob): boolean {
  if (job.status !== "failed" && job.status !== "error") return false;
  if (isNetworkDownloadError(getJobErrorMessage(job))) return true;
  return (job.log_tail ?? []).some((line) => isNetworkDownloadError(line));
}

export function classifyDownloadError(rawError: string | null | undefined): ClassifiedDownloadError {
  const trimmed = rawError?.trim() || null;
  if (!trimmed) {
    return {
      friendlyMessage: null,
      rawMessage: null,
      isNetworkError: false,
      isAuthError: false,
      hasDetails: false,
    };
  }
  const isAuthError = isYoutubeAuthError(trimmed);
  if (isAuthError) {
    return {
      friendlyMessage: YOUTUBE_AUTH_FRIENDLY_MESSAGE,
      rawMessage: trimmed,
      isNetworkError: false,
      isAuthError: true,
      hasDetails: trimmed !== YOUTUBE_AUTH_FRIENDLY_MESSAGE,
    };
  }
  const isNetworkError = isNetworkDownloadError(trimmed);
  if (isNetworkError) {
    return {
      friendlyMessage: NETWORK_ERROR_FRIENDLY_MESSAGE,
      rawMessage: trimmed,
      isNetworkError: true,
      isAuthError: false,
      hasDetails: trimmed !== NETWORK_ERROR_FRIENDLY_MESSAGE,
    };
  }
  return {
    friendlyMessage: trimmed,
    rawMessage: trimmed,
    isNetworkError: false,
    isAuthError: false,
    hasDetails: false,
  };
}

export async function retryNetworkFailedJobs(
  jobs: DownloadJob[],
  retryJob: (jobId: string) => Promise<unknown>,
): Promise<number> {
  const targets = jobs.filter((job) => isJobNetworkError(job));
  let retried = 0;
  for (const job of targets) {
    try {
      await retryJob(job.job_id);
      retried += 1;
    } catch {
      // Keep remaining network-failed jobs eligible for subsequent retries.
    }
  }
  return retried;
}

export function registerOnlineAutoRetry(
  getJobs: () => DownloadJob[],
  retryJob: (jobId: string) => Promise<unknown>,
): () => void {
  const handleOnline = () => {
    void retryNetworkFailedJobs(getJobs(), retryJob);
  };
  window.addEventListener("online", handleOnline);
  return () => {
    window.removeEventListener("online", handleOnline);
  };
}
