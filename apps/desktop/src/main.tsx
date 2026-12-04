import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AudioLines, ArrowUp, Check, ChevronDown, ChevronRight, Copy, Download, History, Library, MessageSquarePlus, Music2, Search, Settings, ShieldCheck, Trash2, Undo2, X, Zap } from "lucide-react";
import type { ActivityLogEntry, DownloadFormat, DownloadJob, DuplicateGroup, ModelStatus, SearchResult, Track, PlanCard } from "@udeck/contracts";
import { mockEngine } from "./mockEngine";
import { HttpEngine } from "./engine/httpEngine";
import "./styles.css";

type Page = "chat" | "history" | "library" | "duplicates" | "settings";
type EngineMode = "api" | "demo";
type ConnectionState = "connecting" | "connected" | "disconnected";
type ReviewPlan = { type: "download"; result: SearchResult } | { type: "retry"; job: DownloadJob } | { type: "duplicates"; details: PlanCard };
type DownloadStreamState = "inactive" | "connecting" | "connected" | "disconnected";
const httpEngine = new HttpEngine({ baseUrl: "/local-api" });
function App() {
  const [page, setPage] = useState<Page>("chat");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<ReviewPlan | null>(null);
  const [notice, setNotice] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [dupes, setDupes] = useState<DuplicateGroup[]>([]);
  const [library, setLibrary] = useState<Track[]>([]);
  const [activity, setActivity] = useState<ActivityLogEntry[]>([]);
  const [downloadJobs, setDownloadJobs] = useState<DownloadJob[]>([]);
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
  const [operationError, setOperationError] = useState("");
  const demoChosenRef = useRef(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuWasOpenRef = useRef(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const dialogTitleRef = useRef<HTMLHeadingElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const engine = engineMode === "demo" ? mockEngine : httpEngine;

  async function retryConnection(explicit = false) {
    if (explicit) demoChosenRef.current = false;
    setConnection("connecting");
    setConnectionMessage("");
    setOperationError("");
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
    const receiveJob = (job: DownloadJob) => {
      setDownloadJobs((current) => {
        const rest = current.filter((item) => item.job_id !== job.job_id);
        return [job, ...rest].sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a)).slice(0, 20);
      });
    };
    if (engineMode === "api") return httpEngine.subscribeDownloads(receiveJob, setStreamState);
    setStreamState("connected");
    return mockEngine.subscribeDownloads(receiveJob);
  }, [engineMode, connection, streamRevision]);

  function chooseDemo() {
    demoChosenRef.current = true;
    setEngineMode("demo");
    setOperationError("");
    setNotice("");
  }

  function reportFailure(action: string, error: unknown) {
    const detail = error instanceof Error ? error.message : "falha desconhecida";
    if (engineMode === "api" && error instanceof TypeError) {
      setConnection("disconnected");
      setConnectionMessage("API local desconectada: não foi possível alcançar o serviço.");
    }
    setOperationError(`${action}: ${detail}`);
  }

  async function prepareDuplicatePlan(group: DuplicateGroup) {
    setBusy(true);
    setOperationError("");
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
      reportFailure("Não foi possível preparar o plano", error);
    } finally {
      setBusy(false);
    }
  }

  async function confirmPlan() {
    if (!plan) return;
    setBusy(true);
    setOperationError("");
    try {
      if (plan.type === "duplicates") {
        await engine.applyDuplicatesPlan(plan.details.plan_id);
        setNotice(engineMode === "demo" ? "Plano de demonstração confirmado: item movido para .trash simulada." : "Plano confirmado: o item foi movido para .trash.");
      } else if (plan.type === "retry") {
        const job = await engine.retryDownload(plan.job.job_id);
        setDownloadJobs((current) => [job, ...current.filter((item) => item.job_id !== job.job_id)].sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a)).slice(0, 20));
        setNotice(engineMode === "demo" ? `Nova tentativa simulada na fila: ${job.query}` : `Nova tentativa confirmada e adicionada à fila: ${job.query}`);
      } else {
        const job = await engine.startDownload({ query: plan.result.title, source_url: plan.result.url, title: plan.result.title, format: preferredFormat });
        setDownloadJobs((current) => [job, ...current.filter((item) => item.job_id !== job.job_id)].slice(0, 20));
        setNotice(engineMode === "demo" ? `Download simulado na fila: ${job.query} (${job.format.toUpperCase()})` : `Download confirmado e adicionado à fila: ${job.query} (${job.format.toUpperCase()})`);
      }
      setPlan(null);
      setPage("chat");
    } catch (error) {
      reportFailure("A ação não foi concluída", error);
    } finally {
      setBusy(false);
    }
  }

  async function cancelDownloadJob(job: DownloadJob) {
    setJobActionId(job.job_id);
    setOperationError("");
    try {
      const updated = await engine.cancelDownload(job.job_id);
      setDownloadJobs((current) => [updated, ...current.filter((item) => item.job_id !== updated.job_id)].sort((a, b) => downloadCreatedAt(b) - downloadCreatedAt(a)).slice(0, 20));
    } catch (error) {
      reportFailure("Não foi possível cancelar o download", error);
    } finally {
      setJobActionId(null);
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
      setOperationError("Busca indisponível: conecte a API local ou escolha a demonstração.");
      return;
    }
    setPage("chat"); setBusy(true); setNotice(""); setOperationError(""); setQuery(text);
    try {
      const found = await engine.search(text);
      setResults(found);
      setExpanded(false);
    } catch (error) {
      reportFailure("A busca falhou", error);
    } finally {
      setBusy(false);
    }
  }
  async function navigate(next: Page) {
    setPage(next); setMenuOpen(false); setNotice("");
    setOperationError("");
    if (next === "chat") return;
    if (engineMode === "api" && connection !== "connected") {
      setOperationError("Esta seção precisa da API local. Reconecte ou escolha a demonstração.");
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
  function openMobileMenu() { setMenuOpen(true); }
  const destinations: { id: Page; label: string; icon: React.ReactNode; count?: string }[] = [
    { id: "chat", label: "Nova conversa", icon: <MessageSquarePlus /> },
    { id: "history", label: "Histórico", icon: <History /> },
    { id: "library", label: "Biblioteca", icon: <Library /> },
    { id: "duplicates", label: "Duplicados", icon: <Copy />, count: "1" },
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
      {(downloadJobs.length > 0 || (engineMode === "api" && connection === "connected")) && <section className="download-queue" aria-label="Fila de downloads"><header><h2>Downloads</h2><span>{downloadJobs.length} {downloadJobs.length === 1 ? "item" : "itens"}</span><span className={`stream-status ${streamState}`}>{streamStatusLabel(streamState)}</span>{engineMode === "api" && connection === "connected" && streamState === "disconnected" && <button className="secondary-button stream-reconnect" onClick={() => setStreamRevision((revision) => revision + 1)}>Reconectar eventos</button>}</header>{downloadJobs.length === 0 && <p className="queue-empty">Nenhum download nesta sessão.</p>}{downloadJobs.map((job) => <article className="download-job" key={job.job_id}><div className="download-job-main"><div className="download-job-title"><strong>{job.query}</strong><span className={`job-status ${job.status}`}>{downloadStatusLabel(job.status)}</span></div><div className="job-progress" role="progressbar" aria-label={`Progresso de ${job.query}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={job.progress_pct}><span style={{ width: `${job.progress_pct}%` }}/></div><div className="download-job-meta"><span>{job.format.toUpperCase()} · {Math.round(job.progress_pct)}%</span>{job.error_message && <span className="job-error">{job.error_message}</span>}</div></div><div className="download-job-actions">{["queued", "downloading", "converting"].includes(job.status) && <button className="secondary-button" onClick={() => void cancelDownloadJob(job)} disabled={jobActionId === job.job_id || Boolean(plan)} aria-label={`Cancelar download de ${job.query}`}>{jobActionId === job.job_id ? "Aguarde…" : "Cancelar"}</button>}{job.status === "error" && <button className="secondary-button" onClick={() => setPlan({ type: "retry", job })} disabled={Boolean(plan)} aria-label={`Repetir download de ${job.query}`}>Repetir</button>}</div></article>)}</section>}
      {operationError && <div className="operation-error" role="alert">{operationError}<button className="icon-button" aria-label="Fechar erro" onClick={() => setOperationError("")}><X size={16}/></button></div>}
      {page === "chat" && <section className="chat-page" aria-label="Conversa">
        <div className={`conversation ${results.length ? "has-results" : ""}`}>
          {!results.length && !notice ? <div className="welcome"><div className="welcome-icon"><AudioLines size={27}/></div><p className="eyebrow">SUA MÚSICA, ORGANIZADA</p><h1>O que vamos ouvir?</h1><p className="welcome-copy">Busque uma música, encontre algo na biblioteca ou organize seus arquivos.</p><div className="suggestions">
            <button onClick={() => search("Under Pressure Queen")}><span>BUSCAR</span><small>“Under Pressure Queen”</small></button><button onClick={() => navigate("library")}><span>BIBLIOTECA</span><small>“O que eu já tenho?”</small></button><button onClick={() => navigate("duplicates")}><span>ORGANIZAR</span><small>“Revisar duplicados”</small></button><button onClick={() => navigate("history")}><span>HISTÓRICO</span><small>“O que mudou?”</small></button>
          </div></div> : <div className="messages">
            {results.length > 0 && <><div className="user-bubble">{query}</div><div className="assistant-response"><div className="command-row"><button className="command-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><code>&gt;_</code><span>Buscar {results.length} resultados para “{query}”</span>{expanded ? <ChevronDown/> : <ChevronRight/>}</button>{expanded && <pre className="terminal"><span>$ ytsearch3:{query} audio</span>{results.map((result) => <span key={result.id} className="terminal-line">✓ {result.title} · {result.channel}</span>)}</pre>}</div><p className="response-copy">Encontrei estas opções. Escolha uma para revisar o plano de download.</p><div className="result-list">{results.map((result, index) => <article className="result-card" key={result.id}><div className="cover"><Music2 size={19}/><span>0{index + 1}</span></div><div className="result-info"><h3>{result.title}</h3><p>{result.channel} <span>·</span> {formatDuration(result.duration_sec)}</p>{result.similar_in_library && <div className="similar"><Search size={13}/> Parecido na biblioteca: {result.similar_track_title}</div>}</div><button className="download-button" onClick={() => setPlan({ type: "download", result })}><Download size={16}/> Baixar</button></article>)}</div><button className="quick-chip" onClick={() => search(`${query} ao vivo`)}>Nenhum destes · tentar ao vivo</button></div></>}
            {notice && <div className="notice" role="status" aria-live="polite"><Check size={17}/>{notice}<button onClick={() => setNotice("")} aria-label="Fechar aviso"><X size={15}/></button></div>}
          </div>}
        </div>
        <div className="composer-wrap"><form className="composer" onSubmit={(e) => { e.preventDefault(); void search(); }}><input aria-label="Mensagem" placeholder="Busque uma música ou faça um pedido…" value={query} onChange={(e) => setQuery(e.target.value)} /><div className="composer-footer"><span className="mode-indicator"><Zap size={14}/> Quick Mode</span><span className="mock-hint">{engineMode === "demo" ? "modo demonstração" : "API local · Quick Mode"}</span><button className="send-button" aria-label="Buscar" disabled={busy || !query.trim() || (engineMode === "api" && connection !== "connected")}>{busy ? <span className="spinner"/> : <ArrowUp size={19}/>}</button></div></form><p className="composer-disclaimer">{engineMode === "demo" ? "Ações simuladas. Nenhum arquivo será alterado." : "Downloads e alterações de arquivos só seguem após confirmação."}</p></div>
      </section>}
      {page === "library" && <section className="content-page"><PageHeading kicker="SUA COLEÇÃO" title="Biblioteca" description="Músicas registradas na biblioteca local."/><div className="empty-panel"><Library/><h2>{library.length ? `${library.length} faixas` : "Biblioteca vazia"}</h2><p>{engineMode === "demo" ? "Dados de demonstração." : "Leitura local; nenhum arquivo foi alterado."}</p>{library.map((track) => <article className="library-row" key={track.id}><div className="cover small"><Music2/></div><div><strong>{track.title}</strong><span>{track.artist} · {track.album}</span></div><span className="format-tag">{track.codec}</span></article>)}</div></section>}
      {page === "duplicates" && <section className="content-page"><PageHeading kicker="REVISÃO ASSISTIDA" title="Duplicados" description="Compare as cópias. Você decide o que acontece."/>{dupes.length === 0 && <div className="empty-panel"><Copy/><h2>Nenhum grupo de duplicados</h2><p>Não encontramos grupos para revisar.</p></div>}{dupes.map((group) => <div key={group.group_id}><div className="duplicate-toolbar"><span>1 grupo · confiança: {group.confidence_tier === "high" ? "alta" : "possível"}{group.llm_verdict ? ` (${group.llm_verdict.confidence.toFixed(2)})` : ""}</span><span className="tier">SINAIS: {group.signals.join(" · ")}</span></div><div className="duplicate-grid">{group.copies.map((copy) => { const keep = copy.index === group.rule_winner_index; const path = copy.track_id ? library.find((track) => track.id === copy.track_id)?.path : undefined; return <article key={`${group.group_id}-${copy.index}`} className={`duplicate-card ${keep ? "winner" : "candidate"}`}><div className="duplicate-label">{keep ? <><Check size={15}/> MANTER</> : <><Trash2 size={15}/> CANDIDATA À LIXEIRA</>}</div><div className="dupe-art"><Music2 size={25}/></div><h3>{copy.title} — {copy.artist}</h3><p>{path ?? `Cópia ${copy.index + 1} · caminho local disponível no plano`}</p><div className="dupe-meta"><span>{copy.codec} · {copy.bitrate_kbps} kbps</span><span>{(copy.file_size_bytes / 1_000_000).toFixed(1)} MB</span></div></article>; })}</div><div className="verdict"><span className="verdict-icon"><Zap size={17}/></span><div><strong>Vencedora pelas regras determinísticas</strong><p>{group.llm_verdict?.reason ?? "Sem sugestão do modelo."} A sugestão não executa nenhuma ação.</p></div></div><div className="action-checks"><label><input type="checkbox" checked={trashSelected} onChange={(event) => setTrashSelected(event.target.checked)}/> Mover a cópia candidata para .trash</label><small>Reversível por 30 dias · nada é apagado</small><button className="primary-button" disabled={!trashSelected || busy || !group.suggested_trash_indices.length} onClick={() => void prepareDuplicatePlan(group)}>Revisar plano</button></div></div>)}</section>}
      {page === "history" && <section className="content-page"><PageHeading kicker="ATIVIDADE LOCAL" title="Histórico" description="Acompanhe ações locais e reverta quando necessário."/><div className="filter-row" role="group" aria-label="Filtrar histórico">{["Tudo", "Downloads", "Limpeza", "Edições"].map((item) => <button key={item} className={filter === item ? "selected" : ""} aria-pressed={filter === item} onClick={() => setFilter(item)}>{item}</button>)}</div><div className="history-group"><h3>Atividade recente</h3>{activity.filter((entry) => filter === "Tudo" || (filter === "Downloads" && entry.action === "download") || (filter === "Limpeza" && ["move_to_trash", "cleanup"].includes(entry.action)) || (filter === "Edições" && ["rename", "write_tags", "embed_cover"].includes(entry.action))).map((entry) => <HistoryRow key={entry.id} icon={entry.action === "download" ? <Download/> : entry.action === "move_to_trash" || entry.action === "cleanup" ? <Trash2/> : <Undo2/>} title={activityTitle(entry)} detail={entry.undone ? "Ação desfeita" : activityDetail(entry, engineMode === "demo")} time={formatTime(entry.created_at)} undo={entry.action !== "download" && !entry.undone ? () => { void engine.undoActivity(entry.id).then((undoneEntry) => { setActivity((current) => current.map((item) => item.id === undoneEntry.id ? undoneEntry : item)); setNotice(engineMode === "demo" ? "Ação da demonstração desfeita." : "Ação desfeita."); }).catch((error: unknown) => reportFailure("Não foi possível desfazer", error)); } : undefined}/>)}</div></section>}
      {page === "settings" && <section className="content-page"><PageHeading kicker="PREFERÊNCIAS" title="Configurações" description="Preferências do cliente desktop."/><div className="settings-card"><div><strong>Modo de conversa</strong><span>Quick Mode está ativo. O modelo local é opcional.</span></div><span className="setting-pill"><Zap size={14}/> Quick Mode</span></div><div className="settings-card"><div><strong>Formato preferido</strong><span>Formato de áudio para downloads futuros.</span></div><select aria-label="Formato preferido" value={preferredFormat} onChange={(event) => setPreferredFormat(event.target.value as DownloadFormat)}><option value="m4a">M4A · recomendado</option><option value="opus">Opus</option><option value="mp3">MP3</option></select></div><div className="settings-card"><div><strong>Modelo local</strong><span>{modelStatus ? `${modelStatus.model_name} · ${modelStatus.installed ? "instalado" : "não instalado"}` : "Status indisponível"}</span></div><span className="format-tag">{modelStatus?.loaded ? "carregado" : "descarregado"}</span></div><div className="settings-card"><div><strong>yt-dlp</strong><span>Atualize o componente de busca local.</span></div><button className="secondary-button" disabled={busy} onClick={() => { setBusy(true); setOperationError(""); void engine.updateYtdlp().then((result) => setNotice(result.output_lines[0] ?? "Atualização concluída.")).catch((error: unknown) => reportFailure("Falha ao atualizar yt-dlp", error)).finally(() => setBusy(false)); }}>Verificar atualização</button></div><div className="settings-note"><ShieldCheck/><p>{engineMode === "demo" ? "A demonstração usa dados simulados e não altera arquivos." : "As operações usam a API local. Confirme cada plano antes de baixar ou alterar arquivos."}</p></div></section>}
    </main>
    {plan && <div className="modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setPlan(null); }}><section ref={dialogRef} tabIndex={-1} className="plan-card" role="dialog" aria-modal="true" aria-labelledby="plan-title"><div className="plan-heading"><span>PLANO · {plan.type === "duplicates" ? "MOVER PARA .TRASH" : plan.type === "retry" ? "NOVA TENTATIVA" : "DOWNLOAD"}</span><button className="icon-button" aria-label="Cancelar" onClick={() => setPlan(null)} disabled={busy}><X/></button></div><h2 ref={dialogTitleRef} tabIndex={-1} id="plan-title">{plan.type === "duplicates" ? "Revisar limpeza" : plan.type === "retry" ? "Confirmar nova tentativa" : "Confirmar download"}</h2><p>{plan.type === "duplicates" ? engineMode === "demo" ? "A cópia selecionada será movida para a .trash simulada." : "O arquivo listado será movido para .trash e poderá ser restaurado durante o prazo de retenção." : plan.type === "retry" ? engineMode === "demo" ? "Uma nova tarefa simulada será criada para este item." : "Uma nova tarefa será criada para repetir este download após sua confirmação." : engineMode === "demo" ? "Este item será adicionado a uma fila de download simulada." : "Este item será solicitado para download e adicionado à fila local."}</p><div className="plan-item"><Music2 size={19}/><span>{plan.type === "duplicates" ? plan.details.items.join(", ") : plan.type === "retry" ? `${plan.job.query} · ${plan.job.format.toUpperCase()}` : plan.result.title}</span></div><div className="plan-footer"><button className="secondary-button" onClick={() => setPlan(null)} disabled={busy}>Cancelar</button><button className="primary-button" onClick={() => void confirmPlan()} disabled={busy}>{busy ? "Processando…" : plan.type === "duplicates" ? "Confirmar plano" : plan.type === "retry" ? "Confirmar nova tentativa" : "Confirmar download"}</button></div><small className="simulated-note">{engineMode === "demo" ? "Demonstração · nenhuma ação real será executada" : "A ação só ocorre após sua confirmação"}</small></section></div>}
  </div>;
}

function PageHeading({ kicker, title, description }: { kicker: string; title: string; description: string }) { return <header className="page-heading"><p className="eyebrow">{kicker}</p><h1>{title}</h1><p>{description}</p></header>; }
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
  const labels: Record<DownloadJob["status"], string> = { queued: "Na fila", downloading: "Baixando", converting: "Convertendo", tagging: "Finalizando", done: "Concluído", error: "Falhou", canceled: "Cancelado" };
  return labels[status];
}
function streamStatusLabel(status: DownloadStreamState) {
  const labels: Record<DownloadStreamState, string> = { inactive: "Eventos inativos", connecting: "Conectando eventos…", connected: "Eventos ao vivo", disconnected: "Eventos desconectados" };
  return labels[status];
}
function formatDuration(seconds: number | null) { if (seconds === null) return "Duração desconhecida"; return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`; }

createRoot(document.getElementById("root")!).render(<React.StrictMode><App/></React.StrictMode>);
