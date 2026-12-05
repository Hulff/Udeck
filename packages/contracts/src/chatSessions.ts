import { z } from "zod";
import { PersistedChatMessageSchema, stripCommandWords } from "./chatThread.js";

export const DEFAULT_CHAT_TITLE = "Nova conversa";
export const MAX_CHAT_SESSIONS = 5;
const MAX_CHAT_TITLE_LENGTH = 40;

export const ChatSessionRoleSchema = z.enum(["user", "app"]);
export type ChatSessionRole = z.infer<typeof ChatSessionRoleSchema>;

export const ChatSessionSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  messageCount: z.number().int().min(0),
});
export type ChatSession = z.infer<typeof ChatSessionSchema>;

export const ChatSessionMessageSchema = z.object({
  id: z.string().min(1),
  chatId: z.string().min(1),
  role: ChatSessionRoleSchema,
  content: z.string(),
  createdAt: z.string().min(1),
});
export type ChatSessionMessage = z.infer<typeof ChatSessionMessageSchema>;

export const ChatListParamsSchema = z.object({
  limit: z.number().int().min(1).max(200).optional(),
  cursor: z.string().nullable().optional(),
});
export type ChatListParams = z.infer<typeof ChatListParamsSchema>;

export const ChatListResponseSchema = z.object({
  items: z.array(ChatSessionSchema),
  nextCursor: z.string().nullable(),
  total: z.number().int().min(0),
});
export type ChatListResponse = z.infer<typeof ChatListResponseSchema>;

export const ChatDetailSchema = z.object({
  session: ChatSessionSchema,
  messages: z.array(ChatSessionMessageSchema),
  threadMessages: z.array(PersistedChatMessageSchema).optional(),
});
export type ChatDetail = z.infer<typeof ChatDetailSchema>;

export const ChatSessionJsonSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "ChatSession",
  type: "object",
  additionalProperties: false,
  required: ["id", "title", "createdAt", "updatedAt", "messageCount"],
  properties: {
    id: { type: "string", minLength: 1 },
    title: { type: "string", minLength: 1 },
    createdAt: { type: "string", minLength: 1 },
    updatedAt: { type: "string", minLength: 1 },
    messageCount: { type: "integer", minimum: 0 },
  },
} as const;

export const ChatMessageJsonSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "ChatSessionMessage",
  type: "object",
  additionalProperties: false,
  required: ["id", "chatId", "role", "content", "createdAt"],
  properties: {
    id: { type: "string", minLength: 1 },
    chatId: { type: "string", minLength: 1 },
    role: { type: "string", enum: ["user", "app"] },
    content: { type: "string" },
    createdAt: { type: "string", minLength: 1 },
  },
} as const;

const EXTRA_LEADING_PHRASES = [
  "can you download",
  "could you download",
  "gostaria de baixar",
  "gostaria de ouvir",
  "consegue baixar",
  "quero escutar",
  "bota pra tocar",
  "coloca pra tocar",
  "por gentileza",
  "pode baixar",
  "procura ai",
  "procura aí",
  "busca ai",
  "busca aí",
  "baixa ai",
  "baixa aí",
  "baixe ai",
  "baixe aí",
  "toca ai",
  "toca aí",
  "me traz",
  "escutar",
  "ouvir",
  "manda",
  "please",
  "toca",
  "olá",
  "ola",
  "ei",
  "oi",
];

const COMMAND_WORDS_WITH_PUNCT = [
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
  ...EXTRA_LEADING_PHRASES,
];

const TRAILING_FILLERS = ["por favor", "por gentileza", "pfv", "please"];

function stripLeadingSeparators(text: string): string {
  return text.replace(/^[\s.,:;!?~\-–—]+/u, "").trim();
}

function stripExtraCommandPrefixes(text: string): string {
  let current = text;
  const lower = current.toLowerCase();
  for (const phrase of COMMAND_WORDS_WITH_PUNCT) {
    if (lower === phrase) {
      return "";
    }
    if (lower.startsWith(phrase)) {
      const nextChar = current.slice(phrase.length, phrase.length + 1);
      if (/^[\s,:;!?\-–—]$/u.test(nextChar)) {
        return stripLeadingSeparators(current.slice(phrase.length));
      }
    }
  }
  return current;
}

function stripTrailingFillers(text: string): string {
  let current = text;
  let changed = true;
  while (changed) {
    changed = false;
    const trimmed = current.replace(/[\s,.;:!?]+$/u, "");
    const lower = trimmed.toLowerCase();
    for (const filler of TRAILING_FILLERS) {
      if (lower === filler) {
        return "";
      }
      if (lower.endsWith(filler)) {
        const beforeIdx = trimmed.length - filler.length - 1;
        if (beforeIdx >= 0 && /[\s,;:\-–—]/u.test(trimmed[beforeIdx])) {
          current = trimmed.slice(0, beforeIdx).replace(/[\s,;:\-–—]+$/u, "").trim();
          changed = true;
          break;
        }
      }
    }
  }
  return current;
}

/**
 * Deterministically derive a short, readable chat title from the first user message
 * without invoking any LLM, preserving capitalization and accents.
 */
export function generateChatTitle(firstMessage: string): string {
  if (!firstMessage) return DEFAULT_CHAT_TITLE;

  let current = firstMessage.replace(/\s+/gu, " ").trim();
  current = stripLeadingSeparators(current);
  if (!current) return DEFAULT_CHAT_TITLE;

  let previous = "";
  while (current && current !== previous) {
    previous = current;
    current = stripCommandWords(current);
    current = stripLeadingSeparators(current);
    current = stripExtraCommandPrefixes(current);
    current = stripLeadingSeparators(current);
  }

  current = stripTrailingFillers(current);
  current = current
    .replace(/([!?])\1+$/gu, "")
    .replace(/\.{2,}$/u, "")
    .replace(/[,;:\-–—]+$/u, "")
    .replace(/\s+/gu, " ")
    .trim();

  if (!current || !/[\p{L}\p{N}]/u.test(current)) {
    return DEFAULT_CHAT_TITLE;
  }

  if (current.length <= MAX_CHAT_TITLE_LENGTH) {
    return current;
  }

  let truncated: string;
  if (current[MAX_CHAT_TITLE_LENGTH] === " ") {
    truncated = current.slice(0, MAX_CHAT_TITLE_LENGTH).trimEnd();
  } else {
    const lastSpace = current.lastIndexOf(" ", MAX_CHAT_TITLE_LENGTH);
    if (lastSpace > 0) {
      truncated = current.slice(0, lastSpace).trimEnd();
    } else {
      truncated = current.slice(0, MAX_CHAT_TITLE_LENGTH);
    }
  }

  truncated = truncated.replace(/[\s\-–—,:;(\[{/]+$/u, "").trim();
  if (!truncated || !/[\p{L}\p{N}]/u.test(truncated)) {
    return DEFAULT_CHAT_TITLE;
  }

  return truncated;
}
