import { z } from "zod";
import { normalizeText } from "./rules.js";
import { ReviewReasonSchema, type ReviewReason } from "./schemas.js";

export const ChatContextSchema = z.object({
  artist: z.string().nullable().optional(),
  album: z.string().nullable().optional(),
  year: z.number().int().nullable().optional(),
  preferLive: z.boolean().nullable().optional(),
});
export type ChatContext = z.infer<typeof ChatContextSchema>;

export const ChatCandidateSnapshotSchema = z.object({
  id: z.string(),
  title: z.string(),
  artist: z.string(),
  durationSec: z.number().nullable(),
  similarity: z.number().min(0).max(1),
  coverRef: z.string().nullable().optional(),
});
export type ChatCandidateSnapshot = z.infer<typeof ChatCandidateSnapshotSchema>;

export const ChatEventActorSchema = z.enum(["user", "system", "engine"]);
export type ChatEventActor = z.infer<typeof ChatEventActorSchema>;

const ChatEventBase = {
  id: z.string().min(1),
  chatId: z.string().min(1),
  ts: z.string().min(1),
  actor: ChatEventActorSchema,
  refMessageId: z.string().optional(),
  refJobId: z.string().optional(),
};

export const ChatEventSchema = z.discriminatedUnion("type", [
  z.object({
    ...ChatEventBase,
    type: z.literal("search_performed"),
    payload: z.object({ query: z.string(), normalizedQuery: z.string(), mode: z.string().nullable().optional() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("candidates_shown"),
    payload: z.object({ candidates: z.array(ChatCandidateSnapshotSchema).max(10) }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("candidate_selected"),
    payload: z.object({ chosenId: z.string(), position: z.number().int().min(0), title: z.string().optional() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("none_of_these"),
    payload: z.object({ rejectedIds: z.array(z.string()) }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("search_refined"),
    payload: z.object({ query: z.string(), excludedCount: z.number().int().min(0).optional() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("context_changed"),
    payload: z.object({ before: ChatContextSchema, after: ChatContextSchema }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("similarity_warning"),
    payload: z.object({ trackTitle: z.string(), acknowledged: z.boolean().optional() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("already_in_library"),
    payload: z.object({ trackTitle: z.string() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("plan_proposed"),
    payload: z.object({ planKind: z.string(), title: z.string() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("plan_confirmed"),
    payload: z.object({ planKind: z.string(), title: z.string() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("plan_cancelled"),
    payload: z.object({ planKind: z.string(), title: z.string().optional() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("download_queued"),
    payload: z.object({ query: z.string(), format: z.string().optional(), attempt: z.number().int().min(1).optional() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("download_started"),
    payload: z.object({ query: z.string(), attempt: z.number().int().min(1).optional() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("download_completed"),
    payload: z.object({ query: z.string(), relativePath: z.string().optional() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("download_failed"),
    payload: z.object({
      query: z.string(),
      errorCode: z.string(),
      errorMessage: z.string(),
      attempt: z.number().int().min(1),
    }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("download_retried"),
    payload: z.object({ query: z.string(), attempt: z.number().int().min(1) }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("download_skipped"),
    payload: z.object({ query: z.string() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("download_cancelled"),
    payload: z.object({ query: z.string() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("review_required"),
    payload: z
      .object({
        jobId: z.string().min(1),
        reason: ReviewReasonSchema,
        trackTitle: z.string().optional(),
        message: z.string().optional(),
      })
      .strict(),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("batch_summary"),
    payload: z.object({ batchId: z.string(), completed: z.number().int().min(0), total: z.number().int().min(0), failed: z.number().int().min(0) }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("tags_edited"),
    payload: z.object({ trackId: z.string(), fields: z.array(z.string()) }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("file_trashed"),
    payload: z.object({ relativePath: z.string() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("undo_applied"),
    payload: z.object({ activityId: z.string() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("mode_changed"),
    payload: z.object({ mode: z.string() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("llm_fallback"),
    payload: z.object({ reason: z.string() }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("playback_started"),
    payload: z.object({
      trackIds: z.array(z.string().min(1)).min(1),
      count: z.number().int().min(1),
      title: z.string().optional(),
    }),
  }),
  z.object({
    ...ChatEventBase,
    type: z.literal("playback_enqueued"),
    payload: z.object({
      trackIds: z.array(z.string().min(1)).min(1),
      count: z.number().int().min(1),
      mode: z.enum(["end", "next"]),
    }),
  }),
]);
export type ChatEvent = z.infer<typeof ChatEventSchema>;

export const ChatEventsResponseSchema = z.object({
  items: z.array(ChatEventSchema),
  nextCursor: z.string().nullable(),
  context: ChatContextSchema,
});
export type ChatEventsResponse = z.infer<typeof ChatEventsResponseSchema>;

export const ChatContextJsonSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "ChatContext",
  type: "object",
  properties: {
    artist: { type: ["string", "null"] },
    album: { type: ["string", "null"] },
    year: { type: ["integer", "null"] },
    preferLive: { type: ["boolean", "null"] },
  },
} as const;

export const ChatEventJsonSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "ChatEvent",
  type: "object",
  required: ["id", "chatId", "ts", "type", "actor", "payload"],
  properties: {
    id: { type: "string" },
    chatId: { type: "string" },
    ts: { type: "string" },
    type: { type: "string" },
    actor: { type: "string", enum: ["user", "system", "engine"] },
    payload: { type: "object" },
    refMessageId: { type: "string" },
    refJobId: { type: "string" },
  },
} as const;

export function applyChatContextToQuery(query: string, ctx?: ChatContext | null): string {
  const base = query.trim();
  if (!ctx) return base;
  const normBase = normalizeText(base);
  const parts = base ? [base] : [];

  const artist = ctx.artist?.trim();
  if (artist && !normBase.includes(normalizeText(artist))) {
    parts.push(artist);
  }
  const album = ctx.album?.trim();
  if (album && !normBase.includes(normalizeText(album))) {
    parts.push(album);
  }
  if (ctx.year && !normBase.includes(String(ctx.year))) {
    parts.push(String(ctx.year));
  }
  if (ctx.preferLive === true && !normBase.includes("live") && !normBase.includes("ao vivo")) {
    parts.push("ao vivo");
  }
  return parts.join(" ").trim();
}

export function filterRejectedCandidates<T extends { id: string }>(
  items: T[],
  rejectedIds: Set<string> | string[]
): T[] {
  const rejected = rejectedIds instanceof Set ? rejectedIds : new Set(rejectedIds);
  if (rejected.size === 0) return items;
  return items.filter((item) => !rejected.has(item.id));
}

const REVIEW_REASON_LABELS_PT_BR: Record<ReviewReason, string> = {
  no_confident_match: "Revisão necessária: nenhuma opção confiável encontrada",
  ambiguous: "Revisão necessária: escolha a melhor opção",
  already_in_library: "Revisão necessária: faixa já está na biblioteca",
  duration_mismatch: "Revisão necessária: duração diferente da esperada",
};

export function formatChatEventPtBr(event: ChatEvent): { label: string; detail?: string } {
  switch (event.type) {
    case "search_performed":
      return { label: `Busca: “${event.payload.query}”` };
    case "candidates_shown":
      return { label: `${event.payload.candidates.length} opções exibidas` };
    case "candidate_selected":
      return { label: `Opção #${event.payload.position + 1} escolhida`, detail: event.payload.title };
    case "none_of_these":
      return { label: `“Nenhum destes” (${event.payload.rejectedIds.length} descartadas)` };
    case "search_refined":
      return { label: `Busca refinada: “${event.payload.query}”` };
    case "context_changed":
      return {
        label: "Contexto atualizado",
        detail: event.payload.after.artist ? `Artista: ${event.payload.after.artist}` : "Filtros de contexto limpos",
      };
    case "similarity_warning":
      return { label: "Aviso de faixa parecida na biblioteca", detail: event.payload.trackTitle };
    case "already_in_library":
      return { label: "Já está na biblioteca", detail: event.payload.trackTitle };
    case "plan_proposed":
      return { label: `Plano proposto: ${event.payload.title}` };
    case "plan_confirmed":
      return { label: `Plano confirmado: ${event.payload.title}` };
    case "plan_cancelled":
      return { label: "Plano cancelado" };
    case "download_queued":
      return { label: `Na fila: ${event.payload.query}` };
    case "download_started":
      return { label: `Baixando: ${event.payload.query}` };
    case "download_completed":
      return { label: `Concluído: ${event.payload.query}` };
    case "download_failed":
      return {
        label: `Falhou (tentativa ${event.payload.attempt}): ${event.payload.query}`,
        detail: `${event.payload.errorCode}: ${event.payload.errorMessage}`,
      };
    case "download_retried":
      return { label: `Nova tentativa (#${event.payload.attempt}): ${event.payload.query}` };
    case "download_skipped":
      return { label: `Ignorada: ${event.payload.query}` };
    case "download_cancelled":
      return { label: `Cancelado: ${event.payload.query}` };
    case "review_required": {
      const label = REVIEW_REASON_LABELS_PT_BR[event.payload.reason];
      const parts = [event.payload.trackTitle?.trim(), event.payload.message?.trim()].filter(
        (part): part is string => Boolean(part)
      );
      return parts.length > 0 ? { label, detail: parts.join(" · ") } : { label };
    }
    case "batch_summary":
      return { label: `Resumo do lote: ${event.payload.completed}/${event.payload.total} baixadas` };
    case "tags_edited":
      return { label: "Tags editadas" };
    case "file_trashed":
      return { label: "Movido para .trash", detail: event.payload.relativePath };
    case "undo_applied":
      return { label: "Ação desfeita" };
    case "mode_changed":
      return { label: `Modo alterado: ${event.payload.mode}` };
    case "llm_fallback":
      return { label: "Fallback sem modelo", detail: event.payload.reason };
    case "playback_started":
      return {
        label:
          event.payload.count === 1
            ? "Reprodução iniciada"
            : `Reprodução iniciada (${event.payload.count} faixas)`,
        detail: event.payload.title,
      };
    case "playback_enqueued":
      return {
        label:
          event.payload.mode === "next"
            ? event.payload.count === 1
              ? "Adicionada a seguir"
              : `${event.payload.count} faixas adicionadas a seguir`
            : event.payload.count === 1
              ? "Adicionada à fila"
              : `${event.payload.count} faixas adicionadas à fila`,
      };
  }
}
