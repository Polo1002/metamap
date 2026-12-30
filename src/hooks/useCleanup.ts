import { useCallback, useEffect, useMemo, useState } from 'react';
import { EMPTY_FILES, sortForCleanup, unreadableIds, type BlurLevel } from '../lib/cleanup';
import { filesToSort, isDesktopApp, retryUnreadable, type FilesToSort, type SortedFile } from '../platform/desktop';
import type { MediaItem } from '../types';
import { refreshAnalysis, useAnalysisVersion } from './useThumbnailPreparation';

/** La même liste qu'avant garde son identité : la galerie n'est pas recalculée à chaque photo analysée. */
const unchanged = (before: SortedFile[], after: SortedFile[]) =>
  before.length === after.length && before.every(({ path, modified, size }, index) => path === after[index].path && modified === after[index].modified && size === after[index].size) ? before : after;

/** Fichiers à trier d'après l'analyse, tenus à jour pendant qu'elle avance. */
export function useFilesToSort(): FilesToSort {
  const version = useAnalysisVersion();
  const [files, setFiles] = useState<FilesToSort>(EMPTY_FILES);
  useEffect(() => {
    if (!isDesktopApp) return;
    let cancelled = false;
    filesToSort().then(
      (next) => {
        if (cancelled) return;
        setFiles((before) => {
          const merged = { blurry: unchanged(before.blurry, next.blurry), unreadable: unchanged(before.unreadable, next.unreadable), documents: unchanged(before.documents, next.documents) };
          return merged.blurry === before.blurry && merged.unreadable === before.unreadable && merged.documents === before.documents ? before : merged;
        });
      },
      (error: unknown) => console.warn('Tri des fichiers indisponible', error),
    );
    return () => {
      cancelled = true;
    };
  }, [version]);
  return files;
}

/** Fichiers illisibles : seulement dans leur page, ni dans la galerie ni sur la carte. */
export function useUnreadable(items: readonly MediaItem[], { unreadable }: FilesToSort): ReadonlySet<string> {
  return useMemo(() => unreadableIds(items, unreadable), [items, unreadable]);
}

/** Éléments de chaque sorte de l'onglet Ménage, parmi ceux de la galerie. */
export function useCleanup(active: readonly MediaItem[], files: FilesToSort, blur: BlurLevel, kept: ReadonlySet<string>) {
  return useMemo(() => sortForCleanup(active, { files, blur, kept }), [active, files, blur, kept]);
}

/** « Réessayer » : les fichiers illisibles reviennent dans la galerie et repassent à l'analyse. */
export function useRetryUnreadable() {
  return useCallback(async () => {
    await retryUnreadable();
    refreshAnalysis();
  }, []);
}
