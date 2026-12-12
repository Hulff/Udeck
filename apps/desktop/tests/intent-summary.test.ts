import { describe, expect, it } from "vitest";
import type { IntentProposal } from "@udeck/contracts";
import {
  buildIntentSummaryChips,
  INTENT_EXPLANATION_LANGUAGE_STORAGE_KEY,
  intentExplanationLanguage,
  loadIntentExplanationLanguage,
  saveIntentExplanationLanguage,
} from "../src/lib/intentSummary";

describe("intentExplanationLanguage", () => {
  it.each([
    ["pt-BR", "pt"],
    ["pt", "pt"],
    ["en-US", "en"],
    ["en_GB", "en"],
    ["fr-FR", "pt"],
    ["", "pt"],
    [undefined, "pt"],
  ] as const)("maps %s to the supported explanation language", (locale, expected) => {
    expect(intentExplanationLanguage(locale)).toBe(expected);
  });
});

describe("persisted intent explanation language", () => {
  it("uses the browser locale until an explicit PT/EN choice is saved", () => {
    window.localStorage.removeItem(INTENT_EXPLANATION_LANGUAGE_STORAGE_KEY);
    expect(loadIntentExplanationLanguage("en-US")).toBe("en");
    expect(loadIntentExplanationLanguage("pt-BR")).toBe("pt");

    saveIntentExplanationLanguage("en");
    expect(loadIntentExplanationLanguage("pt-BR")).toBe("en");
    expect(window.localStorage.getItem(INTENT_EXPLANATION_LANGUAGE_STORAGE_KEY)).toBe("en");
  });
});

const allSlots: IntentProposal["slots"] = {
  artist: "Björk",
  track: "Jóga",
  tracks: null,
  album: "Homogenic",
  kind: "albums",
  count: 4,
  include: null,
  exclude: [2, 5],
  range: null,
};

describe("buildIntentSummaryChips", () => {
  it.each([
    "search_track",
    "search_tracks",
    "download_album",
    "download_latest",
    "edit_selection",
    "other",
  ] as const)("uses only present validated fields for %s", (intent) => {
    const proposal = {
      intent,
      slots: allSlots,
      source: "rules",
      mode: null,
      inferred_slots: [],
      needs_choice: [],
      clarification: null,
      clarification_options: [],
      fallback_notice: null,
    } satisfies IntentProposal;

    expect(buildIntentSummaryChips(proposal)).toEqual([
      { key: "artist", label: "Artista", value: "Björk" },
      { key: "track", label: "Faixa", value: "Jóga" },
      { key: "album", label: "Álbum", value: "Homogenic" },
      { key: "kind", label: "Tipo", value: "álbuns" },
      { key: "count", label: "Quantidade", value: "4" },
      { key: "exclude", label: "Excluir faixas", value: "2, 5" },
    ]);
  });

  it("omits absent values and displays a multi-track slot as titles", () => {
    const proposal = {
      intent: "search_tracks",
      slots: { artist: null, track: null, tracks: ["Jóga", "Army of Me"], album: null, kind: null, count: null, include: null, exclude: null, range: null },
      source: "rules",
      mode: null,
      inferred_slots: [],
      needs_choice: [],
      clarification: null,
      clarification_options: [],
      fallback_notice: null,
    } satisfies IntentProposal;

    expect(buildIntentSummaryChips(proposal)).toEqual([
      { key: "tracks", label: "Faixas", value: "Jóga, Army of Me" },
    ]);
    expect(buildIntentSummaryChips({ ...proposal, slots: {} })).toEqual([]);
  });
});
