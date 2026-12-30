import { useCallback, useEffect, useMemo, useState } from 'react';
import { COLLECTIONS, fillCollections, type FilledCollection } from '../lib/collections';
import type { MediaItem } from '../types';
import { searchAnalysis } from '../platform/desktop';
import { useAnalysisVersion } from './useThumbnailPreparation';

export interface Collections {
  /** Collections à montrer ; null tant que la première réponse n'est pas arrivée. */
  shown: FilledCollection<MediaItem>[] | null;
  itemsOf: (id: string) => MediaItem[];
}

/** Collections automatiques, demandées à l'analyse quand on les regarde (`needed`), puis tenues à jour. */
export function useAutoCollections(items: readonly MediaItem[], needed: boolean): Collections {
  const version = useAnalysisVersion();
  const [answers, setAnswers] = useState<string[][] | null>(null);

  useEffect(() => {
    if (!needed) return;
    let cancelled = false;
    searchAnalysis(COLLECTIONS.map((collection) => collection.query)).then(
      (next) => {
        if (!cancelled) setAnswers(next);
      },
      (error) => {
        console.warn(error);
        if (!cancelled) setAnswers((current) => current ?? []);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [needed, version]);

  const byPath = useMemo(() => new Map(needed ? items.flatMap((item): Array<[string, MediaItem]> => (item.file.path ? [[item.file.path, item]] : [])) : []), [items, needed]);
  const shown = useMemo(() => answers && fillCollections(answers, (path) => byPath.get(path)), [answers, byPath]);
  const itemsOf = useCallback(
    (id: string) => (answers?.[COLLECTIONS.findIndex((collection) => collection.id === id)] ?? []).flatMap((path) => byPath.get(path) ?? []),
    [answers, byPath],
  );
  return useMemo(() => ({ shown, itemsOf }), [shown, itemsOf]);
}
