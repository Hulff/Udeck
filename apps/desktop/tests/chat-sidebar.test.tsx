import fs from "node:fs";
import path from "node:path";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { ChatSession } from "@udeck/contracts";
import { App } from "../src/App";
import { resetMockChatSessions } from "../src/mockEngine";

const DEMO_CHAT_SESSIONS_KEY = "udeck.demo.chatSessions.v1";

function getStoredSessionTitles(): string[] {
  const raw = window.localStorage.getItem(DEMO_CHAT_SESSIONS_KEY);
  if (!raw) return [];
  const parsed = JSON.parse(raw) as Array<{ session: ChatSession }>;
  return parsed.map((entry) => entry.session.title);
}

function getRecentsSection(): HTMLElement {
  return screen.getByRole("region", { name: "Conversas recentes" });
}

beforeEach(() => {
  window.localStorage.clear();
  resetMockChatSessions(true);
  window.history.replaceState({}, "", "/chat");
});

describe("Default chat sessions state", () => {
  it("starts empty without auto-seeding mock demo chats on a fresh install", async () => {
    window.localStorage.clear();
    render(<App initialEngineMode="demo" />);

    const recents = getRecentsSection();
    await waitFor(() => {
      expect(within(recents).queryByRole("button", { name: "Under Pressure Queen" })).not.toBeInTheDocument();
    });
    expect(getStoredSessionTitles()).toEqual([]);
  });

  it("purges legacy demo-chat-* entries on first load while preserving real user chats", async () => {
    window.localStorage.clear();
    window.localStorage.setItem(
      DEMO_CHAT_SESSIONS_KEY,
      JSON.stringify([
        {
          session: {
            id: "demo-chat-under-pressure",
            title: "Under Pressure Queen",
            createdAt: "2026-12-05T02:55:00.000Z",
            updatedAt: "2026-12-05T03:00:00.000Z",
            messageCount: 2,
          },
          messages: [],
          threadMessages: [],
        },
        {
          session: {
            id: "user-chat-1",
            title: "Meu chat real",
            createdAt: "2026-12-06T10:00:00.000Z",
            updatedAt: "2026-12-06T10:05:00.000Z",
            messageCount: 1,
          },
          messages: [],
          threadMessages: [],
        },
      ]),
    );
    render(<App initialEngineMode="demo" />);

    const recents = getRecentsSection();
    await waitFor(() => {
      expect(within(recents).getByRole("button", { name: "Meu chat real" })).toBeInTheDocument();
    });
    expect(within(recents).queryByRole("button", { name: "Under Pressure Queen" })).not.toBeInTheDocument();
    expect(getStoredSessionTitles()).toEqual(["Meu chat real"]);
  });
});

