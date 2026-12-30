import type { MediaItem, SourceFile } from '../types';
import { isDesktopApp, readMediaInfo } from '../platform/desktop';
import { createBatchReader } from './batchReader';
import { extractMetadata, fromNativeInfo } from './metadata';
import { cacheKeyOf, fromRecord, toRecord, type CachedRecord } from './metadataCache';
import { perfTimer } from './perf';
import { createLimiter } from './utils';

/**
 * Lecture des fichiers d'un dossier : métadonnées reprises de la bibliothèque déjà affichée (fichier
 * inchangé), du cache des sessions précédentes, ou lues dans le fichier.
 *
 * Application Mac : macOS lit les fichiers par lots de NATIVE_BATCH, sur plusieurs cœurs (ImageIO,
 * structure MP4 / QuickTime) ; la lecture dans la page (exifr, MediaInfo) ne sert plus que pour les
 * formats qu'il ne reconnaît pas. Navigateur : lecture dans la page, quatre fichiers à la fois.
 */

const INDEXING_CONCURRENCY = 4;
const NATIVE_BATCH = 64;
/** Deux lots en cours : macOS lit le suivant pendant que la page range le précédent. */
const NATIVE_CONCURRENCY = NATIVE_BATCH * 2;

export interface IndexCounts {
  failed: number;
  /** Repris de la bibliothèque déjà affichée, du cache des métadonnées, ou lus dans le fichier. */
  reused: number;
  fromCache: number;
  extracted: number;
}

export interface IndexResult extends IndexCounts {
  items: MediaItem[];
}

export async function indexSources(
  sources: SourceFile[],
  options: {
    signal: AbortSignal;
    reuse: Map<string, MediaItem>;
    cached: Map<string, CachedRecord>;
    fresh: CachedRecord[];
    /** Appelé après chaque fichier, avec les éléments déjà prêts (liste en cours de remplissage). */
    onProgress: (done: number, items: readonly MediaItem[], counts: IndexCounts) => void;
    /** Appelé pour chaque fichier illisible : c'est peut-être le disque qui est parti. */
    onFailed?: () => void;
  },
): Promise<IndexResult> {
  const items: MediaItem[] = [];
  let failed = 0;
  let reused = 0;
  let fromCache = 0;
  let extracted = 0;
  let done = 0;
  let cursor = 0;

  const nativeReader = isDesktopApp ? createBatchReader(readMediaInfo, NATIVE_BATCH) : null;
  // Lecture dans la page : quatre à la fois, même quand macOS en traite bien plus.
  const inPage = createLimiter(INDEXING_CONCURRENCY);

  const read = async (source: SourceFile): Promise<{ item: MediaItem | null; method: string }> => {
    if (nativeReader && source.file.path) {
      const info = await nativeReader(source.file.path);
      const item = info ? fromNativeInfo(source, info) : null;
      if (item) return { item, method: 'macos' };
    }
    return { item: await inPage(() => extractMetadata(source)), method: 'page' };
  };

  const extract = async (source: SourceFile) => {
    const result = await read(source);
    // Rien d'exploitable : format inconnu, ou fichier devenu illisible (disque débranché) ? Dans ce
    // second cas, cette lecture échoue, et la fiche vide n'est ni affichée ni enregistrée.
    if (result.item && (!result.item.width || !result.item.height)) await source.file.read(0, 1);
    return result;
  };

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
            const { item, method } = await extract(source);
            timer({ kind: item?.kind ?? 'illisible', ext: source.file.name.split('.').pop()?.toLowerCase(), method });
            if (item) {
              items.push(item);
              options.fresh.push(toRecord(key, item));
              extracted += 1;
            } else {
              failed += 1;
              options.onFailed?.();
            }
          }
        }
      } catch (error) {
        console.warn(`Fichier ignoré : ${source.path}`, error);
        failed += 1;
        options.onFailed?.();
      }
      done += 1;
      options.onProgress(done, items, { failed, reused, fromCache, extracted });
    }
  };

  const concurrency = nativeReader ? NATIVE_CONCURRENCY : INDEXING_CONCURRENCY;
  await Promise.all(Array.from({ length: Math.min(concurrency, sources.length) }, worker));
  return { items, failed, reused, fromCache, extracted };
}
