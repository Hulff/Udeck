import type { ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/cn";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost";
}

export function Button({ variant = "secondary", className, type = "button", ...props }: ButtonProps) {
  const variantClass =
    variant === "primary"
      ? "bg-accent text-on-accent font-semibold border-0 hover:opacity-95"
      : variant === "ghost"
        ? "bg-transparent text-text-muted border-0 hover:text-text hover:bg-surface-raised"
        : "bg-transparent text-text border border-border-strong font-medium hover:bg-surface-raised";

  return (
    <button
      type={type}
      className={cn(
        "inline-flex items-center justify-center gap-2 min-h-[44px] px-3.5 rounded-[10px] text-[14px] cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed transition-colors",
        variantClass,
        className,
      )}
      {...props}
    />
  );
}
