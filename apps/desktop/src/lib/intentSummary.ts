import type { AppIntentSummary } from "@udeck/contracts";
import type { IntentProposal } from "@udeck/contracts";

export function intentExplanationLanguage(locale: string | null | undefined): "pt" | "en" {
  return locale?.trim().toLowerCase().split(/[-_]/, 1)[0] === "en" ? "en" : "pt";
}

export const INTENT_EXPLANATION_LANGUAGE_STORAGE_KEY = "udeck.desktop.intentExplanationLanguage.v1";

export function loadIntentExplanationLanguage(locale: string | null | undefined): "pt" | "en" {
  try {
    const saved = window.localStorage.getItem(INTENT_EXPLANATION_LANGUAGE_STORAGE_KEY);
    if (saved === "pt" || saved === "en") return saved;
  } catch {
    // Fall back to the browser locale when local storage is unavailable.
  }
  return intentExplanationLanguage(locale);
}

export function saveIntentExplanationLanguage(language: "pt" | "en"): void {
  try {
    window.localStorage.setItem(INTENT_EXPLANATION_LANGUAGE_STORAGE_KEY, language);
  } catch {
    // Keep the current session usable when local storage is unavailable.
  }
}

export function buildIntentSummaryChips(proposal: IntentProposal): AppIntentSummary["chips"] {
  const slots = proposal?.slots ?? ({} as IntentProposal["slots"]);
  const trackLabels = Array.isArray(slots.tracks)
    ? slots.tracks
        .map((item) =>
          typeof item === "string"
            ? item
            : item && typeof item === "object"
              ? [
                  (item as { artist?: string }).artist,
                  (item as { title?: string }).title,
                ]
                  .filter(Boolean)
                  .join(" - ")
              : "",
        )
        .filter(Boolean)
    : [];
  return [
    ...(slots.artist?.trim() ? [{ key: "artist" as const, label: "Artista", value: slots.artist }] : []),
    ...(slots.track?.trim() ? [{ key: "track" as const, label: "Faixa", value: slots.track }] : []),
    ...(!slots.track?.trim() && trackLabels.length
      ? [{ key: "tracks" as const, label: "Faixas", value: trackLabels.join(", ") }]
      : []),
    ...(slots.album?.trim() ? [{ key: "album" as const, label: "Álbum", value: slots.album }] : []),
    ...(slots.kind ? [{
      key: "kind" as const,
      label: "Tipo",
      value: slots.kind === "albums" ? "álbuns" : slots.kind === "tracks" ? "músicas" : "lançamento",
    }] : []),
    ...(slots.count != null ? [{ key: "count" as const, label: "Quantidade", value: String(slots.count) }] : []),
    ...(slots.exclude?.length
      ? [{ key: "exclude" as const, label: "Excluir faixas", value: slots.exclude.map(String).join(", ") }]
      : []),
  ];
}
