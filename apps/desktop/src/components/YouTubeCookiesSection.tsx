import { forwardRef, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, KeyRound, LogIn, Trash2, Upload } from "lucide-react";
import type { YtdlpCookiesStatus } from "@udeck/contracts";

const BROWSER_OPTIONS = [
  { value: "firefox", label: "Firefox" },
  { value: "chrome", label: "Chrome" },
  { value: "edge", label: "Edge" },
  { value: "brave", label: "Brave" },
  { value: "chromium", label: "Chromium" },
] as const;

interface YouTubeCookiesSectionProps {
  status: YtdlpCookiesStatus | null;
  busy: boolean;
  testing?: boolean;
  guideOpen: boolean;
  isMobile?: boolean;
  onToggleGuide: (open: boolean) => void;
  onPickFile: () => Promise<void>;
  onSaveContent: (content: string) => Promise<void>;
  onClear: () => Promise<void>;
  onConnectAuto?: (browser?: string) => Promise<void>;
  onTestSession?: () => Promise<void>;
  errorMessage?: string | null;
}

function formatUpdatedAt(updatedAtMs: number | null): string | null {
  if (!updatedAtMs || !Number.isFinite(updatedAtMs)) return null;
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(updatedAtMs));
  } catch {
    return null;
  }
}

export const YouTubeCookiesSection = forwardRef<HTMLDivElement, YouTubeCookiesSectionProps>(
  function YouTubeCookiesSection(
    {
      status,
      busy,
      testing = false,
      guideOpen,
      isMobile = false,
      onToggleGuide,
      onPickFile,
      onSaveContent,
      onClear,
      onConnectAuto,
      onTestSession,
      errorMessage,
    },
    ref,
  ) {
    const [pasteOpen, setPasteOpen] = useState(false);
    const [pasteDraft, setPasteDraft] = useState("");
    const [selectedBrowser, setSelectedBrowser] = useState<string>("firefox");
    const [localError, setLocalError] = useState<string | null>(null);

    const configured = Boolean(status?.configured);
    const incompleteAuth = configured && status?.hasAuthCookies === false;
    const sessionCheckStatus = status?.sessionCheckStatus ?? null;
    const sessionCheckMessage = status?.sessionCheckMessage ?? null;
    const updatedLabel = formatUpdatedAt(status?.updatedAtMs ?? null);
    const displayedError = localError ?? errorMessage ?? null;

    useEffect(() => {
      if (status?.updatedAtMs) {
        setLocalError(null);
      }
    }, [status?.updatedAtMs]);

    async function handleSavePaste() {
      if (!pasteDraft.trim()) {
        setLocalError("Cole o conteúdo do arquivo cookies.txt antes de salvar.");
        return;
      }
      setLocalError(null);
      try {
        await onSaveContent(pasteDraft);
        setPasteDraft("");
        setPasteOpen(false);
      } catch (err) {
        setLocalError(err instanceof Error ? err.message : String(err));
      }
    }

    return (
      <div
        ref={ref}
        data-testid="settings-youtube-cookies-section"
        className="rounded-[10px] border border-border bg-surface p-4 mb-2.5 grid gap-3"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="grid gap-1">
            <div className="flex items-center gap-2">
              <KeyRound size={15} className="text-text-muted shrink-0" aria-hidden="true" />
              <strong className="text-[13px] text-text">Cookies do YouTube (cookies.txt)</strong>
            </div>
            <span className="text-[12px] text-text-muted">
              Necessário quando o YouTube exigir login (&ldquo;Please sign in&rdquo; / &ldquo;Precondition check failed&rdquo;).
            </span>
          </div>
          <span
            data-testid="youtube-cookies-status-badge"
            className={`rounded-full border px-2.5 py-1 text-[11px] font-medium ${
              incompleteAuth
                ? "border-warning text-warning"
                : configured
                  ? "border-accent text-accent"
                  : "border-border text-text-muted"
            }`}
          >
            {incompleteAuth
              ? `Incompleto (${status?.entryCount ?? 0} entradas)`
              : configured
                ? `Configurado (${status?.entryCount ?? 0} entradas)`
                : "Não configurado"}
          </span>
        </div>

        {incompleteAuth && (
          <p
            data-testid="youtube-cookies-incomplete-warning"
            className="text-[12px] text-warning m-0 leading-snug rounded-[8px] border border-warning/40 bg-warning/10 px-3 py-2"
            role="status"
          >
            Os cookies salvos não incluem sessão autenticada do YouTube (LOGIN_INFO/SAPISID). Reconecte sua conta ou importe um cookies.txt atualizado.
          </p>
        )}

        {configured && (testing || sessionCheckStatus) && (
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="youtube-cookies-session-status"
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                testing
                  ? "border-border text-text-muted"
                  : sessionCheckStatus === "working"
                    ? "border-accent text-accent"
                    : sessionCheckStatus === "rejected" || sessionCheckStatus === "ytdlp_error"
                      ? "border-warning text-warning"
                      : "border-border text-text-muted"
              }`}
            >
              {testing
                ? "Testando sessão…"
                : sessionCheckStatus === "working"
                  ? "Funcionando"
                  : sessionCheckStatus === "rejected"
                    ? "Cookies recusados pelo YouTube"
                    : sessionCheckStatus === "ytdlp_error"
                      ? "Falha do yt-dlp"
                      : "Não foi possível testar"}
            </span>
            {!testing && sessionCheckStatus !== "working" && sessionCheckMessage && (
              <span className="text-[11px] text-text-muted break-words">{sessionCheckMessage}</span>
            )}
          </div>
        )}

        {configured && updatedLabel && (
          <p className="text-[11px] text-text-muted m-0">
            Última atualização: {updatedLabel}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {onConnectAuto && isMobile && (
            <button
              type="button"
              className="primary-button inline-flex items-center gap-1.5"
              disabled={busy}
              onClick={() => {
                setLocalError(null);
                void onConnectAuto(undefined);
              }}
            >
              <LogIn size={14} aria-hidden="true" />
              <span>Conectar YouTube automaticamente</span>
            </button>
          )}
          {onConnectAuto && !isMobile && (
            <div className="flex flex-wrap items-center gap-1.5">
              <select
                aria-label="Navegador para extrair cookies"
                value={selectedBrowser}
                onChange={(e) => setSelectedBrowser(e.target.value)}
                disabled={busy}
                className="h-[36px] rounded-[8px] border border-border bg-surface px-2.5 text-[12px] text-text"
              >
                {BROWSER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="primary-button inline-flex items-center gap-1.5"
                disabled={busy}
                onClick={() => {
                  setLocalError(null);
                  void onConnectAuto(selectedBrowser);
                }}
              >
                <LogIn size={14} aria-hidden="true" />
                <span>Extrair do navegador</span>
              </button>
            </div>
          )}
          <button
            type="button"
            className="secondary-button inline-flex items-center gap-1.5"
            disabled={busy}
            onClick={() => {
              setLocalError(null);
              void onPickFile();
            }}
          >
            <Upload size={14} aria-hidden="true" />
            <span>Importar cookies.txt</span>
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={busy}
            onClick={() => {
              setLocalError(null);
              setPasteOpen((prev) => !prev);
            }}
          >
            {pasteOpen ? "Fechar campo de texto" : "Colar conteúdo"}
          </button>
          {configured && onTestSession && (
            <button
              type="button"
              className="secondary-button"
              disabled={busy || testing}
              onClick={() => {
                setLocalError(null);
                void onTestSession();
              }}
            >
              {testing ? "Testando…" : "Testar sessão"}
            </button>
          )}
          {configured && (
            <button
              type="button"
              className="secondary-button inline-flex items-center gap-1.5 text-warning"
              disabled={busy}
              onClick={() => {
                setLocalError(null);
                void onClear();
              }}
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>Remover cookies</span>
            </button>
          )}
        </div>

        {pasteOpen && (
          <div className="grid gap-2 rounded-[8px] border border-border bg-surface-raised p-3">
            <label htmlFor="youtube-cookies-textarea" className="text-[12px] font-medium text-text">
              Cole aqui o conteúdo do arquivo cookies.txt (formato Netscape)
            </label>
            <textarea
              id="youtube-cookies-textarea"
              data-testid="youtube-cookies-textarea"
              rows={5}
              value={pasteDraft}
              onChange={(e) => setPasteDraft(e.target.value)}
              placeholder={"# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1799999999\tPREF\t..."}
              className="w-full rounded-[6px] border border-border bg-surface p-2 font-mono text-[11px] text-text"
              disabled={busy}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={() => setPasteOpen(false)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={busy}
                onClick={() => void handleSavePaste()}
              >
                Salvar cookies
              </button>
            </div>
          </div>
        )}

        {displayedError && (
          <p className="text-[12px] text-warning m-0 leading-snug" role="alert">
            {displayedError}
          </p>
        )}

        <div className="border-t border-border pt-2.5">
          <button
            type="button"
            className="flex items-center gap-1.5 text-[12px] font-medium text-text bg-transparent border-0 p-0 cursor-pointer"
            aria-expanded={guideOpen}
            onClick={() => onToggleGuide(!guideOpen)}
          >
            {guideOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            <span>Guia passo a passo: como obter e configurar cookies.txt</span>
          </button>

          {guideOpen && (
            <div
              data-testid="youtube-cookies-guide"
              className="mt-2.5 grid gap-2 text-[12px] text-text-muted leading-relaxed"
            >
              <ol className="m-0 pl-5 grid gap-1.5">
                <li>
                  No computador, abra uma <strong>janela anônima/privada</strong> do navegador (Chrome, Edge, Brave ou Firefox) e faça login no YouTube (de preferência com uma conta secundária).
                </li>
                <li>
                  Na mesma guia, acesse <code>youtube.com/robots.txt</code>.
                </li>
                <li>
                  Exporte os cookies no formato <strong>Netscape (cookies.txt)</strong> usando a extensão <em>Get cookies.txt LOCALLY</em> (Chrome/Edge/Brave) ou <em>cookies.txt</em> (Firefox) e feche a janela anônima <strong>sem clicar em Sair</strong>.
                </li>
                <li>
                  Toque em <strong>Importar cookies.txt</strong> acima (ou copie o texto do arquivo e use <strong>Colar conteúdo</strong> no celular).
                </li>
              </ol>
              <p className="m-0 text-[11px] text-text-muted">
                <strong>Cookies expirados?</strong> Se voltar a aparecer &ldquo;Please sign in&rdquo; ou &ldquo;Precondition check failed&rdquo;, repita a exportação e importe o novo arquivo. Os cookies ficam salvos apenas localmente no armazenamento privado do app (excluídos do backup em nuvem no Android) e nunca são exibidos nos logs.
              </p>
            </div>
          )}
        </div>
      </div>
    );
  },
);
