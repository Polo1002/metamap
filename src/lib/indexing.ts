import type { MediaItem, SourceFile } from '../types';
import { extractMetadata } from './metadata';
import { cacheKeyOf, fromRecord, toRecord, type CachedRecord } from './metadataCache';
import { perfTimer } from './perf';

/**
 * Lecture des fichiers d'un dossier : métadonnées reprises de la bibliothèque déjà affichée (fichier
 * inchangé), du cache des sessions précédentes, ou lues dans le fichier. Quatre fichiers à la fois.
 */

const INDEXING_CONCURRENCY = 4;

export interface IndexResult {
  items: MediaItem[];
  failed: number;
  /** Repris de la bibliothèque déjà affichée, du cache des métadonnées, ou lus dans le fichier. */
  reused: number;
  fromCache: number;
  extracted: number;
}

export async function indexSources(
  sources: SourceFile[],
  options: {
    signal: AbortSignal;
    reuse: Map<string, MediaItem>;
    cached: Map<string, CachedRecord>;
    fresh: CachedRecord[];
    /** Appelé après chaque fichier, avec les éléments déjà prêts (liste en cours de remplissage). */
    onProgress: (done: number, items: readonly MediaItem[]) => void;
  },
): Promise<IndexResult> {
  const items: MediaItem[] = [];
  let failed = 0;
  let reused = 0;
  let fromCache = 0;
  let extracted = 0;
  let done = 0;
  let cursor = 0;

  const worker = async () => {
    while (!options.signal.aborted) {
      const index = cursor++;
      if (index >= sources.length) return;
      const source = sources[index];
      const previous = options.reuse.get(source.path);
      try {
        if (previous && previous.size === source.file.size && previous.lastModified === source.file.lastModified) {
          // Fichier inchangé depuis le dernier chargement : on garde ses métadonnées.
          items.push({ ...previous, file: source.file });
          reused += 1;
        } else {
          const key = cacheKeyOf(source);
          const cached = fromRecord(options.cached.get(key), source);
          if (cached) {
            // Déjà lu lors d'une session précédente.
            items.push(cached);
            fromCache += 1;
          } else {
            const timer = perfTimer('extract');
            const item = await extractMetadata(source);
            timer({ kind: item?.kind ?? 'illisible', ext: source.file.name.split('.').pop()?.toLowerCase() });
            if (item) {
              items.push(item);
              options.fresh.push(toRecord(key, item));
              extracted += 1;
            } else {
              failed += 1;
            }
          }
        }
      } catch (error) {
        console.warn(`Fichier ignoré : ${source.path}`, error);
        failed += 1;
      }
      done += 1;
      options.onProgress(done, items);
    }
  };

  await Promise.all(Array.from({ length: Math.min(INDEXING_CONCURRENCY, sources.length) }, worker));
  return { items, failed, reused, fromCache, extracted };
}
