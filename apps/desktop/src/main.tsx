/// <reference types="vite/client" />
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ShieldCheck, X } from "lucide-react";
import { App, PageHeading } from "./App";
import { Toaster } from "./components/Toaster";
import { notify } from "./lib/notify";
import { createTauriEngine } from "./engine/tauriEngine";
import { isTauriRuntime, type TauriApiConnection } from "./lib/tauriBridge";
import "./styles.css";
import "./udeck-theme.css";
import "./player-view.css";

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

function renderApp(apiConnection?: TauriApiConnection | null, useTauriEngine = false) {
  const engineOverride = useTauriEngine ? createTauriEngine() : undefined;
  createRoot(rootElement).render(
    <React.StrictMode>
      {isDevToastsRoute ? (
        <DevToastsPage />
      ) : (
        <App apiConnection={apiConnection} engineOverride={engineOverride} />
      )}
    </React.StrictMode>,
  );
}

if (isTauriRuntime()) {
  renderApp(null, true);
} else {
  renderApp();
}
