import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { Brain, ChevronDown } from "lucide-react";
import { cn } from "../../lib/cn";

interface ReasoningContextValue {
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  isStreaming: boolean;
  durationSeconds: number;
}

const ReasoningContext = createContext<ReasoningContextValue | null>(null);

function useReasoningContext(): ReasoningContextValue {
  const ctx = useContext(ReasoningContext);
  if (!ctx) {
    throw new Error("Reasoning subcomponents must be used within <Reasoning>.");
  }
  return ctx;
}

export interface ReasoningProps extends HTMLAttributes<HTMLDivElement> {
  isStreaming?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  duration?: number;
  durationMs?: number | null;
  children: ReactNode;
}

/** Collapsible AI reasoning container that stays open while streaming and auto-collapses when done. */
export function Reasoning({
  isStreaming = false,
  open,
  defaultOpen = false,
  onOpenChange,
  duration,
  durationMs,
  className,
  children,
  ...props
}: ReasoningProps) {
  const isControlled = open !== undefined;
  const [internalOpen, setInternalOpen] = useState<boolean>(isStreaming || defaultOpen);
  const [measuredSeconds, setMeasuredSeconds] = useState<number>(1);
  const streamStartRef = useRef<number | null>(isStreaming ? Date.now() : null);
  const wasStreamingRef = useRef<boolean>(isStreaming);

  const isOpen = isControlled ? open : internalOpen;

  const setIsOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) {
        setInternalOpen(next);
      }
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  useEffect(() => {
    if (isStreaming) {
      if (!wasStreamingRef.current) {
        streamStartRef.current = Date.now();
      }
      wasStreamingRef.current = true;
      setIsOpen(true);
      return;
    }

    if (wasStreamingRef.current) {
      wasStreamingRef.current = false;
      if (streamStartRef.current !== null) {
        const elapsedSec = Math.max(1, Math.round((Date.now() - streamStartRef.current) / 1000));
        setMeasuredSeconds(elapsedSec);
        streamStartRef.current = null;
      }
      setIsOpen(false);
    }
  }, [isStreaming, setIsOpen]);

  const durationSeconds =
    typeof duration === "number" && Number.isFinite(duration)
      ? Math.max(1, Math.round(duration))
      : typeof durationMs === "number" && Number.isFinite(durationMs)
        ? Math.max(1, Math.round(durationMs / 1000))
        : measuredSeconds;

  return (
    <ReasoningContext.Provider value={{ isOpen, setIsOpen, isStreaming, durationSeconds }}>
      <div
        data-testid="ai-reasoning"
        data-state={isOpen ? "open" : "closed"}
        className={cn("grid gap-1.5", className)}
        {...props}
      >
        {children}
      </div>
    </ReasoningContext.Provider>
  );
}

export interface ReasoningTriggerProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  getThinkingMessage?: (isStreaming: boolean, durationSeconds: number) => ReactNode;
}

function defaultThinkingMessage(isStreaming: boolean, durationSeconds: number): string {
  return isStreaming ? "Pensando..." : `Pensou por ${durationSeconds}s`;
}

/** Accessible >=44px button toggling the collapsible model reasoning panel. */
export function ReasoningTrigger({
  className,
  children,
  getThinkingMessage = defaultThinkingMessage,
  onClick,
  ...props
}: ReasoningTriggerProps) {
  const { isOpen, setIsOpen, isStreaming, durationSeconds } = useReasoningContext();

  return (
    <button
      type="button"
      aria-expanded={isOpen}
      data-testid="ai-reasoning-trigger"
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) {
          setIsOpen(!isOpen);
        }
      }}
      className={cn(
        "inline-flex items-center gap-2 min-h-[44px] px-3 py-2 rounded-[10px] border border-border bg-surface text-text-muted hover:text-text hover:border-border-strong text-[12px] font-medium justify-self-start transition-colors",
        className,
      )}
      {...props}
    >
      <Brain size={14} className="shrink-0 text-accent" aria-hidden="true" />
      <span>{children ?? getThinkingMessage(isStreaming, durationSeconds)}</span>
      <ChevronDown
        size={14}
        className={cn("shrink-0 transition-transform", isOpen && "rotate-180")}
        aria-hidden="true"
      />
    </button>
  );
}

export interface ReasoningContentProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
}

/** Collapsible reasoning body rendered only when expanded. */
export function ReasoningContent({ className, children, ...props }: ReasoningContentProps) {
  const { isOpen } = useReasoningContext();
  if (!isOpen) return null;

  return (
    <div
      data-testid="ai-reasoning-content"
      className={cn(
        "rounded-[10px] border border-border bg-surface px-3.5 py-2.5 text-[12px] text-text-muted leading-relaxed whitespace-pre-wrap break-words",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
