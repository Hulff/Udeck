import { useEffect, useMemo, useState } from "react";
import { Check, Sparkles } from "lucide-react";
import type { Track } from "@udeck/contracts";
import {
  REMOVABLE_KIND_META,
  applySelectedRemovables,
  type NormalizableTrackEntry,
  type RemovableKind,
} from "../lib/titleNormalizer";

export interface OrganizeNormalizeViewProps {
  entries: NormalizableTrackEntry[];
  applying: boolean;
  onApply: (updates: Array<{ track: Track; title: string }>) => Promise<void> | void;
}

const KIND_ORDER: RemovableKind[] = [
  "artist",
  "audio",
  "lyric",
  "quotes",
  "dash",
  "feat",
];

export function OrganizeNormalizeView({
  entries,
  applying,
  onApply,
}: OrganizeNormalizeViewProps) {
  const [selectedByTrackId, setSelectedByTrackId] = useState<Record<string, Set<string>>>({});

  useEffect(() => {
    setSelectedByTrackId((prev) => {
      const next: Record<string, Set<string>> = {};
      for (const entry of entries) {
        const validIds = new Set(entry.removables.map((r) => r.id));
        const existing = prev[entry.track.id];
        if (existing) {
          const kept = new Set(Array.from(existing).filter((id) => validIds.has(id)));
          next[entry.track.id] = kept;
        } else {
          next[entry.track.id] = new Set(entry.defaultSelectedIds);
        }
      }
      return next;
    });
  }, [entries]);

  const kindStats = useMemo(() => {
    const counts = new Map<RemovableKind, { total: number; selected: number }>();
    for (const entry of entries) {
      const selected = selectedByTrackId[entry.track.id] ?? new Set(entry.defaultSelectedIds);
      for (const item of entry.removables) {
        const curr = counts.get(item.kind) ?? { total: 0, selected: 0 };
        curr.total += 1;
        if (selected.has(item.id)) {
          curr.selected += 1;
        }
        counts.set(item.kind, curr);
      }
    }
    return KIND_ORDER.filter((k) => (counts.get(k)?.total ?? 0) > 0).map((kind) => ({
      kind,
      meta: REMOVABLE_KIND_META[kind],
      ...counts.get(kind)!,
    }));
  }, [entries, selectedByTrackId]);

  const computedEntries = useMemo(() => {
    return entries.map((entry) => {
      const selected = selectedByTrackId[entry.track.id] ?? new Set(entry.defaultSelectedIds);
      const previewTitle = applySelectedRemovables(
        entry.track.title,
        entry.removables,
        selected,
      );
      const willChange = previewTitle !== entry.track.title.trim();
      return {
        entry,
        selected,
        previewTitle,
        willChange,
      };
    });
  }, [entries, selectedByTrackId]);

  const readyUpdates = useMemo(
    () =>
      computedEntries
        .filter((item) => item.willChange)
        .map((item) => ({ track: item.entry.track, title: item.previewTitle })),
    [computedEntries],
  );

  function toggleKind(kind: RemovableKind, checked: boolean) {
    setSelectedByTrackId((prev) => {
      const next: Record<string, Set<string>> = {};
      for (const entry of entries) {
        const curr = new Set(prev[entry.track.id] ?? entry.defaultSelectedIds);
        for (const item of entry.removables) {
          if (item.kind !== kind) continue;
          if (checked) {
            curr.add(item.id);
          } else {
            curr.delete(item.id);
          }
        }
        next[entry.track.id] = curr;
      }
      return next;
    });
  }

  function toggleTrackRemovable(trackId: string, removableId: string, checked: boolean) {
    setSelectedByTrackId((prev) => {
      const entry = entries.find((e) => e.track.id === trackId);
      const curr = new Set(prev[trackId] ?? entry?.defaultSelectedIds ?? []);
      if (checked) {
        curr.add(removableId);
      } else {
        curr.delete(removableId);
      }
      return {
        ...prev,
        [trackId]: curr,
      };
    });
  }

  if (entries.length === 0) {
    return (
      <div className="empty-panel">
        <Check />
        <h2>Nenhum título para normalizar</h2>
        <p>Os títulos das músicas já estão limpos.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <section
        aria-label="Itens removíveis"
        className="flex flex-col gap-2 rounded-[12px] border border-border bg-surface p-3"
      >
        <div className="flex items-center gap-2 text-[12.5px] font-medium text-text">
          <Sparkles size={14} className="text-accent" aria-hidden="true" />
          <span>Selecionar o que remover</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {kindStats.map(({ kind, meta, total, selected }) => {
            const allChecked = selected === total;
            return (
              <label
                key={kind}
                className="flex min-h-[36px] cursor-pointer items-center gap-2 rounded-[8px] border border-border bg-surface-raised px-2.5 py-1 text-[12.5px] text-text"
              >
                <input
                  type="checkbox"
                  checked={allChecked}
                  aria-label={`${meta.label} (${total})`}
                  onChange={(e) => toggleKind(kind, e.target.checked)}
                />
                <span>
                  {meta.label} ({total})
                </span>
                {meta.requiresApproval && (
                  <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10.5px] font-medium text-accent">
                    requer aprovação
                  </span>
                )}
              </label>
            );
          })}
        </div>
      </section>

      <div className="flex items-center justify-between gap-2 rounded-[12px] border border-border bg-surface px-3 py-2.5">
        <span className="text-[13px] text-text-muted">
          {entries.length}{" "}
          {entries.length === 1 ? "faixa encontrada" : "faixas encontradas"} ·{" "}
          {readyUpdates.length}{" "}
          {readyUpdates.length === 1 ? "pronta para aplicar" : "prontas para aplicar"}
        </span>
        <button
          type="button"
          disabled={applying || readyUpdates.length === 0}
          className="primary-button min-h-[40px] px-3.5 text-[12.5px] disabled:opacity-45"
          onClick={() => void onApply(readyUpdates)}
        >
          {applying
            ? "Aplicando…"
            : `Aplicar selecionados (${readyUpdates.length})`}
        </button>
      </div>

      <div className="flex flex-col divide-y divide-border rounded-[12px] border border-border bg-surface">
        {computedEntries.map(({ entry, selected, previewTitle, willChange }) => (
          <div
            key={entry.track.id}
            data-testid={`normalize-track-${entry.track.id}`}
            className="flex flex-col gap-2 px-3 py-2.5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12.5px] text-text-muted line-through">
                  {entry.track.title}
                </p>
                {willChange ? (
                  <>
                    <p className="truncate text-[14px] font-medium text-text">
                      {previewTitle}
                    </p>
                    <p
                      data-testid={`normalize-preview-${entry.track.id}`}
                      aria-label={`antes → depois: ${entry.track.title} → ${previewTitle}`}
                      className="truncate text-[11.5px] text-text-muted"
                    >
                      {`antes → depois: ${entry.track.title} → ${previewTitle}`}
                    </p>
                  </>
                ) : (
                  <p className="truncate text-[13px] italic text-text-muted">
                    Selecione um item para remover
                  </p>
                )}
                <p className="truncate text-[12px] text-text-muted">
                  {entry.track.artist || "Artista desconhecido"}
                </p>
              </div>
              <button
                type="button"
                disabled={applying || !willChange}
                className="secondary-button min-h-[40px] shrink-0 px-3 text-[12px] disabled:opacity-45"
                onClick={() =>
                  void onApply([{ track: entry.track, title: previewTitle }])
                }
              >
                Aplicar
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {entry.removables.map((item) => {
                const checked = selected.has(item.id);
                return (
                  <label
                    key={item.id}
                    className="flex cursor-pointer items-center gap-1.5 rounded-[6px] border border-border bg-surface-raised px-2 py-1 text-[11.5px] text-text"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      aria-label={`${item.label}: ${item.matchedText}`}
                      onChange={(e) =>
                        toggleTrackRemovable(
                          entry.track.id,
                          item.id,
                          e.target.checked,
                        )
                      }
                    />
                    <span>
                      {item.label}: <strong>{item.matchedText}</strong>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
