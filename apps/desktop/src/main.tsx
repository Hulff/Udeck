/// <reference types="vite/client" />
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AudioLines, ArrowUp, Check, ChevronDown, ChevronRight, Copy, Download, History, Library, MessageSquarePlus, Music2, RefreshCw, Search, Settings, ShieldCheck, Trash2, TriangleAlert, Undo2, X, Zap } from "lucide-react";
import type { ActivityLogEntry, DownloadFormat, DownloadJob, DuplicateGroup, ModelStatus, SearchResult, Track, PlanCard } from "@udeck/contracts";
import { mockEngine } from "./mockEngine";
import { HttpEngine } from "./engine/httpEngine";
import { Toaster } from "./components/Toaster";
import { notify } from "./lib/notify";
import "./styles.css";

type Page = "chat" | "history" | "library" | "duplicates" | "settings";
type EngineMode = "api" | "demo";
type ConnectionState = "connecting" | "connected" | "disconnected";
type ReviewPlan =
  | { type: "download"; result: SearchResult }
  | { type: "retry"; job: DownloadJob }
  | { type: "duplicates"; details: PlanCard }
  | { type: "remove_index"; track: Track };
type DownloadStreamState = "inactive" | "connecting" | "connected" | "disconnected";
const httpEngine = new HttpEngine({ baseUrl: "/local-api" });
function App() {
  const [page, setPage] = useState<Page>("chat");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [plan, setPlan] = useState<ReviewPlan | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [dupes, setDupes] = useState<DuplicateGroup[]>([]);
  const [library, setLibrary] = useState<Track[]>([]);
  const [activity, setActivity] = useState<ActivityLogEntry[]>([]);
  const [downloadJobs, setDownloadJobs] = useState<DownloadJob[]>([]);
  const [expandedErrors, setExpandedErrors] = useState<Record<string, boolean>>({});
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const [copiedErrorId, setCopiedErrorId] = useState<string | null>(null);
  const [copiedLogId, setCopiedLogId] = useState<string | null>(null);
  const [jobActionId, setJobActionId] = useState<string | null>(null);
  const [streamState, setStreamState] = useState<DownloadStreamState>("inactive");
  const [streamRevision, setStreamRevision] = useState(0);
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null);
  const [filter, setFilter] = useState("Tudo");
  const [menuOpen, setMenuOpen] = useState(false);
  const [trashSelected, setTrashSelected] = useState(true);
  const [preferredFormat, setPreferredFormat] = useState<DownloadFormat>("m4a");
  const [engineMode, setEngineMode] = useState<EngineMode>("api");
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [connectionMessage, setConnectionMessage] = useState("");
  const demoChosenRef = useRef(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuWasOpenRef = useRef(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const dialogTitleRef = useRef<HTMLHeadingElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const pageRef = useRef<Page>(page);
  pageRef.current = page;
  const lastFocusRefreshRef = useRef<number>(0);
  const engine = engineMode === "demo" ? mockEngine : httpEngine;

  async function retryConnection(explicit = false) {
    if (explicit) demoChosenRef.current = false;
    setConnection("connecting");
    setConnectionMessage("");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch("/local-api/health", {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`API respondeu ${response.status}`);
      const body = await response.json() as { status?: string };
      if (body.status !== "ok") throw new Error("Resposta de saúde da API inválida");
      setConnection("connected");
      setConnectionMessage("API local conectada");
      if (!demoChosenRef.current) setEngineMode("api");
    } catch (error) {
      const detail = error instanceof Error && error.name === "AbortError" ? "tempo limite ao conectar" : error instanceof Error ? error.message : "falha desconhecida";
      setConnection("disconnected");
      setConnectionMessage(`API local desconectada: ${detail}`);
    } finally {
      window.clearTimeout(timeout);
    }
  }

  useEffect(() => { void retryConnection(); }, []);

  useEffect(() => {
    if (engineMode === "api" && connection !== "connected") {
      setStreamState("inactive");
      return;
    }
    setStreamState("connecting");
    setDownloadJobs([]);
    const receiveJob = (job: DownloadJob) => {
      setDownloadJobs((current) => {
        const rest = current.filter((item) => item.job_id !== job.job_id);
        return [job, ...rest].sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a)).slice(0, 20);
      });
      if (job.status === "done" && pageRef.current !== "chat") {
        void refreshActivePage(pageRef.current, true);
      }
    };
    if (engineMode === "api") return httpEngine.subscribeDownloads(receiveJob, setStreamState);
    setStreamState("connected");
    return mockEngine.subscribeDownloads(receiveJob);
  }, [engineMode, connection, streamRevision]);

  function chooseDemo() {
    demoChosenRef.current = true;
    setEngineMode("demo");
  }

  function reportFailure(action: string, error: unknown, onRetry?: () => void) {
    const detail = error instanceof Error ? error.message : "Tente de novo.";
    if (engineMode === "api" && error instanceof TypeError) {
      setConnection("disconnected");
      setConnectionMessage("API local desconectada: não foi possível alcançar o serviço.");
    }
    if (/track not found|faixa não encontrada/i.test(detail)) {
      void refreshActivePage(pageRef.current, true);
      notify.info({
        id: "library:refreshed-missing",
        title: "Biblioteca atualizada",
        description: "A faixa não existe mais.",
      });
      return;
    }
    const cleanDescription = /failed to fetch|networkerror|load failed/i.test(detail)
      ? "Serviço local indisponível. Tente de novo."
      : detail;
    notify.error({
      id: `err:${action}`,
      title: action,
      description: cleanDescription,
      onRetry,
    });
  }

  async function refreshActivePage(targetPage: Page = pageRef.current, silent = false) {
    if (targetPage === "chat") return;
    if (engineMode === "api" && connection !== "connected") return;
    if (!silent) setRefreshing(true);
    try {
      if (targetPage === "library") setLibrary(await engine.refreshLibrary());
      if (targetPage === "duplicates") {
        const [groups, tracks] = await Promise.all([engine.listDuplicates(), engine.listLibrary()]);
        setDupes(groups);
        setLibrary(tracks);
      }
      if (targetPage === "history") setActivity(await engine.listActivity());
      if (targetPage === "settings") setModelStatus(await engine.getModelStatus());
    } catch (error) {
      if (!silent) reportFailure(`Não foi possível atualizar ${targetPage}`, error, () => void refreshActivePage(targetPage));
    } finally {
      if (!silent) setRefreshing(false);
    }
  }

  async function prepareDuplicatePlan(group: DuplicateGroup) {
    setBusy(true);
    try {
      const targetIndex = group.suggested_trash_indices[0];
      const target = group.copies.find((copy) => copy.index === targetIndex);
      if (!target) throw new Error("O grupo não informa uma cópia candidata válida.");
      const details = await engine.planDuplicatesApply(group.group_id, [{
        type: "move_to_trash",
        target_index: targetIndex,
        artist: target.artist,
        title: target.title,
      }]);
      setPlan({ type: "duplicates", details });
    } catch (error) {
      reportFailure("Não foi possível preparar o plano", error, () => void prepareDuplicatePlan(group));
    } finally {
      setBusy(false);
    }
  }

  async function confirmPlan() {
    if (!plan) return;
    setBusy(true);
    try {
      if (plan.type === "duplicates") {
        await engine.applyDuplicatesPlan(plan.details.plan_id);
        await refreshActivePage("duplicates", true);
        notify.success({
          title: "Movido para .trash",
          description: engineMode === "demo" ? "Item movido na demonstração." : "Item movido para .trash.",
        });
      } else if (plan.type === "remove_index") {
        await engine.removeTrackFromIndex(plan.track.id);
        setLibrary((current) => current.filter((item) => item.id !== plan.track.id));
        notify.success({
          title: "Removida do índice",
          description: plan.track.title,
        });
      } else if (plan.type === "retry") {
        const job = await engine.retryDownload(plan.job.job_id);
        setDownloadJobs((current) => [job, ...current.filter((item) => item.job_id !== job.job_id)].sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a)).slice(0, 20));
        notify.success({
          title: "Na fila",
          description: `${job.query} · ${job.format.toUpperCase()}`,
        });
      } else {
        const job = await engine.startDownload({ query: plan.result.title, source_url: plan.result.url, title: plan.result.title, format: preferredFormat });
        setDownloadJobs((current) => [job, ...current.filter((item) => item.job_id !== job.job_id)].slice(0, 20));
        notify.success({
          title: "Na fila",
          description: `${job.query} · ${job.format.toUpperCase()}`,
        });
      }
      setPlan(null);
      setPage("chat");
    } catch (error) {
      reportFailure("Algo deu errado", error, () => void confirmPlan());
    } finally {
      setBusy(false);
    }
  }

  async function cancelDownloadJob(job: DownloadJob) {
    setJobActionId(job.job_id);
    try {
      const updated = await engine.cancelDownload(job.job_id);
      setDownloadJobs((current) => [updated, ...current.filter((item) => item.job_id !== updated.job_id)].sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a)).slice(0, 20));
    } catch (error) {
      reportFailure("Não foi possível cancelar o download", error, () => void cancelDownloadJob(job));
    } finally {
      setJobActionId(null);
    }
  }

  async function deleteDownloadJob(job: DownloadJob) {
    setJobActionId(job.job_id);
    try {
      await engine.deleteDownloadJob(job.job_id);
      setDownloadJobs((current) => current.filter((item) => item.job_id !== job.job_id));
    } catch (error) {
      reportFailure("Não foi possível apagar o log de download", error, () => void deleteDownloadJob(job));
    } finally {
      setJobActionId(null);
    }
  }

  async function copyJobError(job: DownloadJob) {
    if (!job.error_message || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(job.error_message);
      setCopiedErrorId(job.job_id);
      window.setTimeout(() => setCopiedErrorId((current) => (current === job.job_id ? null : current)), 1800);
    } catch {
      reportFailure("Não foi possível copiar o erro", new Error("Área de transferência indisponível"));
    }
  }

  async function copyJobLog(job: DownloadJob) {
    const text = (job.log_tail ?? []).join("\n");
    if (!text || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedLogId(job.job_id);
      window.setTimeout(() => setCopiedLogId((current) => (current === job.job_id ? null : current)), 1800);
    } catch {
      reportFailure("Não foi possível copiar os detalhes", new Error("Área de transferência indisponível"));
    }
  }

  async function clearDownloadLogs() {
    setBusy(true);
    try {
      await engine.clearDownloadLogs();
      setDownloadJobs((current) => current.filter((item) => !["done", "error", "canceled"].includes(item.status)));
    } catch (error) {
      reportFailure("Não foi possível limpar os logs de download", error, () => void clearDownloadLogs());
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!menuOpen) {
      if (menuWasOpenRef.current) {
        menuWasOpenRef.current = false;
        menuButtonRef.current?.focus();
      }
      return;
    }
    menuWasOpenRef.current = true;
    document.querySelector<HTMLButtonElement>("#primary-navigation button")?.focus();
    const handleMenuKeys = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMenuOpen(false);
        return;
      }
      if (event.key !== "Tab" || !sidebarRef.current) return;
      const focusable = [...sidebarRef.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)')];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && (document.activeElement === first || !sidebarRef.current.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !sidebarRef.current.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleMenuKeys);
    return () => window.removeEventListener("keydown", handleMenuKeys);
  }, [menuOpen]);

  useEffect(() => {
    if (!plan) return;
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    dialogTitleRef.current?.focus();
    const handleDialogKeys = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setPlan(null);
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>("button:not(:disabled)")];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current || document.activeElement === dialogTitleRef.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current || document.activeElement === dialogTitleRef.current)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleDialogKeys);
    return () => {
      window.removeEventListener("keydown", handleDialogKeys);
      returnFocusRef.current?.focus();
    };
  }, [plan]);

  async function search(text = query) {
    if (!text.trim()) return;
    if (engineMode === "api" && connection !== "connected") {
      notify.error({ id: "err:search-offline", title: "Busca indisponível", description: "Conecte a API local ou escolha a demonstração.", onRetry: () => void retryConnection(true) });
      return;
    }
    setPage("chat"); setBusy(true); setQuery(text);
    try {
      const found = await engine.search(text);
      setResults(found);
      setExpanded(false);
    } catch (error) {
      reportFailure("A busca falhou", error, () => void search(text));
    } finally {
      setBusy(false);
    }
  }
  async function navigate(next: Page) {
    setPage(next); setMenuOpen(false);
    if (next === "chat") return;
    if (engineMode === "api" && connection !== "connected") {
      notify.error({ id: "err:nav-offline", title: "API local desconectada", description: "Reconecte ou escolha a demonstração.", onRetry: () => void retryConnection(true) });
      return;
    }
    setBusy(true);
    try {
      if (next === "library") setLibrary(await engine.listLibrary());
      if (next === "duplicates") {
        const [groups, tracks] = await Promise.all([engine.listDuplicates(), engine.listLibrary()]);
        setDupes(groups);
        setLibrary(tracks);
      }
      if (next === "history") setActivity(await engine.listActivity());
      if (next === "settings") setModelStatus(await engine.getModelStatus());
    } catch (error) {
      reportFailure(`Não foi possível abrir ${next}`, error);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const onFocus = () => {
      if (pageRef.current === "chat") return;
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < 10_000) return;
      lastFocusRefreshRef.current = now;
      void refreshActivePage(pageRef.current, true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [engineMode, connection]);

  function openMobileMenu() { setMenuOpen(true); }
  const destinations: { id: Page; label: string; icon: React.ReactNode; count?: string }[] = [
    { id: "chat", label: "Nova conversa", icon: <MessageSquarePlus /> },
    { id: "history", label: "Histórico", icon: <History /> },
    { id: "library", label: "Biblioteca", icon: <Library /> },
    { id: "duplicates", label: "Duplicados", icon: <Copy />, count: dupes.length > 0 ? String(dupes.length) : undefined },
  ];

  return <div className="app-shell">
    <aside ref={sidebarRef} id="primary-sidebar" className={`sidebar ${menuOpen ? "mobile-open" : ""}`} role={menuOpen ? "dialog" : undefined} aria-modal={menuOpen || undefined} aria-label={menuOpen ? "Menu principal" : undefined}>
      <a className="brand" href="#home" onClick={(e) => { e.preventDefault(); navigate("chat"); }}><span className="brand-mark"><Music2 size={20}/></span>Udeck</a>
      <div className="prototype-label"><span/> {engineMode === "demo" ? "Demonstração · dados simulados" : "Protótipo · API local"}</div>
      <nav id="primary-navigation" aria-label="Navegação principal">{destinations.map((item) => <button key={item.id} className={`nav-item ${page === item.id ? "active" : ""}`} aria-current={page === item.id ? "page" : undefined} onClick={() => navigate(item.id)}>{item.icon}<span>{item.label}</span>{item.count && <small>{item.count}</small>}</button>)}</nav>
      <div className="sidebar-bottom"><button className={`nav-item ${page === "settings" ? "active" : ""}`} onClick={() => navigate("settings")}><Settings/><span>Configurações</span></button><div className="local-status"><span className="status-dot"/> {engineMode === "demo" ? "Dados simulados" : connection === "connected" ? "API local conectada" : connection === "connecting" ? "Conectando à API local" : "API local desconectada"}</div>{engineMode === "demo" && <small className="demo-hint">Dica: pesquise “falha simulada” para ver a confirmação de nova tentativa.</small>}</div>
    </aside>
    {menuOpen && <div className="scrim" aria-hidden="true" onClick={() => setMenuOpen(false)}/>}
    <main className="main-area">
      <header className="topbar"><button ref={menuButtonRef} className="icon-button mobile-menu" aria-label="Abrir menu" aria-expanded={menuOpen} aria-controls="primary-sidebar" onClick={openMobileMenu}>☰</button><span className="mobile-brand">Udeck</span><span className="topbar-note"><ShieldCheck size={15}/> Seus arquivos ficam no dispositivo</span></header>
      <section className={`connection-panel ${connection}`} aria-label="Conexão com a API local" aria-live="polite">
        <span className="connection-indicator" aria-hidden="true"/>
        <span className="connection-copy"><strong>{engineMode === "demo" ? `Demonstração ativa · API ${connection === "connected" ? "conectada" : connection === "connecting" ? "verificando" : "desconectada"}` : connection === "connecting" ? "Conectando à API local…" : connection === "connected" ? "API local conectada" : "API local desconectada"}</strong><small>{engineMode === "demo" ? "Ações e dados são simulados." : connection === "disconnected" ? connectionMessage || "Tente novamente ou use a demonstração." : connection === "connected" ? "Busca e leitura usam o serviço local." : "Verificando o serviço local."}</small></span>
        {connection !== "connected" && <button className="secondary-button connection-action" onClick={() => void retryConnection(true)} disabled={connection === "connecting" || Boolean(plan)}>Tentar conexão</button>}
        {engineMode !== "demo" && <button className="secondary-button connection-action" onClick={chooseDemo} disabled={Boolean(plan)}>Usar demonstração</button>}
        {engineMode === "demo" && connection === "connected" && <button className="secondary-button connection-action" onClick={() => setEngineMode("api")} disabled={Boolean(plan)}>Usar API local</button>}
      </section>
      {(downloadJobs.length > 0 || (engineMode === "api" && connection === "connected")) && <section className="download-queue" aria-label="Fila de downloads"><header><h2>Downloads</h2><span>{downloadJobs.length} {downloadJobs.length === 1 ? "item" : "itens"}</span><span className={`stream-status ${streamState}`}>{streamStatusLabel(streamState)}</span>{downloadJobs.some((job) => ["done", "error", "failed", "canceled"].includes(job.status)) && <button className="secondary-button queue-clear" onClick={() => void clearDownloadLogs()} disabled={busy || Boolean(plan)}>Limpar logs</button>}{engineMode === "api" && connection === "connected" && streamState === "disconnected" && <button className="secondary-button stream-reconnect" onClick={() => setStreamRevision((revision) => revision + 1)}>Reconectar eventos</button>}</header>{downloadJobs.length === 0 ? <p className="queue-empty">Nenhum download nesta sessão.</p> : <div className="download-list">{downloadJobs.map((job) => { const isErrorExpanded = Boolean(expandedErrors[job.job_id]); const isFailed = job.status === "error" || job.status === "failed"; const logLines = job.log_tail ?? []; const isLogExpanded = expandedLogs[job.job_id] ?? (isFailed && logLines.length > 0); const stageKey = (job.stage ?? job.status) as DownloadJob["status"]; const isIndeterminate = job.progress === null; const pct = Math.round(job.progress ?? job.progress_pct); const speedText = formatSpeed(job.speed); const etaText = formatEta(job.eta); return <article className="download-job" key={job.job_id}><div className="download-job-main"><div className="download-job-title"><strong>{job.query}</strong><div className="download-job-badges"><span className={`job-status ${job.status}`}>{downloadStatusLabel(stageKey)}</span><span className="job-format-progress">{job.format.toUpperCase()} · {isIndeterminate ? "…" : `${pct}%`}{speedText ? ` · ${speedText}` : ""}{etaText ? ` · ${etaText}` : ""}</span></div></div><div className={`job-progress ${isIndeterminate ? "indeterminate" : ""}`} role="progressbar" aria-label={`Progresso de ${job.query}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={isIndeterminate ? undefined : pct}><span style={isIndeterminate ? undefined : { width: `${pct}%` }}/></div>{job.error_message && <div className="job-error-wrap"><p className={`job-error ${isErrorExpanded ? "expanded" : "clamped"}`}>{job.error_message}</p><div className="job-error-actions"><button type="button" className="text-link-button" onClick={() => setExpandedErrors((current) => ({ ...current, [job.job_id]: !isErrorExpanded }))} aria-expanded={isErrorExpanded}>{isErrorExpanded ? "Recolher" : "Expandir"}</button><button type="button" className="text-link-button" onClick={() => void copyJobError(job)}>{copiedErrorId === job.job_id ? "Copiado" : "Copiar"}</button></div></div>}{logLines.length > 0 && <div className="job-log-wrap"><div className="job-log-bar"><button type="button" className="job-log-toggle" aria-expanded={isLogExpanded} onClick={() => setExpandedLogs((current) => ({ ...current, [job.job_id]: !isLogExpanded }))}><code>&gt;_</code><span>Ver detalhes ({logLines.length})</span>{isLogExpanded ? <ChevronDown size={15}/> : <ChevronRight size={15}/>}</button>{isLogExpanded && <button type="button" className="text-link-button" onClick={() => void copyJobLog(job)}>{copiedLogId === job.job_id ? "Copiado" : "Copiar"}</button>}</div>{isLogExpanded && <pre className="job-terminal" ref={(el) => { if (el) el.scrollTop = el.scrollHeight; }}>{logLines.map((line, idx) => <span key={idx} className={isFailed && idx >= Math.max(0, logLines.length - 3) ? "job-terminal-highlight" : ""}>{line}</span>)}</pre>}</div>}</div><div className="download-job-actions">{["queued", "resolving", "downloading", "converting", "tagging", "indexing"].includes(job.status) && <button className="secondary-button" onClick={() => void cancelDownloadJob(job)} disabled={jobActionId === job.job_id || Boolean(plan)} aria-label={`Cancelar download de ${job.query}`}>{jobActionId === job.job_id ? "Aguarde…" : "Cancelar"}</button>}{isFailed && <button className="secondary-button" onClick={() => setPlan({ type: "retry", job })} disabled={Boolean(plan)} aria-label={`Repetir download de ${job.query}`}>Repetir</button>}{["done", "error", "failed", "canceled"].includes(job.status) && <button className="secondary-button" onClick={() => void deleteDownloadJob(job)} disabled={jobActionId === job.job_id || Boolean(plan)} aria-label={`Apagar log de ${job.query}`}>Apagar</button>}</div></article>; })}</div>}</section>}
      {page === "chat" && <section className="chat-page" aria-label="Conversa">
        <div className={`conversation ${results.length ? "has-results" : ""}`}>
          {!results.length ? <div className="welcome"><div className="welcome-icon"><AudioLines size={27}/></div><p className="eyebrow">SUA MÚSICA, ORGANIZADA</p><h1>O que vamos ouvir?</h1><p className="welcome-copy">Busque uma música, encontre algo na biblioteca ou organize seus arquivos.</p><div className="suggestions">
            <button onClick={() => search("Under Pressure Queen")}><span>BUSCAR</span><small>“Under Pressure Queen”</small></button><button onClick={() => navigate("library")}><span>BIBLIOTECA</span><small>“O que eu já tenho?”</small></button><button onClick={() => navigate("duplicates")}><span>ORGANIZAR</span><small>“Revisar duplicados”</small></button><button onClick={() => navigate("history")}><span>HISTÓRICO</span><small>“O que mudou?”</small></button>
          </div></div> : <div className="messages">
            <div className="user-bubble">{query}</div><div className="assistant-response"><div className="command-row"><button className="command-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><code>&gt;_</code><span>Buscar {results.length} resultados para “{query}”</span>{expanded ? <ChevronDown/> : <ChevronRight/>}</button>{expanded && <pre className="terminal"><span>$ ytsearch3:{query} audio</span>{results.map((result) => <span key={result.id} className="terminal-line">✓ {result.title} · {result.channel}</span>)}</pre>}</div><p className="response-copy">Encontrei estas opções. Escolha uma para revisar o plano de download.</p><div className="result-list">{results.map((result, index) => <article className="result-card" key={result.id}><div className="cover"><Music2 size={19}/><span>0{index + 1}</span></div><div className="result-info"><h3>{result.title}</h3><p>{result.channel} <span>·</span> {formatDuration(result.duration_sec)}</p>{result.similar_in_library && <div className="similar"><Search size={13}/> Parecido na biblioteca: {result.similar_track_title}</div>}</div><button className="download-button" onClick={() => setPlan({ type: "download", result })}><Download size={16}/> Baixar</button></article>)}</div><button className="quick-chip" onClick={() => search(`${query} ao vivo`)}>Nenhum destes · tentar ao vivo</button></div>
          </div>}
        </div>
        <div className="composer-wrap"><form className="composer" onSubmit={(e) => { e.preventDefault(); void search(); }}><input aria-label="Mensagem" placeholder="Busque uma música ou faça um pedido…" value={query} onChange={(e) => setQuery(e.target.value)} /><div className="composer-footer"><span className="mode-indicator"><Zap size={14}/> Quick Mode</span><span className="mock-hint">{engineMode === "demo" ? "modo demonstração" : "API local · Quick Mode"}</span><button className="send-button" aria-label="Buscar" disabled={busy || !query.trim() || (engineMode === "api" && connection !== "connected")}>{busy ? <span className="spinner"/> : <ArrowUp size={19}/>}</button></div></form><p className="composer-disclaimer">{engineMode === "demo" ? "Ações simuladas. Nenhum arquivo será alterado." : "Downloads e alterações de arquivos só seguem após confirmação."}</p></div>
      </section>}
      {page === "library" && (() => {
        const presentCount = library.filter((track) => track.status !== "missing").length;
        return <section className="content-page"><PageHeading kicker="SUA COLEÇÃO" title="Biblioteca" description="Músicas registradas na biblioteca local." onRefresh={() => void refreshActivePage("library")} refreshing={refreshing}/><div className="empty-panel"><Library/><h2>{presentCount ? `${presentCount} ${presentCount === 1 ? "faixa" : "faixas"}` : "Biblioteca vazia"}</h2><p>{engineMode === "demo" ? "Dados de demonstração." : "Leitura local; nenhum arquivo foi alterado."}</p>{library.map((track) => { const isMissing = track.status === "missing"; return <article className={`library-row ${isMissing ? "missing" : ""}`} key={track.id}><div className="cover small">{isMissing ? <TriangleAlert size={16} className="missing-icon"/> : <Music2/>}</div><div className="library-row-copy"><strong>{track.title}</strong><span>{track.artist || "Artista desconhecido"}{track.album ? ` · ${track.album}` : ""}</span>{isMissing && <span className="missing-label">Arquivo não encontrado</span>}</div>{isMissing ? <div className="missing-actions"><button type="button" className="secondary-button" onClick={() => void search(`${track.artist} ${track.title}`.trim())}>Baixar de novo</button><button type="button" className="secondary-button" onClick={() => setPlan({ type: "remove_index", track })}>Remover do índice</button></div> : <span className="format-tag">{track.codec}</span>}</article>; })}</div></section>;
      })()}
      {page === "duplicates" && <section className="content-page"><PageHeading kicker="REVISÃO ASSISTIDA" title="Duplicados" description="Compare as cópias. Você decide o que acontece." onRefresh={() => void refreshActivePage("duplicates")} refreshing={refreshing}/>{dupes.length === 0 && <div className="empty-panel"><Copy/><h2>Nenhum grupo de duplicados</h2><p>Não encontramos grupos para revisar.</p></div>}{dupes.map((group) => <div key={group.group_id}><div className="duplicate-toolbar"><span>1 grupo · confiança: {group.confidence_tier === "high" ? "alta" : "possível"}{group.llm_verdict ? ` (${group.llm_verdict.confidence.toFixed(2)})` : ""}</span><span className="tier">SINAIS: {group.signals.join(" · ")}</span></div><div className="duplicate-grid">{group.copies.map((copy) => { const keep = copy.index === group.rule_winner_index; const path = copy.track_id ? library.find((track) => track.id === copy.track_id)?.path : undefined; return <article key={`${group.group_id}-${copy.index}`} className={`duplicate-card ${keep ? "winner" : "candidate"}`}><div className="duplicate-label">{keep ? <><Check size={15}/> MANTER</> : <><Trash2 size={15}/> CANDIDATA À LIXEIRA</>}</div><div className="dupe-art"><Music2 size={25}/></div><h3>{copy.title} — {copy.artist}</h3><p>{path ?? `Cópia ${copy.index + 1} · caminho local disponível no plano`}</p><div className="dupe-meta"><span>{copy.codec} · {copy.bitrate_kbps} kbps</span><span>{(copy.file_size_bytes / 1_000_000).toFixed(1)} MB</span></div></article>; })}</div><div className="verdict"><span className="verdict-icon"><Zap size={17}/></span><div><strong>Vencedora pelas regras determinísticas</strong><p>{group.llm_verdict?.reason ?? "Sem sugestão do modelo."} A sugestão não executa nenhuma ação.</p></div></div><div className="action-checks"><label><input type="checkbox" checked={trashSelected} onChange={(event) => setTrashSelected(event.target.checked)}/> Mover a cópia candidata para .trash</label><small>Reversível por 30 dias · nada é apagado</small><button className="primary-button" disabled={!trashSelected || busy || !group.suggested_trash_indices.length} onClick={() => void prepareDuplicatePlan(group)}>Revisar plano</button></div></div>)}</section>}
      {page === "history" && <section className="content-page"><PageHeading kicker="ATIVIDADE LOCAL" title="Histórico" description="Acompanhe ações locais e reverta quando necessário." onRefresh={() => void refreshActivePage("history")} refreshing={refreshing}/><div className="filter-row" role="group" aria-label="Filtrar histórico">{["Tudo", "Downloads", "Limpeza", "Edições"].map((item) => <button key={item} className={filter === item ? "selected" : ""} aria-pressed={filter === item} onClick={() => setFilter(item)}>{item}</button>)}</div><div className="history-group"><h3>Atividade recente</h3>{activity.filter((entry) => filter === "Tudo" || (filter === "Downloads" && entry.action === "download") || (filter === "Limpeza" && ["move_to_trash", "cleanup"].includes(entry.action)) || (filter === "Edições" && ["rename", "write_tags", "embed_cover"].includes(entry.action))).map((entry) => <HistoryRow key={entry.id} icon={entry.action === "download" ? <Download/> : entry.action === "move_to_trash" || entry.action === "cleanup" ? <Trash2/> : <Undo2/>} title={activityTitle(entry)} detail={entry.undone ? "Ação desfeita" : activityDetail(entry, engineMode === "demo")} time={formatTime(entry.created_at)} undo={entry.action !== "download" && !entry.undone ? () => { void engine.undoActivity(entry.id).then((undoneEntry) => { setActivity((current) => current.map((item) => item.id === undoneEntry.id ? undoneEntry : item)); notify.success({ title: "Ação desfeita", description: engineMode === "demo" ? "Registro revertido na demonstração." : "Registro revertido." }); }).catch((error: unknown) => reportFailure("Não foi possível desfazer", error)); } : undefined}/>)}</div></section>}
      {page === "settings" && <section className="content-page"><PageHeading kicker="PREFERÊNCIAS" title="Configurações" description="Preferências do cliente desktop."/><div className="settings-card"><div><strong>Modo de conversa</strong><span>Quick Mode está ativo. O modelo local é opcional.</span></div><span className="setting-pill"><Zap size={14}/> Quick Mode</span></div><div className="settings-card"><div><strong>Formato preferido</strong><span>Formato de áudio para downloads futuros.</span></div><select aria-label="Formato preferido" value={preferredFormat} onChange={(event) => setPreferredFormat(event.target.value as DownloadFormat)}><option value="m4a">M4A · recomendado</option><option value="opus">Opus</option><option value="mp3">MP3</option></select></div><div className="settings-card"><div><strong>Modelo local</strong><span>{modelStatus ? `${modelStatus.model_name} · ${modelStatus.installed ? "instalado" : "não instalado"}` : "Status indisponível"}</span></div><span className="format-tag">{modelStatus?.loaded ? "carregado" : "descarregado"}</span></div><div className="settings-card"><div><strong>yt-dlp</strong><span>Atualize o componente de busca local.</span></div><button className="secondary-button" disabled={busy} onClick={() => { setBusy(true); void engine.updateYtdlp().then((result) => notify.success({ title: "yt-dlp atualizado", description: result.output_lines[0] ?? "Atualização concluída." })).catch((error: unknown) => reportFailure("Falha ao atualizar yt-dlp", error)).finally(() => setBusy(false)); }}>Verificar atualização</button></div><div className="settings-note"><ShieldCheck/><p>{engineMode === "demo" ? "A demonstração usa dados simulados e não altera arquivos." : "As operações usam a API local. Confirme cada plano antes de baixar ou alterar arquivos."}</p></div></section>}
    </main>
    <Toaster />
    {plan && <div className="modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setPlan(null); }}><section ref={dialogRef} tabIndex={-1} className="plan-card" role="dialog" aria-modal="true" aria-labelledby="plan-title"><div className="plan-heading"><span>PLANO · {plan.type === "duplicates" ? "MOVER PARA .TRASH" : plan.type === "remove_index" ? "REMOVER DO ÍNDICE" : plan.type === "retry" ? "NOVA TENTATIVA" : "DOWNLOAD"}</span><button className="icon-button" aria-label="Cancelar" onClick={() => setPlan(null)} disabled={busy}><X/></button></div><h2 ref={dialogTitleRef} tabIndex={-1} id="plan-title">{plan.type === "duplicates" ? "Revisar limpeza" : plan.type === "remove_index" ? "Remover do índice" : plan.type === "retry" ? "Confirmar nova tentativa" : "Confirmar download"}</h2><p>{plan.type === "duplicates" ? engineMode === "demo" ? "A cópia selecionada será movida para a .trash simulada." : "O arquivo listado será movido para .trash e poderá ser restaurado durante o prazo de retenção." : plan.type === "remove_index" ? "O registro será removido da biblioteca local. O histórico e os arquivos no disco não serão alterados." : plan.type === "retry" ? engineMode === "demo" ? "Uma nova tarefa simulada será criada para este item." : "Uma nova tarefa será criada para repetir este download após sua confirmação." : engineMode === "demo" ? "Este item será adicionado a uma fila de download simulada." : "Este item será solicitado para download e adicionado à fila local."}</p><div className="plan-item"><Music2 size={19}/><span>{plan.type === "duplicates" ? plan.details.items.join(", ") : plan.type === "remove_index" ? `${plan.track.title}${plan.track.artist ? ` — ${plan.track.artist}` : ""}` : plan.type === "retry" ? `${plan.job.query} · ${plan.job.format.toUpperCase()}` : plan.result.title}</span></div><div className="plan-footer"><button className="secondary-button" onClick={() => setPlan(null)} disabled={busy}>Cancelar</button><button className="primary-button" onClick={() => void confirmPlan()} disabled={busy}>{busy ? "Processando…" : plan.type === "duplicates" ? "Confirmar plano" : plan.type === "remove_index" ? "Remover do índice" : plan.type === "retry" ? "Confirmar nova tentativa" : "Confirmar download"}</button></div><small className="simulated-note">{engineMode === "demo" ? "Demonstração · nenhuma ação real será executada" : "A ação só ocorre após sua confirmação"}</small></section></div>}
  </div>;
}

function PageHeading({ kicker, title, description, onRefresh, refreshing }: { kicker: string; title: string; description: string; onRefresh?: () => void; refreshing?: boolean }) {
  return <header className="page-heading"><div className="page-heading-row"><div className="page-heading-copy"><p className="eyebrow">{kicker}</p><h1>{title}</h1></div>{onRefresh && <button type="button" className="secondary-button refresh-button" onClick={onRefresh} disabled={refreshing} aria-busy={refreshing} aria-label="Atualizar biblioteca" title="Atualizar biblioteca"><RefreshCw size={18} className={refreshing ? "spin-icon" : ""}/><span className="refresh-label">Atualizar</span></button>}</div><p>{description}</p></header>;
}
function HistoryRow({ icon, title, detail, time, undo }: { icon: React.ReactNode; title: string; detail: string; time: string; undo?: () => void }) { return <article className="history-row"><span className="history-icon">{icon}</span><div className="history-copy"><strong>{title}</strong><span>{detail}</span></div><time>{time}</time>{undo && <button className="undo-button" onClick={undo}><Undo2 size={15}/> Desfazer</button>}</article>; }
function activityTitle(entry: ActivityLogEntry) {
  const target = entry.targets.join(", ");
  if (entry.action === "download") return `Baixou ${target}`;
  if (entry.action === "move_to_trash" || entry.action === "cleanup") return `Moveu ${target} para .trash`;
  if (["rename", "write_tags", "embed_cover"].includes(entry.action)) return `Editou ${target}`;
  return `${entry.action}: ${target}`;
}
function activityDetail(entry: ActivityLogEntry, demo: boolean) {
  if (entry.action === "download") return demo ? "Adicionado à biblioteca simulada" : "Adicionado à biblioteca local";
  if (entry.action === "move_to_trash" || entry.action === "cleanup") return demo ? "Expira em 30 dias · reversível (simulado)" : "Expira em 30 dias · reversível";
  return demo ? "Alteração simulada · reversível" : "Alteração local · reversível";
}
function formatTime(value: number | string) { const date = typeof value === "number" ? new Date(value * 1000) : new Date(value); return date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }); }
function downloadCreatedAt(job: DownloadJob) { return typeof job.created_at === "number" ? job.created_at * 1000 : new Date(job.created_at).getTime(); }
function downloadStatusLabel(status: DownloadJob["status"]) {
  const labels: Record<DownloadJob["status"], string> = {
    queued: "Na fila",
    resolving: "Resolvendo",
    downloading: "Baixando",
    converting: "Convertendo",
    tagging: "Aplicando tags",
    indexing: "Indexando",
    done: "Concluído",
    error: "Falhou",
    failed: "Falhou",
    canceled: "Cancelado",
  };
  return labels[status] ?? status;
}
function formatSpeed(bytesPerSec?: number | null) {
  if (!bytesPerSec || bytesPerSec <= 0) return "";
  if (bytesPerSec >= 1_000_000) return `${(bytesPerSec / 1_000_000).toFixed(1)} MB/s`;
  return `${Math.round(bytesPerSec / 1000)} KB/s`;
}
function formatEta(seconds?: number | null) {
  if (seconds === null || seconds === undefined || seconds < 0) return "";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}
function streamStatusLabel(status: DownloadStreamState) {
  const labels: Record<DownloadStreamState, string> = { inactive: "Eventos inativos", connecting: "Conectando eventos…", connected: "Eventos ao vivo", disconnected: "Eventos desconectados" };
  return labels[status];
}
function formatDuration(seconds: number | null) { if (seconds === null) return "Duração desconhecida"; return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`; }

function DevToastsPage() {
  const [openDialog, setOpenDialog] = useState(false);
  return (
    <div className="app-shell">
      <main className="main-area">
        <header className="topbar">
          <span className="topbar-note"><ShieldCheck size={15}/> Seus arquivos ficam no dispositivo</span>
        </header>
        <section className="content-page">
          <PageHeading kicker="DEV" title="Preview de notificações" description="Validação visual do Toaster no canto superior direito." />
          <div className="filter-row" style={{ flexWrap: "wrap" }}>
            <button type="button" className="primary-button" onClick={() => notify.success({ title: "Na fila", description: "Polyphia - DEVIL GET BEHIND ME (Visualizer) · M4A" })}>
              Sucesso
            </button>
            <button type="button" className="secondary-button" onClick={() => notify.error({
              id: "err:duplicates:apply",
              title: "Algo deu errado",
              description: "Não foi possível aplicar o plano. Tente de novo.",
              onRetry: async () => { await new Promise((r) => setTimeout(r, 600)); },
            })}>
              Erro (dedup)
            </button>
            <button type="button" className="secondary-button" onClick={() => notify.info({ id: "info:queued", title: "Já está na fila", description: "Under Pressure (2017 Remaster)" })}>
              Info
            </button>
            <button type="button" className="secondary-button" onClick={() => setOpenDialog(true)}>
              Abrir diálogo
            </button>
          </div>
          {openDialog && (
            <div className="modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpenDialog(false); }}>
              <section className="plan-card" role="dialog" aria-modal="true" aria-labelledby="dev-plan-title">
                <div className="plan-heading">
                  <span>PLANO · MOVER PARA .TRASH</span>
                  <button type="button" className="icon-button" aria-label="Cancelar" onClick={() => setOpenDialog(false)}><X/></button>
                </div>
                <h2 id="dev-plan-title">Revisar limpeza</h2>
                <p>Diálogo de teste para validar z-index acima do backdrop.</p>
                <div className="plan-footer">
                  <button type="button" className="secondary-button" onClick={() => setOpenDialog(false)}>Fechar</button>
                </div>
              </section>
            </div>
          )}
        </section>
      </main>
      <Toaster />
    </div>
  );
}

const isDevToastsRoute = import.meta.env.DEV && window.location.pathname === "/dev/toasts";
createRoot(document.getElementById("root")!).render(<React.StrictMode>{isDevToastsRoute ? <DevToastsPage/> : <App/>}</React.StrictMode>);
