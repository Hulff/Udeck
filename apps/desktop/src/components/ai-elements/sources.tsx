import {
  createContext,
  useCallback,
  useContext,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type LiHTMLAttributes,
  type ReactNode,
} from "react";
import { ChevronDown, Globe } from "lucide-react";
import { cn } from "../../lib/cn";

interface SourcesContextValue {
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
}

const SourcesContext = createContext<SourcesContextValue | null>(null);

function useSourcesContext(): SourcesContextValue {
  const ctx = useContext(SourcesContext);
  if (!ctx) {
    throw new Error("Sources subcomponents must be used within <Sources>.");
  }
  return ctx;
}

export interface SourcesProps extends HTMLAttributes<HTMLDivElement> {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

/** Collapsible container listing the providers consulted during a turn. */
export function Sources({
  open,
  defaultOpen = false,
  onOpenChange,
  className,
  children,
  ...props
}: SourcesProps) {
  const isControlled = open !== undefined;
  const [internalOpen, setInternalOpen] = useState<boolean>(defaultOpen);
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

  return (
    <SourcesContext.Provider value={{ isOpen, setIsOpen }}>
      <div
        data-testid="ai-sources"
        data-state={isOpen ? "open" : "closed"}
        className={cn("grid gap-1.5", className)}
        {...props}
      >
        {children}
      </div>
    </SourcesContext.Provider>
  );
}

export interface SourcesTriggerProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  count: number;
}

/** Accessible >=44px trigger summarizing consulted source count in pt-BR. */
export function SourcesTrigger({ count, className, children, onClick, ...props }: SourcesTriggerProps) {
  const { isOpen, setIsOpen } = useSourcesContext();
  const label = `Usou ${count} ${count === 1 ? "fonte" : "fontes"}`;

  return (
    <button
      type="button"
      aria-expanded={isOpen}
      data-testid="ai-sources-trigger"
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) {
          setIsOpen(!isOpen);
        }
      }}
      className={cn(
        "inline-flex items-center gap-2 min-h-[44px] px-1 py-2 bg-transparent border-0 text-text-muted hover:text-text text-[13px] font-normal justify-self-start transition-colors",
        className,
      )}
      {...props}
    >
      <Globe size={14} className="shrink-0 text-text-muted" aria-hidden="true" />
      <span>{children ?? label}</span>
      <ChevronDown
        size={14}
        className={cn("shrink-0 transition-transform", isOpen && "rotate-180")}
        aria-hidden="true"
      />
    </button>
  );
}

export interface SourcesContentProps extends HTMLAttributes<HTMLUListElement> {
  children: ReactNode;
}

/** Collapsible list of provider source rows. */
export function SourcesContent({ className, children, ...props }: SourcesContentProps) {
  const { isOpen } = useSourcesContext();
  if (!isOpen) return null;

  return (
    <ul
      data-testid="ai-sources-content"
      className={cn(
        "ml-2 pl-4 py-1 border-l border-border grid gap-2 list-none m-0",
        className,
      )}
      {...props}
    >
      {children}
    </ul>
  );
}

const PROVIDER_META = {
  youtube: {
    name: "YouTube",
    scope: "Busca de faixas/áudio",
    badgeClass: "border-warning text-warning",
  },
  musicbrainz: {
    name: "MusicBrainz",
    scope: "Catálogo de álbuns/artistas/lançamentos",
    badgeClass: "border-accent text-accent",
  },
} as const;

export interface SourceProps extends LiHTMLAttributes<HTMLLIElement> {
  provider: "youtube" | "musicbrainz";
  label: string;
  detail?: string;
}

/** Single provider entry discriminating YouTube audio search vs. MusicBrainz catalog without YouTube URLs/IDs. */
export function Source({ provider, label, detail, className, ...props }: SourceProps) {
  const meta = PROVIDER_META[provider];

  return (
    <li
      data-testid={`ai-source-${provider}`}
      className={cn(
        "flex flex-wrap items-center gap-1.5 text-[13px] text-text-muted",
        className,
      )}
      {...props}
    >
      <span className="truncate">{label}</span>
      <span aria-hidden="true">|</span>
      <span>{meta.name}</span>
      {detail ? <span className="text-text-muted">({detail})</span> : null}
    </li>
  );
}
