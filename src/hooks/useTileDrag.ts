import { useCallback, useEffect, useRef, useState } from 'react';
import type { MediaItem } from '../types';

/**
 * Glisser des vignettes vers la barre latérale : un album, « Nouvel album », les favoris ou la corbeille.
 * Fait au pointeur plutôt qu'avec le glisser-déposer du navigateur, que l'application Mac réserve aux
 * dossiers venus du Finder. Les cibles portent un attribut `data-drop` (« album:<id> », « favorites »…).
 */

export type DropTarget = { kind: 'album'; albumId: string } | { kind: 'new-album' } | { kind: 'favorites' } | { kind: 'trash' };

export interface TileDrag {
  item: MediaItem;
  ids: string[];
  x: number;
  y: number;
  /** Valeur `data-drop` de la cible survolée. */
  over: string | null;
}

export function parseDropTarget(value: string | null): DropTarget | null {
  if (!value) return null;
  if (value.startsWith('album:')) return { kind: 'album', albumId: value.slice('album:'.length) };
  if (value === 'new-album' || value === 'favorites' || value === 'trash') return { kind: value };
  return null;
}

function targetAt(x: number, y: number): string | null {
  const element = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop]');
  return element?.dataset.drop ?? null;
}

export function useTileDrag(onDrop: (ids: string[], target: DropTarget) => void) {
  const [drag, setDragState] = useState<TileDrag | null>(null);
  // Glisser en cours, lu au relâchement sans attendre un rendu.
  const dragRef = useRef<TileDrag | null>(null);
  const setDrag = useCallback((next: TileDrag | null) => {
    dragRef.current = next;
    setDragState(next);
  }, []);
  const onDropRef = useRef(onDrop);
  useEffect(() => {
    onDropRef.current = onDrop;
  });

  const begin = useCallback(
    (item: MediaItem, ids: string[], event: PointerEvent) => {
      setDrag({ item, ids, x: event.clientX, y: event.clientY, over: targetAt(event.clientX, event.clientY) });
    },
    [setDrag],
  );

  const active = drag !== null;
  useEffect(() => {
    if (!active) return;
    const move = (event: PointerEvent) => {
      const current = dragRef.current;
      if (current) setDrag({ ...current, x: event.clientX, y: event.clientY, over: targetAt(event.clientX, event.clientY) });
    };
    const up = (event: PointerEvent) => {
      const current = dragRef.current;
      const target = parseDropTarget(targetAt(event.clientX, event.clientY));
      setDrag(null);
      if (current && target) onDropRef.current(current.ids, target);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setDrag(null);
    };
    const cancel = () => setDrag(null);
    document.documentElement.classList.add('is-dragging-tiles');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', key, true);
    return () => {
      document.documentElement.classList.remove('is-dragging-tiles');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key, true);
    };
  }, [active, setDrag]);

  return { drag, begin };
}
