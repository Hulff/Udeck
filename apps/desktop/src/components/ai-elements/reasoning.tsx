import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { CheckCircle, LoaderCircle } from "lucide-react";
import { cn } from "../../lib/cn";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "../ui/trace";

interface ReasoningContextValue {
  isStreaming: boolean;
  durationLabel: string | null;
  liveDurationMs: number;
  hasError: boolean;
  sourceCount: number;
}

const ReasoningContext = createContext<ReasoningContextValue | null>(null);

function useReasoningContext(): ReasoningContextValue {
  const context = useContext(ReasoningContext);
  if (!context) {
    throw new Error("Reasoning subcomponents must be used within <Reasoning>.");
  }
  return context;
}

export interface ReasoningProps extends HTMLAttributes<HTMLDivElement> {
  isStreaming?: boolean;
  hasError?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  duration?: number;
  durationMs?: number | null;
  sourceCount?: number;
  children: ReactNode;
}

/** Trace-based reasoning panel that opens during processing and closes when done. */
export function Reasoning({
  isStreaming = false,
  hasError = false,
  open,
  defaultOpen = false,
  onOpenChange,
  duration,
  durationMs,
  sourceCount = 0,
  className,
  children,
  ...props
}: ReasoningProps) {
  const [userOpen, setUserOpen] = useState<boolean>();
  const [measuredDurationMs, setMeasuredDurationMs] = useState<number | null>(null);
  const [liveDurationMs, setLiveDurationMs] = useState(0);
  const streamStartRef = useRef<number | null>(isStreaming ? Date.now() : null);
  const wasStreamingRef = useRef(isStreaming);
  const hasStreamedRef = useRef(isStreaming);

  useEffect(() => {
    if (isStreaming) {
      if (!wasStreamingRef.current) {
        streamStartRef.current = Date.now();
        setLiveDurationMs(0);
      }
      wasStreamingRef.current = true;
      hasStreamedRef.current = true;
      const startedAt = streamStartRef.current ?? Date.now();
      const timer = window.setInterval(() => setLiveDurationMs(Math.max(0, Date.now() - startedAt)), 100);
      return () => window.clearInterval(timer);
    }

    if (wasStreamingRef.current) {
      wasStreamingRef.current = false;
      if (streamStartRef.current !== null) {
        setMeasuredDurationMs(Math.max(0, Math.round(Date.now() - streamStartRef.current)));
        streamStartRef.current = null;
      }
    }
  }, [isStreaming]);

  const effectiveOpen = open ?? userOpen ?? (isStreaming || (defaultOpen && !hasStreamedRef.current));
  const handleOpenChange = (nextOpen: boolean) => {
    if (open === undefined) setUserOpen(nextOpen);
    onOpenChange?.(nextOpen);
  };
  const resolvedDurationMs =
    typeof durationMs === "number" && Number.isFinite(durationMs)
      ? Math.max(0, durationMs)
      : typeof duration === "number" && Number.isFinite(duration)
        ? Math.max(0, duration * 1000)
        : measuredDurationMs;
  const durationLabel = resolvedDurationMs === null
    ? null
    : new Intl.NumberFormat("pt-BR", {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }).format(resolvedDurationMs / 1000);

  return (
    <ReasoningContext.Provider value={{ isStreaming, durationLabel, liveDurationMs, hasError, sourceCount }}>
      <Trace
        data-testid="ai-reasoning"
        data-state={effectiveOpen ? "open" : "closed"}
        className={cn("gap-0", className)}
        {...props}
      >
        <TraceCollapsible open={effectiveOpen} onOpenChange={handleOpenChange}>
          {children}
        </TraceCollapsible>
      </Trace>
    </ReasoningContext.Provider>
  );
}

export interface ReasoningTriggerProps extends Omit<ComponentProps<typeof TraceCollapsibleTrigger>, "children"> {}

export function ReasoningTrigger({ className, ...props }: ReasoningTriggerProps) {
  const { isStreaming, durationLabel, liveDurationMs, hasError, sourceCount } = useReasoningContext();
  const runningLabel = `${new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(liveDurationMs / 1000)} s`;
  const sourceSuffix =
    !isStreaming && !hasError && sourceCount > 0
      ? ` · ${sourceCount} ${sourceCount === 1 ? "fonte" : "fontes"}`
      : "";

  return (
    <TraceCollapsibleTrigger
      data-testid="ai-reasoning-trigger"
      className={cn("min-h-[44px] w-full px-1 py-2", className)}
      {...props}
    >
      <TraceLine status={isStreaming ? "running" : undefined} className="min-h-[28px] w-full gap-1.5">
        <TraceIcon>
          {isStreaming
            ? <LoaderCircle className="animate-spin motion-safe:animate-spin" />
            : <CheckCircle />}
        </TraceIcon>
        <TraceTitle>{isStreaming ? "Pensando…" : "Pensou"}</TraceTitle>
        <span
          data-testid="call-chip"
          data-status={isStreaming ? "running" : hasError ? "failed" : "completed"}
          aria-live="off"
          className={`call-chip inline-flex min-h-7 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium tabular-nums ${isStreaming ? "border-border-strong bg-surface-raised text-text" : hasError ? "border-warning/50 bg-warning/10 text-warning" : "border-accent/40 bg-accent/10 text-accent"}`}
        >
          <span className="call-chip__fill" aria-hidden="true" />
          <span aria-live="polite" className="sr-only">{isStreaming ? "Ação em andamento" : hasError ? "Ação falhou" : "Ação concluída"}</span>
          <span aria-hidden="true">{isStreaming ? "Em andamento" : hasError ? "Falhou" : "Concluído"}</span>
          <span aria-hidden="true">
            {isStreaming ? runningLabel : durationLabel !== null ? `${durationLabel} s${sourceSuffix}` : null}
          </span>
        </span>
      </TraceLine>
    </TraceCollapsibleTrigger>
  );
}

export interface ReasoningContentProps extends HTMLAttributes<HTMLDivElement> {}

export function ReasoningContent({ className, children, ...props }: ReasoningContentProps) {
  return (
    <TraceCollapsibleContent
      data-testid="ai-reasoning-content"
      className={cn("grid gap-2 pb-2 text-[13px] leading-relaxed text-text-muted", className)}
      {...props}
    >
      {children}
    </TraceCollapsibleContent>
  );
}
