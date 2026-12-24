import { z } from "zod";
import { normalizeText } from "./rules.js";
import {
  AlbumCandidateSchema,
  ArtistCandidateSchema,
  IntentExplainedEventSchema,
  IntentModeSchema,
  SearchResultSchema,
  type AlbumCandidate,
  type ArtistCandidate,
  type ClarificationOption,
  type IntentExplainedEvent,
  type IntentMode,
  type SearchResult,
} from "./schemas.js";

export const AppTurnStatusSchema = z.enum([
  "pending",
  "confirmed",
  "cancelled",
  "expired",
  "failed",
]);
export type AppTurnStatus = z.infer<typeof AppTurnStatusSchema>;

export const ChatPlanKindSchema = z.enum([
  "download",
  "retry",
  "album",
  "latest",
  "duplicates",
  "remove_index",
  "cancel_batch",
  "clear_chat",
]);
export type ChatPlanKind = z.infer<typeof ChatPlanKindSchema>;

export interface UserChatMessage {
  id: string;
  role: "user";
  text: string;
  mode: IntentMode | null;
  timestamp: string;
}

export interface AppIntentSlotsHint {
  artist?: string;
  exclude?: number[];
  include?: number[];
  range?: [number, number];
  inferred?: string[];
  diagId?: string;
  source?: "mode" | "rules" | "llm" | "default";
}

export interface AppLatestChoice {
  artist: ArtistCandidate;
  kind?: "tracks" | "albums";
  count?: number;
  inferredSlots: string[];
  proposalSource?: "mode" | "rules" | "llm" | "default";
}

export interface AppClarificationChoice {
  question: string;
  options: ClarificationOption[];
  originalText: string;
  type?: "latest_kind";
}

export interface AppBatchOutcome {
  batchId: string;
  title: string;
  status: "running" | "completed" | "completed_with_errors";
  total: number;
  completed: number;
  failed: number;
  skipped: number;
  failedJobs: Array<{ jobId: string; query: string; errorMessage: string }>;
}

export type AppIntentSummaryChipKey = "artist" | "track" | "tracks" | "album" | "kind" | "count" | "exclude";
export interface AppIntentSummary {
  chips: Array<{ key: AppIntentSummaryChipKey; label: string; value: string }>;
  steps: Array<{ key: "intent" | "catalog" | "library" | "plan"; label: string; detail?: string; durationMs?: number }>;
  explanationEvent?: IntentExplainedEvent;
  durationMs?: number;
}

export const ChatMessageSourceSchema = z.object({
  id: z.string(),
  provider: z.enum(["youtube", "musicbrainz"]),
  label: z.string(),
  detail: z.string().optional(),
});
export type ChatMessageSource = z.infer<typeof ChatMessageSourceSchema>;

export interface AppChatMessage {
  id: string;
  role: "app";
  requestId: string;
  userMessageId: string;
  text: string;
  mode: IntentMode | null;
  normalizedQuery: string;
  command: string;
  timestamp: string;
  status: AppTurnStatus;
  collapsed: boolean;
  summary: string;
  outcome?: string;
  loading?: boolean;
  results?: SearchResult[];
  irrelevantResults?: SearchResult[];
  showAnyway?: boolean;
  emptyQueryPrompt?: boolean;
  unsupportedModeMessage?: string;
  errorMessage?: string;
  albumCandidates?: AlbumCandidate[];
  albumOtherCandidates?: AlbumCandidate[];
  albumArtists?: string[];
  showOtherTypes?: boolean;
  artistCandidates?: ArtistCandidate[];
  artistFuzzyFallback?: boolean;
  pendingLatestChoice?: AppLatestChoice | null;
  pendingClarification?: AppClarificationChoice | null;
  planKind?: ChatPlanKind;
  planTitle?: string;
  planMeta?: Record<string, string | number | boolean | null>;
  intentSlotsHint?: AppIntentSlotsHint;
  canReopen?: boolean;
  chosenCandidateId?: string;
  batchOutcome?: AppBatchOutcome;
  reasoning?: string | null;
  reasoningDurationMs?: number | null;
  suggestedQuery?: string;
  actionSummary?: AppIntentSummary;
  sources?: Array<{ id: string; provider: "youtube" | "musicbrainz"; label: string; detail?: string }>;
}

export type ChatMessage = UserChatMessage | AppChatMessage;

