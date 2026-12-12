import { useEffect, useMemo, useRef, useState } from "react";
import { MessageSquare, MoreHorizontal, Pencil, Search, Trash2, X } from "lucide-react";
import { normalizeText, type ChatSession } from "@udeck/contracts";

export interface ChatSidebarSectionProps {
  chats: ChatSession[];
  totalChats: number;
  activeChatId: string | null;
  isChatPage: boolean;
  onSelectChat: (chatId: string) => void;
  onRenameChat: (chatId: string, newTitle: string) => Promise<void>;
  onDeleteChat: (chatId: string) => Promise<void>;
  onLoadAllChats: () => Promise<ChatSession[]>;
}

function formatChatUpdatedAt(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  return new Date(ts).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });
}

export function ChatSidebarSection({
  chats,
  totalChats,
  activeChatId,
  isChatPage,
  onSelectChat,
  onRenameChat,
  onDeleteChat,
  onLoadAllChats,
}: ChatSidebarSectionProps) {
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<ChatSession | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [allChatsOpen, setAllChatsOpen] = useState(false);
  const [allChats, setAllChats] = useState<ChatSession[]>([]);
  const [allChatsLoading, setAllChatsLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const renameInputRef = useRef<HTMLInputElement>(null);
  const escapeRenameRef = useRef(false);
  const renamingCommittedRef = useRef(false);
  const sectionRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const visibleChats = useMemo(() => chats.slice(0, 8), [chats]);

  useEffect(() => {
    if (!renamingId) return;
    escapeRenameRef.current = false;
    renamingCommittedRef.current = false;
    renameInputRef.current?.focus();
    renameInputRef.current?.select();
  }, [renamingId]);

  useEffect(() => {
    if (!menuOpenId) return;
    const onPointerDown = (event: MouseEvent) => {
      if (sectionRef.current && !sectionRef.current.contains(event.target as Node)) {
        setMenuOpenId(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpenId(null);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpenId]);

  useEffect(() => {
    if (!deleteTarget) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !deleting) {
        event.preventDefault();
        setDeleteTarget(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [deleteTarget, deleting]);

  useEffect(() => {
    if (!allChatsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setAllChatsOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [allChatsOpen]);

  function startRename(chat: ChatSession) {
    setMenuOpenId(null);
    setRenamingId(chat.id);
    setRenameDraft(chat.title);
  }

  async function commitRename(chat: ChatSession) {
    if (renamingCommittedRef.current || escapeRenameRef.current) return;
    renamingCommittedRef.current = true;
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    if (!trimmed || trimmed === chat.title) return;
    await onRenameChat(chat.id, trimmed);
  }

  async function handleOpenAllChats() {
    setMenuOpenId(null);
    setSearchQuery("");
    setAllChatsOpen(true);
    setAllChatsLoading(true);
    try {
      const loaded = await onLoadAllChats();
      setAllChats(loaded);
    } finally {
      setAllChatsLoading(false);
      window.requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await onDeleteChat(deleteTarget.id);
      setAllChats((current) => current.filter((c) => c.id !== deleteTarget.id));
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  const filteredAllChats = useMemo(() => {
    const q = normalizeText(searchQuery);
    const source = allChats.length > 0 || allChatsOpen ? allChats : chats;
    if (!q) return source;
    return source.filter((chat) => normalizeText(chat.title).includes(q));
  }, [allChats, allChatsOpen, chats, searchQuery]);

  return (
    <section ref={sectionRef} className="sidebar-recents" aria-label="Conversas recentes">
      <div className="sidebar-recents-header">
        <span>Recentes</span>
      </div>

      {visibleChats.length === 0 ? (
        <p className="sidebar-recents-empty">Nenhuma conversa ainda</p>
      ) : (
        <>
          <div className="sidebar-recents-list" role="list">
            {visibleChats.map((chat) => {
              const isActive = isChatPage && activeChatId === chat.id;
              const isMenuOpen = menuOpenId === chat.id;
              const isRenaming = renamingId === chat.id;

              return (
                <div
                  key={chat.id}
                  role="listitem"
                  className={`recent-chat-row ${isActive ? "active" : ""} ${isMenuOpen ? "menu-open" : ""}`}
                >
                  {isRenaming ? (
                    <input
                      ref={renameInputRef}
                      type="text"
                      className="recent-chat-rename-input"
                      aria-label={`Renomear conversa ${chat.title}`}
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void commitRename(chat);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          escapeRenameRef.current = true;
                          setRenamingId(null);
                        }
                      }}
                      onBlur={() => {
                        if (escapeRenameRef.current) {
                          escapeRenameRef.current = false;
                          return;
                        }
                        void commitRename(chat);
                      }}
                    />
                  ) : (
                    <>
                      <button
                        type="button"
                        className="recent-chat-btn"
                        aria-current={isActive ? "page" : undefined}
                        title={chat.title}
                        onClick={() => {
                          setMenuOpenId(null);
                          onSelectChat(chat.id);
                        }}
                      >
                        <span className="recent-chat-title">{chat.title}</span>
                      </button>
                      <button
                        type="button"
                        className="recent-chat-menu-trigger"
                        aria-label={`Ações da conversa ${chat.title}`}
                        aria-expanded={isMenuOpen}
                        aria-haspopup="menu"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMenuOpenId(isMenuOpen ? null : chat.id);
                        }}
                      >
                        <MoreHorizontal size={16} />
                      </button>
                    </>
                  )}

                  {isMenuOpen && !isRenaming && (
                    <div className="recent-chat-menu" role="menu" aria-label={`Ações para ${chat.title}`}>
                      <button
                        type="button"
                        role="menuitem"
                        className="recent-chat-menu-item"
                        onClick={() => startRename(chat)}
                      >
                        <Pencil size={14} />
                        <span>Renomear</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="recent-chat-menu-item"
                        onClick={() => {
                          setMenuOpenId(null);
                          setDeleteTarget(chat);
                        }}
                      >
                        <Trash2 size={14} />
                        <span>Excluir</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {(totalChats > 0 || chats.length > 0) && (
            <button
              type="button"
              className="sidebar-see-all-btn"
              onClick={() => void handleOpenAllChats()}
            >
              <span>Ver todas</span>
            </button>
          )}
        </>
      )}

      {deleteTarget && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !deleting) setDeleteTarget(null);
          }}
        >
          <section
            className="plan-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-chat-title"
          >
            <div className="plan-heading">
              <span>CONFIRMAR EXCLUSÃO</span>
              <button
                type="button"
                className="icon-button"
                aria-label="Cancelar"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
              >
                <X size={18} />
              </button>
            </div>
            <h2 id="delete-chat-title">Excluir conversa</h2>
            <p>
              A conversa “{deleteTarget.title}” será removida deste dispositivo. Seus arquivos e downloads não serão afetados.
            </p>
            <div className="plan-item">
              <MessageSquare size={18} />
              <span>
                {deleteTarget.title} · {deleteTarget.messageCount}{" "}
                {deleteTarget.messageCount === 1 ? "mensagem" : "mensagens"}
              </span>
            </div>
            <div className="plan-footer">
              <button
                type="button"
                className="secondary-button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={deleting}
                onClick={() => void confirmDelete()}
              >
                {deleting ? "Excluindo…" : "Excluir"}
              </button>
            </div>
          </section>
        </div>
      )}

      {allChatsOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setAllChatsOpen(false);
          }}
        >
          <section
            className="all-chats-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="all-chats-modal-title"
          >
            <header className="all-chats-modal-header">
              <h2 id="all-chats-modal-title">Todas as conversas</h2>
              <button
                type="button"
                className="popover-close-btn"
                aria-label="Fechar"
                onClick={() => setAllChatsOpen(false)}
              >
                <X size={18} />
              </button>
            </header>

            <div className="all-chats-search">
              <Search size={16} className="all-chats-search-icon" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="search"
                aria-label="Buscar conversas"
                placeholder="Buscar conversa por título…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <div className="all-chats-list">
              {allChatsLoading ? (
                <p className="all-chats-empty">Carregando conversas…</p>
              ) : filteredAllChats.length === 0 ? (
                <p className="all-chats-empty">Nenhuma conversa encontrada.</p>
              ) : (
                filteredAllChats.map((chat) => {
                  const isActive = isChatPage && activeChatId === chat.id;
                  return (
                    <button
                      key={chat.id}
                      type="button"
                      className={`all-chats-item ${isActive ? "active" : ""}`}
                      onClick={() => {
                        setAllChatsOpen(false);
                        onSelectChat(chat.id);
                      }}
                    >
                      <span className="all-chats-item-title">{chat.title}</span>
                      <span className="all-chats-item-meta">
                        {chat.messageCount} {chat.messageCount === 1 ? "msg" : "msgs"}
                        {chat.updatedAt ? ` · ${formatChatUpdatedAt(chat.updatedAt)}` : ""}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
