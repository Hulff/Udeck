import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppChatMessage } from "@udeck/contracts";
import { ChatMessageList } from "../src/components/ChatMessageList";

vi.mock("../src/hooks/useIsMobile", () => ({
  useIsMobile: () => true,
}));

afterEach(() => {
  cleanup();
});

const noop = vi.fn();

describe("ChatMessageList unified collapsible", () => {
  it("groups album query metadata, searching status, reasoning, and sources inside one collapsible", () => {
    const loadingMsg: AppChatMessage = {
      id: "app-uni-1",
      role: "app",
      requestId: "req-uni-1",
      userMessageId: "usr-uni-1",
      text: "Buscando “Rumours”…",
      mode: "album",
      normalizedQuery: "Rumours",
      command: "",
      timestamp: "2026-12-25T12:00:00Z",
      status: "pending",
      collapsed: false,
      loading: true,
      summary: "",
      intentSlotsHint: { artist: "Fleetwood Mac" },
      actionSummary: {
        chips: [],
        steps: [{ key: "intent", label: "Interpretei com regras", durationMs: 22 }],
      },
      sources: [{ id: "mb-1", provider: "musicbrainz", label: "Catálogo MusicBrainz", detail: "Rumours" }],
    };

    render(
      <ChatMessageList
        messages={[loadingMsg]}
        busy={true}
        expandedCommands={{}}
        onRetrySearch={noop}
        onShowAnyway={noop}
        onDownloadResult={noop}
        onReopenMessage={noop}
        onSelectAlbumArtist={noop}
        onToggleOtherAlbumTypes={noop}
        onSelectAlbumCandidate={noop}
        onUpdateEmptyAlbumArtist={noop}
        onRetryEmptyAlbumSearch={noop}
        onSelectArtistCandidate={noop}
        onSelectLatestChoice={noop}
      />,
    );

    const unified = screen.getByTestId("action-summary");
    const trigger = within(unified).getByTestId("ai-reasoning-trigger");
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    // All four elements live inside the SAME unified collapsible container
    expect(within(unified).getByTestId("active-query-bar-app-uni-1")).toBeInTheDocument();
    expect(within(unified).getByText(/Buscando “Rumours”…/)).toBeInTheDocument();
    expect(within(unified).getByText(/Interpretei com regras/)).toBeInTheDocument();
    expect(within(unified).getByTestId("ai-source-musicbrainz")).toBeInTheDocument();

    // There should be NO second separate <Sources> collapsible trigger
    expect(screen.queryByTestId("ai-sources-trigger")).not.toBeInTheDocument();

    // Collapsing hides all of them together
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("active-query-bar-app-uni-1")).not.toBeInTheDocument();
    expect(screen.queryByText(/Buscando “Rumours”…/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Interpretei com regras/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("ai-source-musicbrainz")).not.toBeInTheDocument();

    // Re-opening brings all of them back together
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(within(unified).getByTestId("active-query-bar-app-uni-1")).toBeInTheDocument();
    expect(within(unified).getByTestId("ai-source-musicbrainz")).toBeInTheDocument();
  });
});