describe("Sidebar recent chats list, URL routing, and management", () => {
  it("clicking Nova conversa always opens the welcome screen at /chat without creating an empty chat record", async () => {
    render(<App initialEngineMode="demo" />);

    const recents = getRecentsSection();
    await waitFor(() => {
      expect(within(recents).getByRole("button", { name: "Under Pressure Queen" })).toBeInTheDocument();
    });

    const initialCount = getStoredSessionTitles().length;
    expect(initialCount).toBe(5);
    expect(screen.getByText("O que vamos ouvir?")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/chat");

    // Clicking Nova conversa from welcome screen does not create an empty chat
    fireEvent.click(screen.getByRole("button", { name: "Nova conversa" }));
    expect(window.location.pathname).toBe("/chat");
    expect(screen.getByText("O que vamos ouvir?")).toBeInTheDocument();
    expect(getStoredSessionTitles()).toHaveLength(initialCount);

    // Open a seeded chat, then click Nova conversa -> returns to /chat welcome screen without creating a chat
    fireEvent.click(within(recents).getByRole("button", { name: "Under Pressure Queen" }));
    await waitFor(() => {
      expect(window.location.pathname).toBe("/chat/demo-chat-under-pressure");
      expect(screen.queryByText("O que vamos ouvir?")).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Nova conversa" }));
    await waitFor(() => {
      expect(window.location.pathname).toBe("/chat");
      expect(screen.getByText("O que vamos ouvir?")).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Nova conversa" })).toHaveAttribute("aria-current", "page");
    expect(within(recents).getByRole("button", { name: "Under Pressure Queen" })).not.toHaveAttribute("aria-current");
    expect(getStoredSessionTitles()).toHaveLength(initialCount);
  });

  it("sending a first message in a draft creates a new chat, navigates to /chat/:id, and places it at the top of Recentes", async () => {
    render(<App initialEngineMode="demo" />);

    const recents = getRecentsSection();
    await waitFor(() => {
      expect(within(recents).getByRole("button", { name: "Under Pressure Queen" })).toBeInTheDocument();
    });

    const input = screen.getByLabelText("Mensagem") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "quero baixar Bohemian Rhapsody Queen" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => {
      expect(window.location.pathname).toMatch(/^\/chat\/.+/);
      expect(window.location.pathname).not.toBe("/chat");
    });

    await waitFor(() => {
      const buttons = within(recents)
        .getAllByRole("listitem")
        .map((row) => row.querySelector(".recent-chat-btn")?.textContent?.trim());
      expect(buttons[0]).toBe("Bohemian Rhapsody Queen");
    });

    const newChatBtn = within(recents).getByRole("button", { name: "Bohemian Rhapsody Queen" });
    expect(newChatBtn).toHaveAttribute("aria-current", "page");
    expect(getStoredSessionTitles()[0]).toBe("Bohemian Rhapsody Queen");
  });

  it("opens a seeded chat, highlights it, and restores it on remount when window.location.pathname is /chat/:id", async () => {
    const firstRender = render(<App initialEngineMode="demo" />);

    const recents = getRecentsSection();
    const albumChatBtn = await within(recents).findByRole("button", { name: "Álbum Fear of the Dark" });
    fireEvent.click(albumChatBtn);

    await waitFor(() => {
      expect(window.location.pathname).toBe("/chat/demo-chat-fear-of-the-dark");
    });

    const log = screen.getByTestId("chat-message-list");
    await waitFor(() => {
      expect(within(log).getByText("Baixar álbum Fear of the Dark de Iron Maiden")).toBeInTheDocument();
    });
    expect(within(log).getByText("Baixando Fear of the Dark · 12 faixas")).toBeInTheDocument();
    expect(albumChatBtn).toHaveAttribute("aria-current", "page");
    expect(albumChatBtn.closest(".recent-chat-row")).toHaveClass("active");

    firstRender.unmount();

    // Remount while window.location.pathname is still /chat/demo-chat-fear-of-the-dark
    expect(window.location.pathname).toBe("/chat/demo-chat-fear-of-the-dark");
    render(<App initialEngineMode="demo" />);

    const remountedRecents = getRecentsSection();
    const reloadedBtn = await within(remountedRecents).findByRole("button", {
      name: "Álbum Fear of the Dark",
    });

    await waitFor(() => {
      expect(reloadedBtn).toHaveAttribute("aria-current", "page");
    });
    expect(reloadedBtn.closest(".recent-chat-row")).toHaveClass("active");
    expect(screen.queryByText("O que vamos ouvir?")).not.toBeInTheDocument();

    const reloadedLog = screen.getByTestId("chat-message-list");
    expect(within(reloadedLog).getByText("Baixar álbum Fear of the Dark de Iron Maiden")).toBeInTheDocument();
  });

  it('opens the "..." menu, clicks Renomear, saves on Enter, and updates the sidebar immediately', async () => {
    render(<App initialEngineMode="demo" />);

    const recents = getRecentsSection();
    await waitFor(() => {
      expect(within(recents).getByRole("button", { name: "Under Pressure Queen" })).toBeInTheDocument();
    });

    const trigger = within(recents).getByRole("button", { name: "Ações da conversa Under Pressure Queen" });
    fireEvent.click(trigger);

    const menu = within(recents).getByRole("menu", { name: "Ações para Under Pressure Queen" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Renomear" }));

    const renameInput = within(recents).getByLabelText("Renomear conversa Under Pressure Queen") as HTMLInputElement;
    expect(renameInput).toHaveValue("Under Pressure Queen");

    fireEvent.change(renameInput, { target: { value: "Queen - Under Pressure (Remaster)" } });
    fireEvent.keyDown(renameInput, { key: "Enter", code: "Enter" });

    await waitFor(() => {
      expect(
        within(recents).getByRole("button", { name: "Queen - Under Pressure (Remaster)" }),
      ).toBeInTheDocument();
    });
    expect(within(recents).queryByRole("button", { name: "Under Pressure Queen" })).not.toBeInTheDocument();
    expect(getStoredSessionTitles()).toContain("Queen - Under Pressure (Remaster)");
  });

  it("requires confirmation before deleting and navigates back to /chat when deleting the active chat", async () => {
    render(<App initialEngineMode="demo" />);

    const recents = getRecentsSection();
    const targetBtn = await within(recents).findByRole("button", { name: "Under Pressure Queen" });
    fireEvent.click(targetBtn);

    await waitFor(() => {
      expect(window.location.pathname).toBe("/chat/demo-chat-under-pressure");
    });

    // Open "..." menu and click Excluir
    fireEvent.click(within(recents).getByRole("button", { name: "Ações da conversa Under Pressure Queen" }));
    const menu = within(recents).getByRole("menu", { name: "Ações para Under Pressure Queen" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Excluir" }));

    // Confirmation dialog appears; chat is NOT deleted yet
    const dialog = screen.getByRole("dialog", { name: "Excluir conversa" });
    expect(within(dialog).getByText(/A conversa “Under Pressure Queen” será removida/)).toBeInTheDocument();
    expect(within(recents).getByRole("button", { name: "Under Pressure Queen" })).toBeInTheDocument();

    // Cancel keeps the chat intact
    fireEvent.click(within(dialog).getByText("Cancelar"));
    expect(screen.queryByRole("dialog", { name: "Excluir conversa" })).not.toBeInTheDocument();
    expect(within(recents).getByRole("button", { name: "Under Pressure Queen" })).toBeInTheDocument();

    // Reopen and confirm deletion
    fireEvent.click(within(recents).getByRole("button", { name: "Ações da conversa Under Pressure Queen" }));
    const menuAgain = within(recents).getByRole("menu", { name: "Ações para Under Pressure Queen" });
    fireEvent.click(within(menuAgain).getByRole("menuitem", { name: "Excluir" }));

    const confirmDialog = screen.getByRole("dialog", { name: "Excluir conversa" });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Excluir" }));

    await waitFor(() => {
      expect(within(recents).queryByRole("button", { name: "Under Pressure Queen" })).not.toBeInTheDocument();
    });
    expect(window.location.pathname).toBe("/chat");
    expect(screen.getByText("O que vamos ouvir?")).toBeInTheDocument();
    expect(getStoredSessionTitles()).not.toContain("Under Pressure Queen");
  });

  it("caps history at 5 chats and auto-deletes the oldest when a 6th chat is created", async () => {
    render(<App initialEngineMode="demo" />);
    const recents = getRecentsSection();
    await within(recents).findByText("Tom Jobim Águas de Março");
    expect(within(recents).getAllByRole("listitem")).toHaveLength(5);

    const input = screen.getByLabelText("Mensagem");
    fireEvent.change(input, { target: { value: "quero baixar Legião Urbana Tempo Perdido" } });
    fireEvent.submit(input.closest("form")!);

    await within(recents).findByText("Legião Urbana Tempo Perdido");
    expect(within(recents).getAllByRole("listitem")).toHaveLength(5);
    expect(within(recents).queryByText("Tom Jobim Águas de Março")).not.toBeInTheDocument();
    expect(getStoredSessionTitles()).toHaveLength(5);
    expect(getStoredSessionTitles()).not.toContain("Tom Jobim Águas de Março");
  });

  it("opens the Ver todas modal and filters chats via its search input", async () => {
    const seededEntries = Array.from({ length: 5 }, (_, idx) => {
      const num = idx + 1;
      const padded = String(num).padStart(2, "0");
      const title = num === 5 ? "Últimas do Polyphia" : `Conversa de Música ${padded}`;
      const ts = new Date(Date.UTC(2026, 11, 5, 10, 10 - idx)).toISOString();
      const id = `seed-chat-${num}`;
      return {
        session: {
          id,
          title,
          createdAt: ts,
          updatedAt: ts,
          messageCount: 2,
        },
        messages: [
          { id: `${id}-u1`, chatId: id, role: "user", content: title, createdAt: ts },
          { id: `${id}-a1`, chatId: id, role: "app", content: "Concluído", createdAt: ts },
        ],
      };
    });
    window.localStorage.setItem(DEMO_CHAT_SESSIONS_KEY, JSON.stringify(seededEntries));

    render(<App initialEngineMode="demo" />);

    const recents = getRecentsSection();
    const seeAllBtn = await within(recents).findByRole("button", { name: "Ver todas" });
    expect(within(recents).getAllByRole("listitem")).toHaveLength(5);

    fireEvent.click(seeAllBtn);

    const modal = await screen.findByRole("dialog", { name: "Todas as conversas" });
    await waitFor(() => {
      expect(within(modal).getByText("Últimas do Polyphia")).toBeInTheDocument();
    });
    expect(within(modal).getByText("Conversa de Música 01")).toBeInTheDocument();
    expect(within(modal).getByText("Conversa de Música 04")).toBeInTheDocument();

    const searchInput = within(modal).getByLabelText("Buscar conversas");
    fireEvent.change(searchInput, { target: { value: "polyphia" } });

    expect(within(modal).getByText("Últimas do Polyphia")).toBeInTheDocument();
    expect(within(modal).queryByText("Conversa de Música 01")).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: "termo inexistente xyz" } });
    expect(within(modal).getByText("Nenhuma conversa encontrada.")).toBeInTheDocument();
  });

  it('displays empty state "Nenhuma conversa ainda" when udeck.demo.chatSessions.v1 is []', async () => {
    window.localStorage.setItem(DEMO_CHAT_SESSIONS_KEY, "[]");

    render(<App initialEngineMode="demo" />);

    const recents = getRecentsSection();
    await waitFor(() => {
      expect(within(recents).getByText("Nenhuma conversa ainda")).toBeInTheDocument();
    });
    expect(within(recents).queryByRole("button", { name: "Ver todas" })).not.toBeInTheDocument();
  });

  it("renders long chat titles with truncation structure and CSS ellipsis rules without breaking the sidebar", async () => {
    const longTitle =
      "Bohemian Rhapsody Live at Wembley Stadium 1986 Remastered Special Edition Extended Version With Extra Long Title";
    const ts = "2026-12-05T03:00:00.000Z";
    window.localStorage.setItem(
      DEMO_CHAT_SESSIONS_KEY,
      JSON.stringify([
        {
          session: {
            id: "demo-long-title",
            title: longTitle,
            createdAt: ts,
            updatedAt: ts,
            messageCount: 1,
          },
          messages: [{ id: "u1", chatId: "demo-long-title", role: "user", content: longTitle, createdAt: ts }],
        },
      ]),
    );

    render(<App initialEngineMode="demo" />);

    const recents = getRecentsSection();
    const chatBtn = await within(recents).findByRole("button", { name: longTitle });
    expect(chatBtn).toHaveClass("recent-chat-btn");
    expect(chatBtn).toHaveAttribute("title", longTitle);

    const titleSpan = chatBtn.querySelector(".recent-chat-title");
    expect(titleSpan).not.toBeNull();
    expect(titleSpan?.textContent).toBe(longTitle);

    // Sibling action menu trigger stays inside the row
    const row = chatBtn.closest(".recent-chat-row");
    expect(row).not.toBeNull();
    expect(row?.querySelector(".recent-chat-menu-trigger")).not.toBeNull();

    // Verify CSS truncation rules in styles.css
    const css = fs.readFileSync(path.resolve(__dirname, "../src/styles.css"), "utf8");
    expect(css).toMatch(/\.recent-chat-btn\s*\{[^}]*min-width:\s*0/s);
    expect(css).toMatch(
      /\.recent-chat-title\s*\{[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/s,
    );
  });
});
