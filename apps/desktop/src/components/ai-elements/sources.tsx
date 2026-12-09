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
import { AudioLines, BookOpen, ChevronDown, Disc3 } from "lucide-react";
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
  const label = `${count} ${count === 1 ? "fonte" : "fontes"}`;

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
        "inline-flex items-center gap-2 min-h-[44px] px-3 py-2 rounded-[10px] border border-border bg-surface text-text-muted hover:text-text hover:border-border-strong text-[12px] font-medium justify-self-start transition-colors",
        className,
      )}
      {...props}
    >
      <BookOpen size={14} className="shrink-0 text-accent" aria-hidden="true" />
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
        "rounded-[10px] border border-border bg-surface p-2.5 grid gap-1.5 list-none m-0",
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
        "flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-border bg-bg px-3 py-2 text-[12px]",
        className,
      )}
      {...props}
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-[6px] border px-2 py-0.5 text-[11px] font-medium shrink-0",
            meta.badgeClass,
          )}
        >
          {provider === "musicbrainz" ? (
            <Disc3 size={12} aria-hidden="true" />
          ) : (
            <AudioLines size={12} aria-hidden="true" />
          )}
          <span>{meta.name}</span>
        </span>
        <span className="text-text font-medium truncate">{label}</span>
      </div>
      <span className="text-text-muted text-[11px]">
        {detail ? `${meta.scope} · ${detail}` : meta.scope}
      </span>
    </li>
  );
}
