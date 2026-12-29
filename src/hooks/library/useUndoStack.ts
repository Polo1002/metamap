import { useCallback, useRef, useState } from 'react';

/** Une action défaite par ⌘Z : son libellé (« Mise à la corbeille de 3 éléments ») et comment la défaire. */
export interface UndoEntry {
  label: string;
  revert: () => void;
}

/** Nombre d'actions qu'on peut défaire à la suite. */
const MAX_UNDO = 50;

/** Pile d'annulation : chaque action enregistre comment la défaire. */
export function useUndoStack() {
  const undoRef = useRef<UndoEntry[]>([]);
  const [undoLabel, setUndoLabel] = useState<string | null>(null);

  const record = useCallback((label: string, revert: () => void): UndoEntry => {
    const entry = { label, revert };
    undoRef.current = [...undoRef.current.slice(-(MAX_UNDO - 1)), entry];
    setUndoLabel(label);
    return entry;
  }, []);

  /** Défait une action précise (bouton « Annuler » d'un message) ; sans effet si elle l'a déjà été. */
  const undoEntry = useCallback((entry: UndoEntry): boolean => {
    const index = undoRef.current.lastIndexOf(entry);
    if (index === -1) return false;
    undoRef.current = undoRef.current.filter((_, position) => position !== index);
    setUndoLabel(undoRef.current.at(-1)?.label ?? null);
    entry.revert();
    return true;
  }, []);

  /** Défait la dernière action ; renvoie son libellé, ou null s'il n'y a rien à annuler. */
  const undo = useCallback((): string | null => {
    const entry = undoRef.current.at(-1);
    if (!entry) return null;
    undoEntry(entry);
    return entry.label;
  }, [undoEntry]);

  /** Oublie tout : les actions d'avant visaient des fichiers qui ont changé de place. */
  const clearUndo = useCallback(() => {
    undoRef.current = [];
    setUndoLabel(null);
  }, []);

  return { record, undoEntry, undo, undoLabel, clearUndo };
}

export type RecordUndo = ReturnType<typeof useUndoStack>['record'];
