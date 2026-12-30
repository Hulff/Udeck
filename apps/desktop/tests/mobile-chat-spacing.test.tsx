import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { AppChatMessage } from "@udeck/contracts";
import { ChatMessageList } from "../src/components/ChatMessageList";

vi.mock("../src/hooks/useIsMobile", () => ({
  useIsMobile: () => true,
}));

const srcDir = path.resolve(process.cwd(), "src");
const mobileUiCss = fs.readFileSync(path.join(srcDir, "mobile-ui.css"), "utf8");
const udeckThemeCss = fs.readFileSync(path.join(srcDir, "udeck-theme.css"), "utf8");

function makeAppMsg(overrides: Partial<AppChatMessage> = {}): AppChatMessage {
  return {
    id: "app-1",
    role: "app",
    requestId: "req-1",
    userMessageId: "usr-1",
    text: "",
    mode: "track",
    normalizedQuery: "long query",
    command: "",
    timestamp: "2026-12-30T12:00:00Z",
    status: "pending",
    collapsed: false,
    summary: "",
    ...overrides,
  };
}

const noop = vi.fn();

function renderChat(messages: AppChatMessage[]) {
  return render(
    <ChatMessageList
      messages={messages}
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
      onSelectClarificationOption={noop}
    />,
  );
}

describe("Mobile 360px chat spacing & overflow", () => {
  it("truncates long track result titles with ellipsis inside flex items", () => {
    const longTitle = "VeryLongUnbrokenTrackTitle".repeat(5);
    const msg = makeAppMsg({
      id: "msg-track",
      mode: "track",
      results: [
        {
          id: "yt-1",
          candidate_id: "cand-1",
          title: longTitle,
          channel: "Some Very Long Artist Channel Name That Should Not Overflow",
          duration_sec: 215,
          url: "https://example.com/1",
          coverRef: "",
          similar_in_library: false,
        },
      ],
    });

    renderChat([msg]);
    const heading = screen.getByRole("heading", { level: 3, name: longTitle });
    expect(heading.className).toContain("min-w-0");
    expect(heading.className).toMatch(/\btruncate\b|overflow-hidden/);
    expect(heading.className).not.toContain("overflow-x-auto");
  });

  it("constrains album candidate cards and truncates long album titles", () => {
    const longAlbum = "VeryLongUnbrokenAlbumTitle".repeat(5);
    const msg = makeAppMsg({
      id: "msg-album",
      mode: "album",
      albumCandidates: [
        {
          id: "rg-1",
          title: longAlbum,
          artist: "Very Long Artist Name",
          primary_type: "Album",
          secondary_types: [],
        },
      ],
    });

    const { container } = renderChat([msg]);
    const titleEl = screen.getByText(longAlbum);
    expect(titleEl.className).toMatch(/\btruncate\b|overflow-hidden/);
    const infoEl = titleEl.closest(".result-info");
    expect(infoEl?.className).toContain("min-w-0");
    const optCard = container.querySelector(".album-opt");
    expect(optCard?.className).toContain("min-w-0");
  });

  it("constrains artist candidate and clarification option lists within 360px", () => {
    const longArtist = "SuperLongUnbrokenArtistName".repeat(4);
    const longOption = "SuperLongUnbrokenClarificationOptionLabel".repeat(4);

    const artistMsg = makeAppMsg({
      id: "msg-artist",
      mode: "latest",
      artistCandidates: [
        {
          id: "art-1",
          name: longArtist,
          country: "BR",
          begin_year: 2010,
          disambiguation: "Electronic band with a very long disambiguation string",
        },
      ],
    });

    const clarificationMsg = makeAppMsg({
      id: "msg-clarify",
      mode: "track",
      pendingClarification: {
        question: "Escolha uma opção",
        options: [
          {
            id: "opt-1",
            label: longOption,
            query: longOption,
            mode: "track",
          },
        ],
      },
    });

    renderChat([artistMsg, clarificationMsg]);

    const artistText = screen.getByText(longArtist);
    expect(artistText.className).toContain("min-w-0");
    expect(artistText.className).toMatch(/\btruncate\b|overflow-hidden/);
    const artistBtn = artistText.closest("button");
    expect(artistBtn?.className).toContain("min-w-0");
    expect(artistBtn?.className).toContain("max-w-full");

    const optionBtn = screen.getByRole("button", { name: longOption });
    expect(optionBtn.className).toContain("min-w-0");
    expect(optionBtn.className).toContain("max-w-full");
  });

  it("enforces equal horizontal margins and border-box 360px containment in mobile CSS", () => {
    // .conversation on mobile must reset scrollbar-gutter (no right-only gutter asymmetry)
    // and use equal horizontal padding with box-sizing: border-box
    const mobileConvMatch = mobileUiCss.match(/\.conversation\s*\{[^}]*\}/);
    expect(mobileConvMatch).toBeTruthy();
    expect(mobileConvMatch![0]).toMatch(/scrollbar-gutter\s*:\s*auto/);
    expect(mobileConvMatch![0]).toMatch(/box-sizing\s*:\s*border-box/);
    expect(mobileConvMatch![0]).toMatch(/margin-inline\s*:\s*0|margin\s*:\s*0/);

    // Result cards & album picker must be constrained to max-width: 100% with border-box
    expect(mobileUiCss).toMatch(/\.messages\s+\.album-picker[\s\S]*?max-width\s*:\s*100%/);
    expect(mobileUiCss).toMatch(/\.messages\s+\.result-card[\s\S]*?box-sizing\s*:\s*border-box/);

    // .result-title must truncate with ellipsis rather than horizontal scrolling
    const titleRule = udeckThemeCss.match(/\.track-result\s+\.result-title,\s*\.album-opt\s+\.result-title\s*\{[^}]*\}/);
    expect(titleRule).toBeTruthy();
    expect(titleRule![0]).toMatch(/text-overflow\s*:\s*ellipsis/);
    expect(titleRule![0]).toMatch(/overflow\s*:\s*hidden/);
  });
});
