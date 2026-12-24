import { useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import { cn } from "../../lib/cn";

export interface InfoTipButtonProps {
  label: string;
  expanded: boolean;
  onToggle: () => void;
  className?: string;
  testId?: string;
}

export function InfoTipButton({
  label,
  expanded,
  onToggle,
  className,
  testId,
}: InfoTipButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-expanded={expanded}
      data-testid={testId}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={cn(
        "inline-grid h-[36px] w-[36px] shrink-0 place-items-center rounded-full text-text-muted transition-colors hover:bg-surface-raised hover:text-text",
        expanded && "bg-accent/15 text-accent",
        className,
      )}
    >
      <Info size={16} aria-hidden="true" />
    </button>
  );
}

export interface ActionMenuSectionProps {
  title?: string;
  children: ReactNode;
  className?: string;
}

export function ActionMenuSection({ title, children, className }: ActionMenuSectionProps) {
  return (
    <div className={cn("flex flex-col py-1", className)}>
      {title && (
        <div className="px-4 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
          {title}
        </div>
      )}
      {children}
    </div>
  );
}

export interface ActionMenuItemProps {
  icon: ReactNode;
  label: string;
  description?: string;
  onClick: () => void;
  variant?: "default" | "danger";
  disabled?: boolean;
  infoText?: string;
  testId?: string;
}

export function ActionMenuItem({
  icon,
  label,
  description,
  onClick,
  variant = "default",
  disabled = false,
  infoText,
  testId,
}: ActionMenuItemProps) {
  const [infoOpen, setInfoOpen] = useState(false);

  return (
    <div className="flex flex-col">
      <div className="flex min-h-[48px] items-center pr-2">
        <button
          type="button"
          data-testid={testId}
          disabled={disabled}
          onClick={(e) => {
            e.stopPropagation();
            onClick();
          }}
          className={cn(
            "flex min-h-[48px] min-w-0 flex-1 items-center gap-3 px-4 py-2 text-left transition-colors hover:bg-surface-raised disabled:opacity-45",
            variant === "danger" ? "text-danger" : "text-text",
          )}
        >
          <span className="shrink-0" aria-hidden="true">
            {icon}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-medium leading-tight">
              {label}
            </span>
            {description && (
              <span
                className={cn(
                  "mt-0.5 block truncate text-[11.5px] leading-tight",
                  variant === "danger" ? "text-danger/80" : "text-text-muted",
                )}
              >
                {description}
              </span>
            )}
          </span>
        </button>

        {infoText && (
          <InfoTipButton
            label={`Sobre ${label}`}
            expanded={infoOpen}
            onToggle={() => setInfoOpen((prev) => !prev)}
            testId={testId ? `${testId}-info` : undefined}
          />
        )}
      </div>

      {infoText && infoOpen && (
        <div
          role="note"
          className="mx-4 mb-2 rounded-[10px] border border-border bg-bg px-3 py-2 text-[12px] leading-relaxed text-text-muted"
        >
          {infoText}
        </div>
      )}
    </div>
  );
}
