import { memo } from "react";
import { ArrowLeft, MessageSquarePlus, RefreshCw, Settings } from "lucide-react";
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
  showSettings?: boolean;
  onOpenSettings?: () => void;
  action?: MobileHeaderAction | null;
}

export const MobileHeader = memo(function MobileHeader({
  title,
  showBack = false,
  onBack,
  showSettings = true,
  onOpenSettings,
  action = null,
}: MobileHeaderProps) {
  return (
    <header
      className="mobile-header flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-2 text-text"
      data-testid="mobile-header"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {showBack ? (
          <button
            type="button"
            className="inline-grid min-h-[48px] min-w-[48px] shrink-0 place-items-center rounded-[10px] text-text hover:bg-surface-raised"
            aria-label="Voltar"
            onClick={onBack}
          >
            <ArrowLeft size={20} aria-hidden="true" />
          </button>
        ) : (
          <span className="inline-flex h-[48px] w-[40px] shrink-0 items-center justify-center pl-1">
            <UdeckLogo size={22} showWordmark={false} playing={false} />
          </span>
        )}
        <h1 className="truncate text-[16px] font-semibold leading-tight text-text">{title}</h1>
      </div>

      <div className="flex shrink-0 items-center">
        {action && (
          <button
            type="button"
            className="inline-grid min-h-[48px] min-w-[48px] place-items-center rounded-[10px] text-text-muted hover:bg-surface-raised hover:text-text"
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
        {showSettings && onOpenSettings && (
          <button
            type="button"
            className="inline-grid min-h-[48px] min-w-[48px] place-items-center rounded-[10px] text-text-muted hover:bg-surface-raised hover:text-text"
            aria-label="Configurações"
            title="Configurações"
            onClick={onOpenSettings}
          >
            <Settings size={20} aria-hidden="true" />
          </button>
        )}
      </div>
    </header>
  );
});
