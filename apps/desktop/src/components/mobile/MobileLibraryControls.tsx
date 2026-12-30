import { memo } from "react";
import {
  Album,
  ArrowUpDown,
  CheckSquare,
  LayoutGrid,
  List,
  ListPlus,
  Pencil,
  Play,
  Search,
  Shuffle,
  SlidersHorizontal,
  Tag,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { cn } from "../../lib/cn";

export type MobileLibraryViewMode = "list" | "albums" | "artists" | "grid";

export interface MobileLibraryControlsProps {
  searchDraft: string;
  onSearchChange: (value: string) => void;
  activeGroupCount: number;
  onOpenFilters: () => void;
  sortLabel: string;
  onOpenSort: () => void;
  viewMode: MobileLibraryViewMode;
  onViewModeChange: (mode: MobileLibraryViewMode) => void;
  incompleteCount: number;
  onClickIncompleteTags: () => void;
  summaryText: string;
  loading: boolean;
  canPlayFiltered: boolean;
  onPlayAll?: () => void;
  onShuffleAll?: () => void;
  collapsed: boolean;
  selectionMode?: boolean;
  onToggleSelectionMode?: () => void;
  selectedCount: number;
  totalSelectableCount?: number;
  onSelectAll?: () => void;
  onPlaySelected?: () => void;
  onEnqueueSelected?: () => void;
  onEditSelected: () => void;
  onTrashSelected?: () => void;
  onClearSelected: () => void;
}

export const MobileLibraryControls = memo(function MobileLibraryControls({
  searchDraft,
  onSearchChange,
  activeGroupCount,
  onOpenFilters,
  sortLabel,
  onOpenSort,
  viewMode,
  onViewModeChange,
  incompleteCount,
  onClickIncompleteTags,
  summaryText,
  loading,
  canPlayFiltered,
  onPlayAll,
  onShuffleAll,
  collapsed: _collapsed,
  selectionMode = false,
  onToggleSelectionMode,
  selectedCount,
  totalSelectableCount,
  onSelectAll,
  onPlaySelected,
  onEnqueueSelected,
  onEditSelected,
  onTrashSelected,
  onClearSelected,
}: MobileLibraryControlsProps) {
  return (
    <div
      className="mobile-library-top flex shrink-0 flex-col gap-2.5 px-4 pt-2.5 pb-1.5"
      data-testid="mobile-library-top"
    >
      <div className="mobile-lib-collapsible">
        <div className="mobile-lib-collapsible-inner">
          <div className="relative flex items-center">
            <Search
              size={16}
              className="pointer-events-none absolute left-3 text-text-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              enterKeyHint="search"
              value={searchDraft}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.currentTarget.blur();
                }
              }}
              placeholder="Buscar título, artista ou álbum"
              aria-label="Buscar na biblioteca"
              className="h-[44px] w-full rounded-[10px] border border-border bg-surface pl-9 pr-3 text-[14px] text-text placeholder:text-text-muted outline-none focus:border-accent"
            />
          </div>
        </div>
      </div>

      <div className="no-scrollbar -mx-4 flex items-center gap-2 overflow-x-auto whitespace-nowrap px-4 py-0.5">
        <button
          type="button"
          className={cn(
            "inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-[12px] border px-3 text-[12.5px] font-medium",
            activeGroupCount > 0
              ? "border-border-strong bg-surface-raised text-text"
              : "border-border bg-surface text-text-muted",
          )}
          onClick={onOpenFilters}
        >
          <SlidersHorizontal size={15} aria-hidden="true" />
          <span>Filtros{activeGroupCount > 0 ? ` (${activeGroupCount})` : ""}</span>
        </button>

        <button
          type="button"
          className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-[12px] border border-border bg-surface px-3 text-[12.5px] font-medium text-text-muted"
          onClick={onOpenSort}
        >
          <ArrowUpDown size={15} aria-hidden="true" />
          <span>{sortLabel}</span>
        </button>

        {(
          [
            { id: "list", label: "Lista", icon: List },
            { id: "albums", label: "Álbuns", icon: Album },
            { id: "artists", label: "Artistas", icon: Users },
            { id: "grid", label: "Grade", icon: LayoutGrid },
          ] as const
        ).map((opt) => {
          const Icon = opt.icon;
          const active = viewMode === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              aria-pressed={active}
              onClick={() => onViewModeChange(opt.id)}
              className={cn(
                "inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-[12px] border px-3 text-[12.5px] font-medium",
                active
                  ? "border-border-strong bg-surface-raised text-text"
                  : "border-border bg-surface text-text-muted",
              )}
            >
              <Icon size={15} aria-hidden="true" />
              <span>{opt.label}</span>
            </button>
          );
        })}

        {onToggleSelectionMode && (
          <button
            type="button"
            aria-pressed={selectionMode || selectedCount > 0}
            className={cn(
              "inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-[12px] border px-3 text-[12.5px] font-medium",
              selectionMode || selectedCount > 0
                ? "border-accent bg-surface-raised text-accent"
                : "border-border bg-surface text-text-muted hover:text-text",
            )}
            onClick={onToggleSelectionMode}
          >
            <CheckSquare size={15} aria-hidden="true" />
            <span>Selecionar</span>
          </button>
        )}

        {incompleteCount > 0 && (
          <button
            type="button"
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-[12px] border border-border bg-surface px-3 text-[12.5px] font-medium text-text-muted hover:text-text"
            onClick={onClickIncompleteTags}
          >
            <Tag size={15} aria-hidden="true" />
            <span className="tabular-nums">{incompleteCount} tags</span>
          </button>
        )}
      </div>

      <div
        className="mobile-lib-collapsible"
        aria-live="polite"
        aria-busy={loading}
      >
        <div className="mobile-lib-collapsible-inner">
          {selectedCount === 0 ? (
            <div className="flex items-center justify-between gap-2 pb-1">
              <strong className="text-[13px] font-medium text-text-muted tabular-nums">
                {summaryText}
              </strong>
              {canPlayFiltered && onPlayAll && onShuffleAll && (
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    className="primary-button inline-flex min-h-[44px] items-center gap-1.5 px-3.5 text-[12.5px]"
                    onClick={onPlayAll}
                  >
                    <Play size={15} aria-hidden="true" />
                    <span>Tocar todas</span>
                  </button>
                  <button
                    type="button"
                    className="secondary-button inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-full"
                    aria-label="Embaralhar"
                    title="Embaralhar"
                    onClick={onShuffleAll}
                  >
                    <Shuffle size={16} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div
              className="flex items-center justify-between gap-1 rounded-[12px] border border-border bg-surface px-2.5 py-1"
              role="region"
              aria-label="Ações em lote"
            >
              <strong className="truncate text-[13px] font-semibold text-text tabular-nums">
                {totalSelectableCount !== undefined
                  ? `${selectedCount} de ${totalSelectableCount} selecionadas`
                  : `${selectedCount} selecionadas`}
              </strong>
              <div className="flex shrink-0 items-center gap-1">
                {onSelectAll && (
                  <button
                    type="button"
                    className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface-raised"
                    aria-label="Selecionar tudo"
                    title="Selecionar tudo"
                    onClick={onSelectAll}
                  >
                    <CheckSquare size={18} aria-hidden="true" />
                  </button>
                )}
                {onPlaySelected && (
                  <button
                    type="button"
                    className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-accent hover:bg-surface-raised"
                    aria-label="Tocar agora"
                    title="Tocar agora"
                    onClick={onPlaySelected}
                  >
                    <Play size={18} aria-hidden="true" />
                  </button>
                )}
                {onEnqueueSelected && (
                  <button
                    type="button"
                    className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface-raised"
                    aria-label="Adicionar selecionadas à fila"
                    title="Adicionar à fila"
                    onClick={onEnqueueSelected}
                  >
                    <ListPlus size={18} aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface-raised"
                  aria-label="Editar tags das selecionadas"
                  title="Editar tags"
                  onClick={onEditSelected}
                >
                  <Pencil size={18} aria-hidden="true" />
                </button>
                {onTrashSelected && (
                  <button
                    type="button"
                    className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface-raised"
                    aria-label="Excluir selecionadas"
                    title="Excluir"
                    onClick={onTrashSelected}
                  >
                    <Trash2 size={18} aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text-muted hover:bg-surface-raised hover:text-text"
                  aria-label="Cancelar seleção"
                  title="Cancelar"
                  onClick={onClearSelected}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
