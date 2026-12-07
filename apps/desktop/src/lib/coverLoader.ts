export interface CoverAuthConfig {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
}

interface StoredCoverAuth {
  token: string;
  fetch?: typeof fetch;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const LOOPBACK_COVER_PATH_RE = /^\/api\/.+\/cover$/i;
const FORBIDDEN_TOKEN_QUERY_RE = /[?&](token|access_token|auth|key|secret)=/i;

const authByOrigin = new Map<string, StoredCoverAuth>();
const resolvedCache = new Map<string, string>();
const inFlightCache = new Map<string, Promise<string | null>>();
let cacheGeneration = 0;

function parseLoopbackCoverUrl(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes("..") || FORBIDDEN_TOKEN_QUERY_RE.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" || !LOOPBACK_HOSTS.has(parsed.hostname)) {
      return null;
    }
    if (!LOOPBACK_COVER_PATH_RE.test(parsed.pathname)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function revokeObjectUrlSafely(objectUrl: string): void {
  try {
    if (typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    // Ignore revoke errors in test or restricted environments.
  }
}

/** Register bearer credentials for a loopback sidecar API origin. */
export function registerCoverAuthProvider(config: CoverAuthConfig): void {
  const token = config.token?.trim();
  if (!token) return;
  try {
    const parsed = new URL(config.baseUrl.trim());
    if (parsed.protocol !== "http:" || !LOOPBACK_HOSTS.has(parsed.hostname)) {
      return;
    }
    const previous = authByOrigin.get(parsed.origin);
    if (previous && previous.token !== token) {
      for (const [cachedUrl, objectUrl] of resolvedCache.entries()) {
        if (cachedUrl.startsWith(`${parsed.origin}/`)) {
          revokeObjectUrlSafely(objectUrl);
          resolvedCache.delete(cachedUrl);
        }
      }
    }
    authByOrigin.set(parsed.origin, { token, fetch: config.fetch });
  } catch {
    // Ignore non-URL base paths such as the same-origin /local-api proxy.
  }
}

/** Clear all registered loopback cover auth providers (intended for tests). */
export function clearCoverAuthProviders(): void {
  authByOrigin.clear();
}

/** Return true for loopback `/api/.../cover` URLs when bearer auth is registered for that origin. */
export function needsAuthenticatedCoverFetch(url: string): boolean {
  const parsed = parseLoopbackCoverUrl(url);
  if (!parsed) return false;
  return authByOrigin.has(parsed.origin);
}

/** Synchronously read a cached `blob:` URL for a cover if already loaded. */
export function getCachedCoverObjectUrl(url: string): string | null {
  return resolvedCache.get(url) ?? null;
}

/** Fetch an authenticated loopback cover image and cache its `blob:` URL in memory. */
export async function loadCoverObjectUrl(url: string): Promise<string | null> {
  const parsed = parseLoopbackCoverUrl(url);
  if (!parsed) return null;

  const auth = authByOrigin.get(parsed.origin);
  if (!auth) return null;

  const normalizedUrl = parsed.toString();
  const cached = resolvedCache.get(url) ?? resolvedCache.get(normalizedUrl);
  if (cached) return cached;

  const existingInFlight = inFlightCache.get(url);
  if (existingInFlight) return existingInFlight;

  const generation = cacheGeneration;
  const fetchImpl = auth.fetch ?? globalThis.fetch;

  const promise = (async (): Promise<string | null> => {
    try {
      const response = await fetchImpl.call(globalThis, url, {
        headers: {
          Authorization: `Bearer ${auth.token}`,
        },
      });
      if (!response.ok) return null;

      const contentType =
        (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
      if (!contentType.startsWith("image/")) return null;

      const blob = await response.blob();
      if (typeof URL.createObjectURL !== "function") return null;
      const objectUrl = URL.createObjectURL(blob);
      if (!objectUrl) return null;

      if (generation !== cacheGeneration) {
        revokeObjectUrlSafely(objectUrl);
        return null;
      }

      resolvedCache.set(url, objectUrl);
      return objectUrl;
    } catch {
      return null;
    } finally {
      if (generation === cacheGeneration) {
        inFlightCache.delete(url);
      }
    }
  })();

  inFlightCache.set(url, promise);
  return promise;
}

/** Revoke cached cover `blob:` URLs and clear in-memory caches. */
export function clearCoverCache(): void {
  cacheGeneration += 1;
  for (const objectUrl of resolvedCache.values()) {
    revokeObjectUrlSafely(objectUrl);
  }
  resolvedCache.clear();
  inFlightCache.clear();
}
