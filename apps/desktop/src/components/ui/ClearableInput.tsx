import { useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "../../lib/cn";

export interface ClearableInputProps {
  id?: string;
  type?: "text" | "number" | "search";
  value: string | number;
  onChange: (value: string) => void;
  onClear?: () => void;
  placeholder?: string;
  leftIcon?: ReactNode;
  ariaLabel?: string;
  className?: string;
  inputClassName?: string;
  min?: number | string;
  max?: number | string;
  step?: number | string;
  enterKeyHint?: "enter" | "done" | "go" | "next" | "previous" | "search" | "send";
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  disabled?: boolean;
  "data-testid"?: string;
}

export function ClearableInput({
  id,
  type = "text",
  value,
  onChange,
  onClear,
  placeholder,
  leftIcon,
  ariaLabel,
  className,
  inputClassName,
  min,
  max,
  step,
  enterKeyHint,
  onKeyDown,
  disabled = false,
  "data-testid": dataTestId,
}: ClearableInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const strValue = value === null || value === undefined ? "" : String(value);
  const hasValue = strValue.length > 0;

  const handleClear = () => {
    if (onClear) {
      onClear();
    } else {
      onChange("");
    }
    inputRef.current?.focus();
  };

  return (
    <div className={cn("relative flex items-center", className)}>
      {leftIcon && (
        <span className="pointer-events-none absolute left-3 inline-flex items-center text-text-muted">
          {leftIcon}
        </span>
      )}
      <input
        ref={inputRef}
        id={id}
        type={type}
        value={strValue}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        min={min}
        max={max}
        step={step}
        enterKeyHint={enterKeyHint}
        onKeyDown={onKeyDown}
        disabled={disabled}
        data-testid={dataTestId}
        className={cn(
          "h-[40px] w-full rounded-[10px] border border-border bg-surface text-[13px] text-text placeholder:text-text-muted outline-none focus:border-accent",
          leftIcon ? "pl-9" : "pl-3",
          hasValue ? "pr-9" : "pr-3",
          inputClassName,
        )}
      />
      {hasValue && !disabled && (
        <button
          type="button"
          onClick={handleClear}
          aria-label={ariaLabel ? `Limpar ${ariaLabel}` : "Limpar campo"}
          className="absolute right-0.5 inline-grid h-[36px] w-[36px] place-items-center rounded-[8px] text-text-muted hover:bg-surface-raised hover:text-text"
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
