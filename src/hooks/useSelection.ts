import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MediaItem } from '../types';
import type { SelectGesture } from '../components/Gallery';

/**
 * Sélection multiple : clic (avec ⌘ ou en mode sélection), Maj+clic pour une plage, un mois entier,
 * ou rectangle tracé depuis un espace vide (`onMarquee`).
 */
export function useSelection(sorted: MediaItem[]) {
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const lastSelectedRef = useRef<string | null>(null);
  const selectionRef = useRef(selection);
  useEffect(() => {
    selectionRef.current = selection;
  }, [selection]);

  const toggleSelect = useCallback(
    (item: MediaItem, gesture: SelectGesture, context: MediaItem[] = sorted) => {
      // Lu avant la mise à jour : la fonction passée à setSelection s'exécute plus tard.
      const last = lastSelectedRef.current;
      setSelection((current) => {
        const next = new Set(current ?? []);
        if (gesture.shiftKey && last && last !== item.id) {
          const from = context.findIndex((entry) => entry.id === last);
          const to = context.findIndex((entry) => entry.id === item.id);
          if (from !== -1 && to !== -1) {
            const [start, end] = from < to ? [from, to] : [to, from];
            for (const entry of context.slice(start, end + 1)) next.add(entry.id);
            return next;
          }
        }
        if (next.has(item.id)) next.delete(item.id);
        else next.add(item.id);
        return next;
      });
      lastSelectedRef.current = item.id;
    },
    [sorted],
  );

  /** Coche ou décoche tout un groupe (un mois) ; commence une sélection si besoin. */
  const toggleGroup = useCallback((groupItems: MediaItem[]) => {
    setSelection((current) => {
      const next = new Set(current ?? []);
      const all = groupItems.every((item) => next.has(item.id));
      for (const item of groupItems) {
        if (all) next.delete(item.id);
        else next.add(item.id);
      }
      return next;
    });
  }, []);

  const selectedIds = useMemo(() => (selection ? Array.from(selection) : []), [selection]);
  const clearSelection = useCallback(() => setSelection(null), []);
  const selectAll = useCallback((items: MediaItem[]) => setSelection(new Set(items.map((item) => item.id))), []);

  /** Après une action sur toute la sélection (album, corbeille…), on la quitte. */
  const leaveSelectionIfAll = useCallback((ids: string[]) => {
    const current = selectionRef.current;
    if (current && ids.length === current.size && ids.every((id) => current.has(id))) setSelection(null);
  }, []);

  // Rectangle : la sélection d'avant le geste est gardée avec Maj ou ⌘, remplacée sinon.
  const marqueeBaseRef = useRef<Set<string> | null>(null);
  const onMarquee = useCallback((ids: string[] | null, additive: boolean) => {
    if (ids === null) {
      marqueeBaseRef.current = null;
      return;
    }
    marqueeBaseRef.current ??= additive ? new Set(selectionRef.current ?? []) : new Set();
    const next = new Set(marqueeBaseRef.current);
    for (const id of ids) next.add(id);
    setSelection(next.size > 0 || selectionRef.current ? next : null);
  }, []);

  return { selection, setSelection, selectionRef, selectedIds, toggleSelect, toggleGroup, clearSelection, selectAll, leaveSelectionIfAll, onMarquee };
}
