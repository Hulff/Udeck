import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";

export interface MobileSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  maxHeight?: string;
  headerRight?: ReactNode;
  children: ReactNode;
  testId?: string;
}

export function MobileSheet({
  open,
  onClose,
  title,
  subtitle,
  maxHeight = "78dvh",
  headerRight,
  children,
  testId = "mobile-sheet",
}: MobileSheetProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="mobile-sheet-backdrop fixed inset-0 z-[70] flex items-end justify-center bg-black/65"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title ?? "Opções"}
        data-testid={testId}
        className="mobile-sheet flex w-full max-w-[540px] flex-col overflow-hidden rounded-t-[16px] border-t border-border bg-surface text-text"
        style={{
          maxHeight,
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        <div className="flex shrink-0 justify-center pt-2.5 pb-1">
          <span aria-hidden="true" className="h-1 w-9 rounded-full bg-border-strong" />
        </div>

        {(title || headerRight) && (
          <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 pb-2.5 pt-1">
            <div className="min-w-0 flex-1">
              {title && <h2 className="truncate text-[15px] font-semibold text-text">{title}</h2>}
              {subtitle && <p className="truncate text-[12px] text-text-muted">{subtitle}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {headerRight}
              <button
                type="button"
                className="inline-grid h-[44px] w-[44px] place-items-center rounded-[10px] text-text-muted hover:bg-surface-raised hover:text-text"
                aria-label="Fechar"
                onClick={onClose}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          </header>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain touch-pan-y">
          {children}
        </div>
      </section>
    </div>
  );
}
