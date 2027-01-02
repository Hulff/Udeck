import { memo, useMemo } from "react";
import { normalizeLibraryText } from "@udeck/contracts";
import {
  Album,
  ArrowUpDown,
  CheckSquare,
  FileUp,
  LayoutGrid,
  List,
  ListPlus,
  Pencil,
  Play,
  Search,
  Share2,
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
  artistOptions?: Array<{ value: string; count: number }>;
  selectedArtists?: string[];
  onAddArtistChip?: (artist: string) => void;
  onRemoveArtistChip?: (artist: string) => void;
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
  onExportSelected?: () => void;
  onTrashSelected?: () => void;
  onClearSelected: () => void;
  onOpenImportSelection?: () => void;
}

export const MobileLibraryControls = memo(function MobileLibraryControls({
  searchDraft,
  onSearchChange,
  artistOptions = [],
  selectedArtists = [],
  onAddArtistChip,
  onRemoveArtistChip,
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
  onExportSelected,
  onTrashSelected,
  onClearSelected,
  onOpenImportSelection,
}: MobileLibraryControlsProps) {
  const artistSuggestions = useMemo(() => {
    const norm = normalizeLibraryText(searchDraft.trim());
    if (!norm || artistOptions.length === 0) return [];
    const selectedSet = new Set(selectedArtists);
    return artistOptions
      .filter((opt) => !selectedSet.has(opt.value) && normalizeLibraryText(opt.value).includes(norm))
      .slice(0, 6);
  }, [artistOptions, selectedArtists, searchDraft]);

  const handleSearchInputChange = (rawValue: string) => {
    if (rawValue.includes(",") && onAddArtistChip && artistOptions.length > 0) {
      const parts = rawValue.split(",");
      const remaining = parts[parts.length - 1] ?? "";
      const tokens = parts.slice(0, -1).map((t) => t.trim()).filter(Boolean);
      let matchedAny = false;
      for (const token of tokens) {
        const normToken = normalizeLibraryText(token);
        if (!normToken) continue;
        const match =
          artistOptions.find((opt) => normalizeLibraryText(opt.value) === normToken) ??
          artistOptions.find((opt) => normalizeLibraryText(opt.value).startsWith(normToken)) ??
          artistOptions.find((opt) => normalizeLibraryText(opt.value).includes(normToken));
        if (match) {
          onAddArtistChip(match.value);
          matchedAny = true;
        }
      }
      if (matchedAny) {
        onSearchChange(remaining.trimStart());
        return;
      }
    }
    onSearchChange(rawValue);
  };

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
              onChange={(e) => handleSearchInputChange(e.target.value)}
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
          {artistSuggestions.length > 0 && onAddArtistChip && (
            <div
              role="listbox"
              aria-label="Sugestões de artistas"
              className="mt-1.5 flex flex-col overflow-hidden rounded-[10px] border border-border bg-surface shadow-sm"
            >
              {artistSuggestions.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={false}
                  onClick={() => {
                    onAddArtistChip(opt.value);
                    onSearchChange("");
                  }}
                  className="flex min-h-[40px] items-center justify-between border-b border-border/60 px-3 text-left text-[13px] text-text last:border-b-0 hover:bg-surface-raised"
                >
                  <span className="truncate font-medium">{opt.value}</span>
                  <span className="ml-2 shrink-0 text-[11.5px] text-text-muted tabular-nums">
                    {opt.count} {opt.count === 1 ? "faixa" : "faixas"}
                  </span>
                </button>
              ))}
            </div>
          )}
          {selectedArtists.length > 0 && (
            <div
              className="mt-1.5 flex flex-wrap items-center gap-1.5"
              aria-label="Artistas filtrados"
            >
              {selectedArtists.map((artist) => (
                <button
                  key={artist}
                  type="button"
                  aria-label={`Remover filtro artista ${artist}`}
                  onClick={() => onRemoveArtistChip?.(artist)}
                  className="inline-flex min-h-[30px] items-center gap-1 rounded-full border border-accent bg-surface-raised px-2.5 text-[11.5px] font-medium text-text"
                >
                  <span>Artista: {artist}</span>
                  <X size={12} aria-hidden="true" />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="no-scrollbar -mx-4 flex items-center gap-2 overflow-x-auto whitespace-nowrap px-4 py-0.5">
        <button
          type="button"
          className={cn(
            "inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-[12px] border px-3 text-[12.5px] font-medium transition-colors duration-200 ease-out",
            activeGroupCount > 0
              ? "border-border-strong bg-surface-raised text-text"
              : "border-border bg-surface text-text-muted hover:text-text",
          )}
          onClick={onOpenFilters}
        >
          <SlidersHorizontal size={15} aria-hidden="true" />
          <span>Filtros{activeGroupCount > 0 ? ` (${activeGroupCount})` : ""}</span>
        </button>

        <button
          type="button"
          className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-[12px] border border-border bg-surface px-3 text-[12.5px] font-medium text-text-muted transition-colors duration-200 ease-out hover:text-text"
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
                "inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-[12px] border px-3 text-[12.5px] font-medium transition-colors duration-200 ease-out",
                active
                  ? "border-border-strong bg-surface-raised text-text"
                  : "border-border bg-surface text-text-muted hover:text-text",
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
              "inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-[12px] border px-3 text-[12.5px] font-medium transition-colors duration-200 ease-out",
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
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-[12px] border border-border bg-surface px-3 text-[12.5px] font-medium text-text-muted transition-colors duration-200 ease-out hover:text-text"
            onClick={onClickIncompleteTags}
          >
            <Tag size={15} aria-hidden="true" />
            <span className="tabular-nums">{incompleteCount} tags</span>
          </button>
        )}

        {onOpenImportSelection && (
          <button
            type="button"
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-[12px] border border-border bg-surface px-3 text-[12.5px] font-medium text-text-muted transition-colors duration-200 ease-out hover:text-text"
            onClick={onOpenImportSelection}
          >
            <FileUp size={15} aria-hidden="true" />
            <span>Importar .udeck</span>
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
                {onExportSelected && (
                  <button
                    type="button"
                    className="inline-grid min-h-[44px] min-w-[44px] place-items-center rounded-[10px] text-text hover:bg-surface-raised"
                    aria-label="Exportar .udeck"
                    title="Exportar .udeck"
                    onClick={onExportSelected}
                  >
                    <Share2 size={18} aria-hidden="true" />
                  </button>
                )}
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
