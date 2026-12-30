import { useEffect, useMemo, useRef, useState, type HTMLAttributes, type KeyboardEvent, type Ref } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";

export interface TagSuggestionInputProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onSelectSuggestion?: (val: string) => void;
  suggestions: string[];
  placeholder?: string;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
  className?: string;
  inputMode?: HTMLAttributes<HTMLInputElement>["inputMode"];
  pattern?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  "data-batch-state"?: string;
}

function normalizeForMatch(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function TagSuggestionInput({
  id,
  value,
  onChange,
  onSelectSuggestion,
  suggestions,
  placeholder,
  "aria-label": ariaLabel,
  "aria-invalid": ariaInvalid,
  className,
  inputMode,
  pattern,
  onKeyDown,
  disabled,
  inputRef,
  "data-batch-state": dataBatchState,
}: TagSuggestionInputProps) {
  const [open, setOpen] = useState(false);
  const [hasTypedSinceFocus, setHasTypedSinceFocus] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const didSelectViaMouseDownRef = useRef(false);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const listboxId = `${id}-listbox`;

  const uniqueSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of suggestions) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(trimmed);
    }
    return result;
  }, [suggestions]);

  const normalizedValue = normalizeForMatch(value);

  const visibleSuggestions = useMemo(() => {
    if (uniqueSuggestions.length === 0) return [];
    if (!normalizedValue) return uniqueSuggestions;
    if (
      !hasTypedSinceFocus &&
      uniqueSuggestions.some((option) => normalizeForMatch(option) === normalizedValue)
    ) {
      return uniqueSuggestions;
    }
    return uniqueSuggestions.filter((option) => normalizeForMatch(option).includes(normalizedValue));
  }, [hasTypedSinceFocus, normalizedValue, uniqueSuggestions]);

  const isOpen = !disabled && open && visibleSuggestions.length > 0;
  const effectiveActiveIndex =
    isOpen && activeIndex >= 0 && activeIndex < visibleSuggestions.length ? activeIndex : -1;

  useEffect(() => {
    if (!isOpen || effectiveActiveIndex < 0) return;
    optionRefs.current[effectiveActiveIndex]?.scrollIntoView?.({ block: "nearest" });
  }, [effectiveActiveIndex, isOpen]);

  const closeDropdown = () => {
    setOpen(false);
    setActiveIndex(-1);
  };

  const selectSuggestion = (option: string) => {
    closeDropdown();
    setHasTypedSinceFocus(false);
    onChange(option);
    onSelectSuggestion?.(option);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      if (visibleSuggestions.length > 0) {
        event.preventDefault();
        if (!isOpen) {
          setOpen(true);
          setActiveIndex(0);
        } else {
          setActiveIndex((prev) => (prev < 0 || prev >= visibleSuggestions.length - 1 ? 0 : prev + 1));
        }
        return;
      }
    } else if (event.key === "ArrowUp") {
      if (visibleSuggestions.length > 0) {
        event.preventDefault();
        if (!isOpen) {
          setOpen(true);
          setActiveIndex(visibleSuggestions.length - 1);
        } else {
          setActiveIndex((prev) => (prev <= 0 ? visibleSuggestions.length - 1 : prev - 1));
        }
        return;
      }
    } else if (
      event.key === "Enter" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      isOpen &&
      effectiveActiveIndex >= 0
    ) {
      event.preventDefault();
      selectSuggestion(visibleSuggestions[effectiveActiveIndex]);
      return;
    } else if (event.key === "Escape" && isOpen) {
      event.preventDefault();
      event.stopPropagation();
      closeDropdown();
      return;
    }

    onKeyDown?.(event);
  };

  return (
    <div className="relative w-full min-w-0">
      <Input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={isOpen}
        aria-controls={listboxId}
        aria-activedescendant={
          isOpen && effectiveActiveIndex >= 0 ? `${listboxId}-option-${effectiveActiveIndex}` : undefined
        }
        aria-label={ariaLabel}
        aria-invalid={ariaInvalid}
        inputMode={inputMode}
        pattern={pattern}
        disabled={disabled}
        placeholder={placeholder}
        className={className}
        data-batch-state={dataBatchState}
        value={value}
        onFocus={() => {
          didSelectViaMouseDownRef.current = false;
          setHasTypedSinceFocus(false);
          setActiveIndex(-1);
          setOpen(true);
        }}
        onBlur={() => {
          didSelectViaMouseDownRef.current = false;
          setHasTypedSinceFocus(false);
          closeDropdown();
        }}
        onChange={(event) => {
          setHasTypedSinceFocus(true);
          setActiveIndex(-1);
          setOpen(true);
          onChange(event.target.value);
        }}
        onKeyDown={handleKeyDown}
      />

      {isOpen && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel ? `Sugestões para ${ariaLabel}` : "Sugestões"}
          className="tag-suggestion-listbox absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-[10px] border border-border-strong bg-surface p-1 shadow-lg"
        >
          {visibleSuggestions.map((option, index) => {
            const isActive = index === effectiveActiveIndex;
            const isCurrentMatch = normalizedValue !== "" && normalizeForMatch(option) === normalizedValue;
            return (
              <button
                key={option}
                ref={(el) => {
                  optionRefs.current[index] = el;
                }}
                id={`${listboxId}-option-${index}`}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={isActive}
                className={cn(
                  "flex min-h-[44px] w-full items-center justify-between rounded-[8px] border-l-2 px-3 py-2 text-left text-[14px] transition-colors",
                  isActive
                    ? "border-accent bg-surface-raised text-text"
                    : "border-transparent bg-transparent text-text-muted hover:bg-surface-raised hover:text-text",
                )}
                onMouseEnter={() => setActiveIndex(index)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  didSelectViaMouseDownRef.current = true;
                  selectSuggestion(option);
                }}
                onClick={() => {
                  if (didSelectViaMouseDownRef.current) {
                    didSelectViaMouseDownRef.current = false;
                    return;
                  }
                  selectSuggestion(option);
                }}
              >
                <span className="truncate">{option}</span>
                {isCurrentMatch && (
                  <span
                    aria-hidden="true"
                    className={cn("ml-2 h-1.5 w-1.5 shrink-0 rounded-full", isActive ? "bg-accent" : "bg-text-muted")}
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
