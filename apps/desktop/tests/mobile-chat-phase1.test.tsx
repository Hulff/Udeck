import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MobileHeader } from "../src/components/mobile/MobileHeader";
import { ChatMessageList } from "../src/components/ChatMessageList";
import type { AppChatMessage } from "@udeck/contracts";

vi.mock("../src/hooks/useIsMobile", () => ({
  useIsMobile: () => true,
}));

function makeAppMsg(overrides: Partial<AppChatMessage> = {}): AppChatMessage {
  return {
    id: "app-1",
    role: "app",
    requestId: "req-1",
    userMessageId: "usr-1",
    text: "",
    mode: "album",
    normalizedQuery: "Way foward",
    command: "",
    timestamp: "2026-12-24T12:00:00Z",
    status: "pending",
    collapsed: false,
    summary: "",
    ...overrides,
  };
}

describe("Phase 1: Mobile Chat & Header", () => {
  it("renders Quick/Hybrid toggle alongside notifications and settings in MobileHeader", () => {
    const onToggleEngine = vi.fn();
    const onOpenNotifications = vi.fn();
    const onOpenSettings = vi.fn();

    render(
      <MobileHeader
        title="Chat"
        engineMode="quick"
        onToggleEngine={onToggleEngine}
        showNotifications
        unreadNotifications={3}
        onOpenNotifications={onOpenNotifications}
        onOpenSettings={onOpenSettings}
      />,
    );

    const toggle = screen.getByTestId("mobile-header-engine-toggle");
    expect(toggle.textContent).toContain("Quick");
    fireEvent.click(toggle);
    expect(onToggleEngine).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByLabelText("Notificações"));
    expect(onOpenNotifications).toHaveBeenCalledTimes(1);
    expect(screen.getByText("3")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Configurações"));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("renders loading skeletons and real collapsible progress with source count", () => {
    const loadingMsg = makeAppMsg({
      loading: true,
      actionSummary: {
        chips: [],
        steps: [{ key: "intent", label: "Interpretei com regras", durationMs: 28 }],
      },
      sources: [{ id: "mb", provider: "musicbrainz", label: "MusicBrainz" }],
    });

    const noop = vi.fn();
    const { rerender } = render(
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

    expect(screen.getByTestId("chat-loading-skeleton")).toBeTruthy();
    expect(screen.getByTestId("active-query-bar-app-1")).toBeTruthy();

    const doneMsg = makeAppMsg({
      loading: false,
      actionSummary: {
        chips: [],
        durationMs: 1400,
        steps: [
          { key: "intent", label: "Interpretei com regras", durationMs: 28 },
          { key: "catalog", label: "Consultei o catálogo", detail: "2 álbuns", durationMs: 1372 },
        ],
      },
      sources: [{ id: "mb", provider: "musicbrainz", label: "MusicBrainz" }],
      albumCandidates: [
        { id: "rg-1", title: "Way Forward", artist: "Distant", primary_type: "Album", secondary_types: [] },
        { id: "rg-2", title: "The Way Forward", artist: "Mako", primary_type: "Album", secondary_types: [] },
      ],
    });

    rerender(
      <ChatMessageList
        messages={[doneMsg]}
        busy={false}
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

    expect(screen.getByTestId("call-chip").textContent).toContain("1,4 s · 1 fonte");

    const filterInput = screen.getByPlaceholderText("Filtrar por artista...");
    fireEvent.change(filterInput, { target: { value: "Mako" } });
    expect(screen.queryByText("Distant")).toBeNull();
    expect(screen.getByText("Mako")).toBeTruthy();
  });

  it("renders error state with Hybrid retry, spelling suggestion, and editable fields", () => {
    const onRetryWithHybrid = vi.fn();
    const onRetryEditedQuery = vi.fn();
    const noop = vi.fn();

    const errMsg = makeAppMsg({
      status: "failed",
      errorMessage: "Nenhuma edição encontrada",
      suggestedQuery: "Way Forward",
    });

    render(
      <ChatMessageList
        messages={[errMsg]}
        busy={false}
        expandedCommands={{}}
        activeIntentMode="quick"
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
        onRetryWithHybrid={onRetryWithHybrid}
        onRetryEditedQuery={onRetryEditedQuery}
      />,
    );

    fireEvent.click(screen.getByText("Tentar com Hybrid"));
    expect(onRetryWithHybrid).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText("Buscar “Way Forward”"));
    expect(onRetryEditedQuery).toHaveBeenCalledWith(errMsg, "Way Forward", "");
  });
});
