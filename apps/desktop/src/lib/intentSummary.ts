import type { AppIntentSummary } from "@udeck/contracts";
import type { IntentProposal } from "@udeck/contracts";

export function buildIntentSummaryChips(proposal: IntentProposal): AppIntentSummary["chips"] {
  const slots = proposal.slots;
  return [
    ...(slots.artist?.trim() ? [{ key: "artist" as const, label: "Artista", value: slots.artist }] : []),
    ...(slots.track?.trim() ? [{ key: "track" as const, label: "Faixa", value: slots.track }] : []),
    ...(!slots.track?.trim() && slots.tracks?.length
      ? [{ key: "tracks" as const, label: "Faixas", value: slots.tracks.join(", ") }]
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