export const PersistedChatMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "app"]),
  text: z.string(),
  mode: IntentModeSchema.nullable().optional(),
  timestamp: z.string(),
  requestId: z.string().optional(),
  userMessageId: z.string().optional(),
  normalizedQuery: z.string().optional(),
  command: z.string().optional(),
  status: AppTurnStatusSchema.optional(),
  collapsed: z.boolean().optional(),
  summary: z.string().optional(),
  outcome: z.string().optional(),
  emptyQueryPrompt: z.boolean().optional(),
  unsupportedModeMessage: z.string().optional(),
  planKind: ChatPlanKindSchema.optional(),
  planTitle: z.string().optional(),
  canReopen: z.boolean().optional(),
  chosenCandidateId: z.string().optional(),
  reasoning: z.string().nullable().optional(),
  reasoningDurationMs: z.number().int().nullable().optional(),
  actionSummary: z.object({
    chips: z.array(z.object({ key: z.enum(["artist", "track", "tracks", "album", "kind", "count", "exclude"]), label: z.string(), value: z.string() }).strict()),
    steps: z.array(z.object({ key: z.enum(["intent", "catalog", "library", "plan"]), label: z.string(), detail: z.string().optional(), durationMs: z.number().int().nonnegative().optional() }).strict()),
    explanationEvent: IntentExplainedEventSchema.optional(),
    durationMs: z.number().int().nonnegative().optional(),
  }).strict().optional(),
  sources: z.array(ChatMessageSourceSchema).optional(),
});
export type PersistedChatMessage = z.infer<typeof PersistedChatMessageSchema>;

export const ChatThreadSchema = z.object({
  id: z.string(),
  title: z.string(),
  archived: z.boolean(),
  created_at: z.union([z.number().int(), z.string()]),
  updated_at: z.union([z.number().int(), z.string()]),
  messages: z.array(PersistedChatMessageSchema),
});
export type ChatThread = z.infer<typeof ChatThreadSchema>;

export const ChatStateResponseSchema = z.object({
  active: ChatThreadSchema.nullable(),
  archived: z.array(ChatThreadSchema),
});
export type ChatStateResponse = z.infer<typeof ChatStateResponseSchema>;

const COMMAND_PREFIXES = [
  "i want to download",
  "please download",
  "quero baixar",
  "quero ouvir",
  "me baixa",
  "me mostra",
  "por favor",
  "procurar",
  "procura",
  "download",
  "buscar",
  "busca",
  "baixar",
  "baixe",
  "baixa",
  "tocar",
  "pfv",
];

/** Strip leading conversational command phrases before querying or relevance-checking. */
export function stripCommandWords(raw: string): string {
  let current = (raw ?? "").trim();
  if (!current) return "";
  let changed = true;
  while (changed) {
    changed = false;
    const lower = current.toLowerCase();
    for (const prefix of COMMAND_PREFIXES) {
      if (lower === prefix) {
        current = "";
        changed = true;
        break;
      }
      if (lower.startsWith(`${prefix} `)) {
        current = current.slice(prefix.length).trim();
        changed = true;
        break;
      }
    }
  }
  return current;
}

const STOP_TOKENS = new Set([
  "de",
  "da",
  "do",
  "dos",
  "das",
  "e",
  "o",
  "a",
  "os",
  "as",
  "the",
  "and",
  "of",
  "in",
  "on",
  "to",
  "for",
  "by",
  "audio",
  "official",
  "video",
  "music",
]);

function bigrams(s: string): string[] {
  if (s.length < 2) return s ? [s] : [];
  const out: string[] = [];
  for (let i = 0; i < s.length - 1; i++) {
    out.push(s.slice(i, i + 2));
  }
  return out;
}

function diceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) {
    return Math.min(a.length, b.length) / Math.max(a.length, b.length) >= 0.45 ? 0.9 : 0;
  }
  const ba = bigrams(a);
  const bb = bigrams(b);
  if (!ba.length || !bb.length) return 0;
  const counts = new Map<string, number>();
  for (const bg of ba) counts.set(bg, (counts.get(bg) ?? 0) + 1);
  let overlap = 0;
  for (const bg of bb) {
    const c = counts.get(bg) ?? 0;
    if (c > 0) {
      overlap++;
      counts.set(bg, c - 1);
    }
  }
  return (2 * overlap) / (ba.length + bb.length);
}

/** Check whether a search candidate shares meaningful tokens or fuzzy similarity with the normalized query. */
export function isResultRelevant(
  query: string,
  result: { title: string; channel: string },
  threshold = 0.55,
): boolean {
  const qNorm = normalizeText(stripCommandWords(query) || query);
  const candNorm = normalizeText(`${result.title} ${result.channel}`);
  if (!qNorm || !candNorm) return false;
  if (candNorm.includes(qNorm)) return true;

  const qTokens = qNorm
    .split(" ")
    .filter((t) => t.length >= 2 && !STOP_TOKENS.has(t));
  const cTokens = candNorm
    .split(" ")
    .filter((t) => t.length >= 2 && !STOP_TOKENS.has(t));
  const targetTokens = qTokens.length ? qTokens : qNorm.split(" ").filter(Boolean);
  if (!targetTokens.length || !cTokens.length) return false;

  let matched = 0;
  for (const qt of targetTokens) {
    if (cTokens.some((ct) => ct === qt || ct.includes(qt) || qt.includes(ct) || diceSimilarity(qt, ct) >= threshold)) {
      matched++;
    }
  }
  if (matched > 0) {
    return matched / targetTokens.length >= Math.min(0.5, threshold);
  }
  return diceSimilarity(qNorm, candNorm) >= threshold;
}

