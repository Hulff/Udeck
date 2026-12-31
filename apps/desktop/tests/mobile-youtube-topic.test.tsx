import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchResult } from "@udeck/contracts";

vi.mock("../src/lib/tauriBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/tauriBridge")>();
  return {
    ...actual,
    isTauriRuntime: vi.fn(() => true),
    tauriInvoke: vi.fn(),
  };
});

import { isTauriRuntime, tauriInvoke } from "../src/lib/tauriBridge";
import { ChatMessageList, type AppChatMessage } from "../src/components/ChatMessageList";
import { CoverSearchPanel } from "../src/components/mobile/CoverSearchPanel";

describe("YouTube Topic / Tema support", () => {
  beforeEach(() => {
    vi.mocked(isTauriRuntime).mockReturnValue(true);
    vi.mocked(tauriInvoke).mockReset();
  });

  it("renders a Tema badge on Topic search results in ChatMessageList", () => {
    const topicResult: SearchResult = {
      id: "topic-1",
      candidate_id: "topic-1",
      title: "Do I Wanna Know?",
      channel: "Arctic Monkeys - Topic",
      duration_sec: 272,
      url: "",
      similar_in_library: false,
      similar_track_title: null,
      is_topic: true,
    };
    const regularResult: SearchResult = {
      id: "vid-2",
      candidate_id: "vid-2",
      title: "Do I Wanna Know? (Official Video)",
      channel: "Official Arctic Monkeys",
      duration_sec: 265,
      url: "",
      similar_in_library: false,
      similar_track_title: null,
      is_topic: false,
    };

    const messages: AppChatMessage[] = [
      {
        id: "m-1",
        role: "app",
        text: "Encontrei estas opções.",
        mode: "track",
        timestamp: "2026-01-01T00:00:00Z",
        status: "pending",
        normalizedQuery: "Arctic Monkeys Do I Wanna Know",
        results: [topicResult, regularResult],
      },
    ];

    render(
      <ChatMessageList
        messages={messages}
        busy={false}
        expandedCommands={{}}
        onDownloadResult={vi.fn()}
        onRetrySearch={vi.fn()}
        onShowAnyway={vi.fn()}
        onReopenMessage={vi.fn()}
        onSelectAlbumArtist={vi.fn()}
        onToggleOtherAlbumTypes={vi.fn()}
        onSelectAlbumCandidate={vi.fn()}
        onUpdateEmptyAlbumArtist={vi.fn()}
        onRetryEmptyAlbumSearch={vi.fn()}
        onSelectArtistCandidate={vi.fn()}
        onSelectLatestChoice={vi.fn()}
      />,
    );

    const badges = screen.getAllByTestId("topic-badge");
    expect(badges).toHaveLength(1);
    expect(badges[0]).toHaveTextContent("Tema");
  });

  it("includes Tema (youtube_topic) source in CoverSearchPanel with center-square crop preview", async () => {
    vi.mocked(tauriInvoke).mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "search_cover_candidates") {
        const sources = (args?.sources as string[] | undefined) ?? [];
        if (sources.includes("youtube_topic")) {
          return [
            {
              id: "cand-yt-topic-1",
              source: "youtube_topic",
              preview_url: "udeck://cover/candidate/cand-yt-topic-1",
              full_url: "https://i.ytimg.com/vi/abcTOPIC123/maxresdefault.jpg",
              width: 1280,
              height: 720,
              album_title: "Bluesman",
              artist_name: "Baco Exu do Blues",
              score: 85,
              is_topic: true,
              needs_square_crop: true,
            },
          ];
        }
        return [];
      }
      if (cmd === "apply_album_cover") {
        return { album_hash: "abc", updated_tracks: 1 };
      }
      return [];
    });

    render(
      <CoverSearchPanel
        album="Bluesman"
        artist="Baco Exu do Blues"
        trackIds={["t-1"]}
        onBack={vi.fn()}
      />,
    );

    const temaChip = screen.getByRole("button", { name: /^Tema$/i });
    expect(temaChip).toBeInTheDocument();

    fireEvent.click(temaChip);

    await waitFor(() => {
      expect(tauriInvoke).toHaveBeenCalledWith("search_cover_candidates", {
        album: "Bluesman",
        artist: "Baco Exu do Blues",
        track: null,
        sources: ["youtube_topic"],
      });
    });

    const card = await screen.findByTestId("cover-candidate-card");
    expect(card).toHaveTextContent(/Tema/i);
    expect(card).toHaveAttribute("data-crop-preview", "center-square");

    fireEvent.click(card);
    expect(screen.getByText(/recorte central 1:1/i)).toBeInTheDocument();
  });
});
