import { memo } from "react";
import { ArrowLeft, Bell, ChevronDown, Cpu, MessageSquarePlus, RefreshCw, Settings, Zap } from "lucide-react";
import { UdeckLogo } from "../UdeckLogo";

export interface MobileHeaderAction {
  label: string;
  icon: "sync" | "new-chat";
  onClick: () => void;
  busy?: boolean;
}

export interface MobileHeaderProps {
  title: string;
  showBack?: boolean;
  onBack?: () => void;
  showNotifications?: boolean;
  unreadNotifications?: number;
  onOpenNotifications?: () => void;
  showSettings?: boolean;
  hasAppUpdate?: boolean;
  onOpenSettings?: () => void;
  action?: MobileHeaderAction | null;
  playing?: boolean;
  engineMode?: "quick" | "hybrid" | "llm";
  engineBusy?: boolean;
  onToggleEngine?: () => void;
}

export const MobileHeader = memo(function MobileHeader({
  title,
  showBack = false,
  onBack,
  showNotifications = false,
  unreadNotifications = 0,
  onOpenNotifications,
  showSettings = true,
  hasAppUpdate = false,
  onOpenSettings,
  action = null,
  playing = false,
  engineMode,
  engineBusy = false,
  onToggleEngine,
}: MobileHeaderProps) {
  return (
    <header
      className="mobile-header flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface pl-4 pr-2 text-text"
      data-testid="mobile-header"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {showBack ? (
          <button
            type="button"
            className="inline-grid min-h-[44px] min-w-[44px] -ml-2 shrink-0 place-items-center rounded-[10px] text-text hover:bg-surface-raised"
            aria-label="Voltar"
            onClick={onBack}
          >
            <ArrowLeft size={20} aria-hidden="true" />
          </button>
        ) : (
          <span className="inline-flex h-[44px] w-[28px] shrink-0 items-center justify-start">
            <UdeckLogo size={22} showWordmark={false} playing={playing} />
          </span>
        )}
        <h1 className="truncate text-[16px] font-semibold leading-tight text-text">{title}</h1>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        {engineMode && onToggleEngine && (
          <button
            type="button"
            data-testid="mobile-header-engine-toggle"
            className="inline-flex h-[36px] items-center gap-1.5 rounded-full border border-border bg-bg px-2.5 text-[12px] font-semibold text-text hover:bg-surface-raised disabled:opacity-60"
            aria-label={`Motor de busca: ${engineMode === "quick" ? "Quick" : "Hybrid"}. Toque para alternar`}
            title="Trocar motor de busca"
            disabled={engineBusy}
            onClick={onToggleEngine}
          >
            {engineMode === "quick" ? (
              <Zap size={14} className="text-accent" aria-hidden="true" />
            ) : (
              <Cpu size={14} className="text-accent" aria-hidden="true" />
            )}
            <span>{engineMode === "quick" ? "Quick" : "Hybrid"}</span>
            <ChevronDown size={13} className="text-text-muted" aria-hidden="true" />
          </button>
        )}
        {action && (
          <button
            type="button"
            className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text-muted hover:bg-surface-raised hover:text-text"
            aria-label={action.label}
            title={action.label}
            disabled={action.busy}
            onClick={action.onClick}
          >
            {action.icon === "sync" ? (
              <RefreshCw size={20} className={action.busy ? "animate-spin" : undefined} aria-hidden="true" />
            ) : (
              <MessageSquarePlus size={20} aria-hidden="true" />
            )}
          </button>
        )}
        {showNotifications && onOpenNotifications && (
          <button
            type="button"
            className="relative inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text-muted hover:bg-surface-raised hover:text-text"
            aria-label="Notificações"
            title="Notificações"
            onClick={onOpenNotifications}
          >
            <Bell size={20} aria-hidden="true" />
            {unreadNotifications > 0 && (
              <span className="absolute right-1.5 top-1.5 rounded-full border border-border-strong bg-surface-raised px-1 text-[9px] font-bold leading-[14px] text-text tabular-nums">
                {unreadNotifications > 99 ? "99+" : unreadNotifications}
              </span>
            )}
          </button>
        )}
        {showSettings && onOpenSettings && (
          <button
            type="button"
            className="relative inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text-muted hover:bg-surface-raised hover:text-text"
            aria-label="Configurações"
            title="Configurações"
            onClick={onOpenSettings}
          >
            <Settings size={20} aria-hidden="true" />
            {hasAppUpdate && (
              <span
                data-testid="mobile-header-settings-update-badge"
                aria-hidden="true"
                className="absolute right-2 top-2 h-2 w-2 rounded-full bg-accent"
              />
            )}
          </button>
        )}
      </div>
    </header>
  );
});
