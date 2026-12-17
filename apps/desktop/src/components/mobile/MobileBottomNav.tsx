import { memo } from "react";
import { Clock, Copy, Download, Library, MessageSquare } from "lucide-react";
import { cn } from "../../lib/cn";

export type MobileNavTab = "chat" | "library" | "downloads" | "duplicates" | "history";

export interface MobileBottomNavProps {
  activeTab: MobileNavTab | null;
  onSelect: (tab: MobileNavTab) => void;
  activeDownloadCount?: number;
  organizeCount?: number;
}

const TABS: Array<{ id: MobileNavTab; label: string; icon: typeof MessageSquare }> = [
  { id: "chat", label: "Chat", icon: MessageSquare },
  { id: "library", label: "Biblioteca", icon: Library },
  { id: "downloads", label: "Downloads", icon: Download },
  { id: "duplicates", label: "Organizar", icon: Copy },
  { id: "history", label: "Histórico", icon: Clock },
];

export const MobileBottomNav = memo(function MobileBottomNav({
  activeTab,
  onSelect,
  activeDownloadCount = 0,
  organizeCount = 0,
}: MobileBottomNavProps) {
  return (
    <nav
      className="mobile-bottom-nav fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border bg-surface text-text"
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
              "relative flex min-h-[48px] flex-col items-center justify-center gap-1 px-1 py-1.5 transition-colors",
              active ? "text-accent" : "text-text-muted hover:text-text",
            )}
          >
            {active && <span aria-hidden="true" className="absolute inset-x-4 top-0 h-[2px] rounded-full bg-accent" />}
            <span className="relative inline-flex items-center justify-center">
              <Icon size={20} aria-hidden="true" />
              {showDownloadDot && (
                <span
                  aria-label={`${activeDownloadCount} downloads em andamento`}
                  className="absolute -right-1.5 -top-1 h-2 w-2 rounded-full bg-accent"
                />
              )}
              {showOrganizeBadge && (
                <span className="absolute -right-3 -top-1.5 rounded-full bg-warning px-1 text-[9px] font-bold leading-[14px] text-on-accent tabular-nums">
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
