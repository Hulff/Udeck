/// <reference types="vite/client" />
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ShieldCheck, X } from "lucide-react";
import { App, PageHeading } from "./App";
import { Toaster } from "./components/Toaster";
import { dismissBootSplash } from "./lib/bootSplash";
import { initDebugDiagnostics } from "./lib/debugDiag";
import { copyTextToClipboard, formatErrorLog, installGlobalErrorCapture, notify } from "./lib/notify";
import { createTauriEngine } from "./engine/tauriEngine";
import { isTauriRuntime, type TauriApiConnection } from "./lib/tauriBridge";
import { seedMockPreviewLibrary } from "./mockEngine";
import "./styles.css";
import "./udeck-theme.css";
import "./player-view.css";
import "./mobile-ui.css";

function DevToastsPage() {
  const [openDialog, setOpenDialog] = useState(false);
  return (
    <div className="app-shell">
      <main className="main-area">
        <header className="topbar">
          <span className="topbar-note">
            <ShieldCheck size={15} /> Seus arquivos ficam no dispositivo
          </span>
        </header>
        <div className="content-scroll">
          <section className="content-page">
            <PageHeading
              kicker="DEV"
              title="Preview de notificações"
              description="Validação visual do Toaster no canto superior direito."
            />
            <div className="filter-row" style={{ flexWrap: "wrap" }}>
              <button
                type="button"
                className="primary-button"
                onClick={() =>
                  notify.success({
                    title: "Na fila",
                    description: "Polyphia - DEVIL GET BEHIND ME (Visualizer) · M4A",
                  })
                }
              >
                Sucesso
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() =>
                  notify.error({
                    id: "err:duplicates:apply",
                    title: "Algo deu errado",
                    description: "Não foi possível aplicar o plano. Tente de novo.",
                    onRetry: async () => {
                      await new Promise((r) => setTimeout(r, 600));
                    },
                  })
                }
              >
                Erro (dedup)
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() =>
                  notify.info({
                    id: "info:queued",
                    title: "Já está na fila",
                    description: "Under Pressure (2017 Remaster)",
                  })
                }
              >
                Info
              </button>
              <button type="button" className="secondary-button" onClick={() => setOpenDialog(true)}>
                Abrir diálogo
              </button>
            </div>
            {openDialog && (
              <div
                className="modal-backdrop"
                role="presentation"
                onMouseDown={(e) => {
                  if (e.target === e.currentTarget) setOpenDialog(false);
                }}
              >
                <section className="plan-card" role="dialog" aria-modal="true" aria-labelledby="dev-plan-title">
                  <div className="plan-heading">
                    <span>PLANO · MOVER PARA .TRASH</span>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Cancelar"
                      onClick={() => setOpenDialog(false)}
                    >
                      <X />
                    </button>
                  </div>
                  <h2 id="dev-plan-title">Revisar limpeza</h2>
                  <p>Diálogo de teste para validar z-index acima do backdrop.</p>
                  <div className="plan-footer">
                    <button type="button" className="secondary-button" onClick={() => setOpenDialog(false)}>
                      Fechar
                    </button>
                  </div>
                </section>
              </div>
            )}
          </section>
        </div>
      </main>
      <Toaster />
    </div>
  );
}

const isDevToastsRoute = import.meta.env.DEV && window.location.pathname === "/dev/toasts";
const rootElement = document.getElementById("root")!;

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null; errorLog: string; copied: boolean }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null, errorLog: "", copied: false };
  }

  static getDerivedStateFromError(error: Error) {
    return {
      error,
      errorLog: formatErrorLog("AppErrorBoundary", error),
      copied: false,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    dismissBootSplash();
    const errorLog = formatErrorLog("AppErrorBoundary", error, {
      componentStack: info.componentStack,
    });
    this.setState({ errorLog });
    notify.error({
      id: "err:crash",
      title: "Erro inesperado no Udeck",
      description: error.message,
      errorLog,
    });
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 32, color: "#E6ECEF", background: "#0B0F12", minHeight: "100vh", fontFamily: "system-ui" }}>
          <h1 style={{ fontSize: 18, marginBottom: 8 }}>Erro inesperado no Udeck</h1>
          <pre style={{ whiteSpace: "pre-wrap", opacity: 0.8, marginBottom: 16 }}>
            {this.state.error.message}
          </pre>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{ padding: "10px 16px", borderRadius: 8, background: "#2FE0A1", color: "#090D0E", border: 0, cursor: "pointer" }}
            >
              Recarregar
            </button>
            <button
              type="button"
              onClick={() => {
                void copyTextToClipboard(this.state.errorLog).then((ok) => {
                  if (ok) this.setState({ copied: true });
                });
              }}
              style={{ padding: "10px 16px", borderRadius: 8, background: "#1A2227", color: "#E6ECEF", border: "1px solid #2D3840", cursor: "pointer" }}
            >
              {this.state.copied ? "Log copiado" : "Copiar log"}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

installGlobalErrorCapture();
initDebugDiagnostics();

function renderApp(apiConnection?: TauriApiConnection | null, useTauriEngine = false) {
  const engineOverride = useTauriEngine ? createTauriEngine() : undefined;
  if (isDevToastsRoute) {
    dismissBootSplash();
  } else {
    window.setTimeout(dismissBootSplash, 1500);
  }
  createRoot(rootElement).render(
    <React.StrictMode>
      <AppErrorBoundary>
        {isDevToastsRoute ? (
          <DevToastsPage />
        ) : (
          <App
            apiConnection={apiConnection}
            engineOverride={engineOverride}
            initialEngineMode={useTauriEngine ? "api" : "demo"}
            onBootReady={dismissBootSplash}
          />
        )}
      </AppErrorBoundary>
    </React.StrictMode>,
  );
}

if (isTauriRuntime()) {
  renderApp(null, true);
} else {
  if (import.meta.env.DEV) {
    seedMockPreviewLibrary(768);
  }
  renderApp();
}
