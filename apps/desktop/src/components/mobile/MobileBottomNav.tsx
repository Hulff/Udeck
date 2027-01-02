import { memo, type CSSProperties } from "react";
import { Download, History, Layers, Library, MessageSquare } from "lucide-react";
import { cn } from "../../lib/cn";

export type MobileNavTab = "chat" | "library" | "downloads" | "duplicates" | "history";

export interface MobileBottomNavProps {
  activeTab: MobileNavTab | null;
  onSelect: (tab: MobileNavTab) => void;
  activeDownloadCount?: number;
  organizeCount?: number;
  entranceActive?: boolean;
}

const TABS: Array<{ id: MobileNavTab; label: string; icon: typeof MessageSquare }> = [
  { id: "chat", label: "Chat", icon: MessageSquare },
  { id: "library", label: "Biblioteca", icon: Library },
  { id: "downloads", label: "Downloads", icon: Download },
  { id: "duplicates", label: "Organizar", icon: Layers },
  { id: "history", label: "Histórico", icon: History },
];

export const MobileBottomNav = memo(function MobileBottomNav({
  activeTab,
  onSelect,
  activeDownloadCount = 0,
  organizeCount = 0,
  entranceActive = false,
}: MobileBottomNavProps) {
  return (
    <nav
      className={cn(
        "mobile-bottom-nav fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border bg-surface text-text",
        entranceActive && "enter-el",
      )}
      style={
        entranceActive
          ? ({ "--ex": "0px", "--ey": "16px", "--ed": "140ms" } as CSSProperties)
          : undefined
      }
      aria-label="Navegação principal"
      data-testid="mobile-bottom-nav"
    >
      {TABS.map((tab) => {
        const Icon = tab.icon;
        const active = activeTab === tab.id;
        const showDownloadDot = tab.id === "downloads" && activeDownloadCount > 0;
        const showOrganizeBadge = tab.id === "duplicates" && organizeCount > 0;
        return (
          <button
            key={tab.id}
            type="button"
            aria-current={active ? "page" : undefined}
            onClick={() => onSelect(tab.id)}
            className={cn(
              "relative flex min-h-[48px] flex-col items-center justify-center gap-1 px-1 py-1.5 transition-colors duration-200 ease-out",
              active ? "text-text" : "text-text-muted hover:text-text",
            )}
          >
            <span
              aria-hidden="true"
              data-tab-indicator={tab.id}
              data-active={active ? "true" : "false"}
              className={cn(
                "pointer-events-none absolute inset-x-4 top-0 h-[2px] rounded-full bg-text transition-[opacity,transform,background-color] duration-200 ease-out",
                active ? "opacity-100 scale-x-100" : "opacity-0 scale-x-50",
              )}
            />
            <span className="relative inline-flex items-center justify-center">
              <Icon size={20} aria-hidden="true" />
              {showDownloadDot && (
                <span
                  aria-label={`${activeDownloadCount} downloads em andamento`}
                  className="absolute -right-1.5 -top-1 h-2 w-2 rounded-full bg-text"
                />
              )}
              {showOrganizeBadge && (
                <span className="absolute -right-3 -top-1.5 rounded-full border border-border-strong bg-surface-raised px-1 text-[9px] font-bold leading-[14px] text-text tabular-nums">
                  {organizeCount > 99 ? "99+" : organizeCount}
                </span>
              )}
            </span>
            <span className="whitespace-nowrap text-[10.5px] font-medium leading-none">{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
});
