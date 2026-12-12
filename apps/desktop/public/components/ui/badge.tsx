import type { HTMLAttributes } from "react";
import { cn } from "../../lib/cn";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: "default" | "accent" | "warning" | "muted";
}

export function Badge({ variant = "default", className, ...props }: BadgeProps) {
  const variantClass =
    variant === "accent"
      ? "border-accent text-accent"
      : variant === "warning"
        ? "border-warning text-warning"
        : variant === "muted"
          ? "border-border-strong text-text-muted"
          : "border-border text-text";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-[6px] border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap",
        variantClass,
        className,
      )}
      {...props}
    />
  );
}