export function filterRelevantResults(
  query: string,
  results: SearchResult[],
  threshold = 0.55,
): { relevant: SearchResult[]; irrelevant: SearchResult[] } {
  const relevant: SearchResult[] = [];
  const irrelevant: SearchResult[] = [];
  for (const item of results) {
    if (isResultRelevant(query, item, threshold)) relevant.push(item);
    else irrelevant.push(item);
  }
  return { relevant, irrelevant };
}

/** Keep only compact summaries/metadata for local storage, enforcing message cap and retention age. */
export function sanitizeMessagesForPersistence(
  messages: ChatMessage[],
  maxMessages = 200,
  maxAgeDays = 30,
  nowMs = Date.now(),
): PersistedChatMessage[] {
  const cutoffMs = nowMs - Math.max(1, maxAgeDays) * 86_400_000;
  const filtered = messages.filter((msg) => {
    const parsed = Date.parse(msg.timestamp);
    return Number.isNaN(parsed) || parsed >= cutoffMs;
  });
  const sliced = filtered.slice(-Math.max(1, maxMessages));
  return sliced.map((msg): PersistedChatMessage => {
    if (msg.role === "user") {
      return {
        id: msg.id,
        role: "user",
        text: msg.text,
        mode: msg.mode,
        timestamp: msg.timestamp,
      };
    }
    return {
      id: msg.id,
      role: "app",
      text: msg.text,
      mode: msg.mode,
      timestamp: msg.timestamp,
      requestId: msg.requestId,
      userMessageId: msg.userMessageId,
      normalizedQuery: msg.normalizedQuery,
      command: msg.command,
      status: msg.status,
      collapsed: msg.collapsed,
      summary: msg.summary,
      outcome: msg.outcome,
      emptyQueryPrompt: msg.emptyQueryPrompt,
      unsupportedModeMessage: msg.unsupportedModeMessage,
      planKind: msg.planKind,
      planTitle: msg.planTitle,
      canReopen: msg.canReopen,
      ...(msg.reasoning ? { reasoning: msg.reasoning, reasoningDurationMs: msg.reasoningDurationMs ?? null } : {}),
      ...(msg.actionSummary ? { actionSummary: msg.actionSummary } : {}),
      ...(msg.sources?.length
        ? {
            sources: msg.sources.map((s) => ({
              id: s.id,
              provider: s.provider,
              label: s.label,
              ...(s.detail ? { detail: s.detail } : {}),
            })),
          }
        : {}),
    };
  });
}

/** Restore persisted turns, expiring any previously pending interactive cards cleanly. */
export function restorePersistedMessages(persisted: PersistedChatMessage[]): ChatMessage[] {
  return persisted.map((item): ChatMessage => {
    if (item.role === "user") {
      return {
        id: item.id,
        role: "user",
        text: item.text,
        mode: item.mode ?? null,
        timestamp: item.timestamp,
      };
    }
    const wasPending = !item.status || item.status === "pending";
    const status: AppTurnStatus = wasPending ? "expired" : item.status!;
    const nq = item.normalizedQuery ?? "";
    const expiredSummary =
      item.planTitle
        ? `Plano expirado · ${item.planTitle}`
        : nq
          ? `Busca expirada · “${nq}”`
          : "Sessão anterior expirada";
    return {
      id: item.id,
      role: "app",
      requestId: item.requestId ?? item.id,
      userMessageId: item.userMessageId ?? "",
      text: item.text,
      mode: item.mode ?? null,
      normalizedQuery: nq,
      command: item.command ?? "",
      timestamp: item.timestamp,
      status,
      collapsed: true,
      summary: wasPending ? expiredSummary : (item.summary || item.outcome || item.text),
      outcome: item.outcome,
      emptyQueryPrompt: item.emptyQueryPrompt,
      unsupportedModeMessage: item.unsupportedModeMessage,
      planKind: item.planKind,
      planTitle: item.planTitle,
      canReopen: Boolean(nq || item.planTitle) && !item.emptyQueryPrompt && !item.unsupportedModeMessage,
      ...(item.reasoning ? { reasoning: item.reasoning, reasoningDurationMs: item.reasoningDurationMs ?? null } : {}),
      ...(item.actionSummary ? { actionSummary: item.actionSummary } : {}),
      ...(item.sources?.length ? { sources: item.sources } : {}),
    };
  });
}

// Keep unused schema imports referenced so tree-shakers / tsc check contract parity cleanly.
export const _CHAT_SCHEMA_REFS = {
  AlbumCandidateSchema,
  ArtistCandidateSchema,
  SearchResultSchema,
};
