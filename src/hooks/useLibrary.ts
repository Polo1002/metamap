import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Album, ImportStatus, MediaItem, SourceFile } from '../types';
import { groupByRoot, isMediaSource } from '../lib/files';
import { formatCount } from '../lib/format';
import { planImport, sortItems } from '../lib/library';
import { extractMetadata } from '../lib/metadata';
import { basename, isUnder } from '../lib/paths';
import { isStringArray, usePersistentState, readStored } from '../lib/storage';
import { releaseThumbnails } from '../lib/thumbnails';
import { createId } from '../lib/utils';
import type { ToastInput } from '../components/ui/Toaster';

const INDEXING_CONCURRENCY = 4;
const PROGRESS_INTERVAL_MS = 120;

interface IndexResult {
  items: MediaItem[];
  failed: number;
}

async function indexSources(
  sources: SourceFile[],
  options: { signal: AbortSignal; reuse: Map<string, MediaItem>; onProgress: (done: number) => void },
): Promise<IndexResult> {
  const items: MediaItem[] = [];
  let failed = 0;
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
          // Fichier inchangé : on garde ses métadonnées, sans relire le fichier.
          items.push({ ...previous, file: source.file });
        } else {
          const item = await extractMetadata(source);
          if (item) items.push(item);
          else failed += 1;
        }
      } catch (error) {
        console.warn(`Fichier ignoré : ${source.path}`, error);
        failed += 1;
      }
      done += 1;
      options.onProgress(done);
    }
  };

  await Promise.all(Array.from({ length: Math.min(INDEXING_CONCURRENCY, sources.length) }, worker));
  return { items, failed };
}

/**
 * Ouvrir un dossier le réaffiche s'il était masqué (lui ou un dossier parent), mais les sous-dossiers
 * masqués à l'intérieur le restent : c'est un choix de l'utilisateur, conservé d'une session à l'autre.
 */
const hidesDir = (excludedDir: string, dir: string) => isUnder(dir, excludedDir);

function validateAlbums(value: unknown): Album[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((album): album is Record<string, unknown> => typeof album === 'object' && album !== null)
    .filter((album) => typeof album.id === 'string' && typeof album.name === 'string')
    .map((album) => ({
      id: album.id as string,
      name: album.name as string,
      mediaIds: isStringArray(album.mediaIds) ?? [],
      createdAt: typeof album.createdAt === 'number' ? album.createdAt : undefined,
    }));
}

const loadIdList = (key: string) => () => readStored<string[]>(key, [], isStringArray);

export function useLibrary(notify: (toast: ToastInput) => void) {
  const [items, setItemsState] = useState<MediaItem[]>([]);
  const itemsRef = useRef<MediaItem[]>([]);
  const [importStatus, setImportStatus] = useState<ImportStatus | null>(null);

  const [favoriteList, setFavoriteList] = usePersistentState('favorites', loadIdList('favorites'));
  const [trashList, setTrashList] = usePersistentState('trash', loadIdList('trash'));
  const [hiddenList, setHiddenList] = usePersistentState('hidden', loadIdList('hidden'));
  const [excluded, setExcluded] = usePersistentState('excluded', loadIdList('excluded'));
  const [albums, setAlbums] = usePersistentState<Album[]>('albums', () => readStored('albums', [], validateAlbums));

  const favorites = useMemo(() => new Set(favoriteList), [favoriteList]);
  const trash = useMemo(() => new Set(trashList), [trashList]);
  const hidden = useMemo(() => new Set(hiddenList), [hiddenList]);

  // Valeurs courantes lues par les traitements asynchrones (import), sans dépendre d'un rendu.
  const notifyRef = useRef(notify);
  const excludedRef = useRef(excluded);
  useEffect(() => {
    notifyRef.current = notify;
  }, [notify]);
  useEffect(() => {
    excludedRef.current = excluded;
  }, [excluded]);

  const updateItems = useCallback((update: (previous: MediaItem[]) => MediaItem[]) => {
    const next = update(itemsRef.current);
    itemsRef.current = next;
    setItemsState(next);
  }, []);

  // -------------------------------------------------------------------------
  // Import (une file d'attente : un dossier à la fois)
  // -------------------------------------------------------------------------

  const queueRef = useRef<SourceFile[][]>([]);
  const runningRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const processRequest = useCallback(
    async (sources: SourceFile[]) => {
      const media = sources.filter(isMediaSource);
      const selectedName = sources[0] ? basename(sources[0].path.split('/')[0]) : 'Dossier';
      if (media.length === 0) {
        notifyRef.current({ tone: 'info', title: `Aucune photo ni vidéo dans « ${selectedName} »` });
        return;
      }

      const roots = new Set(itemsRef.current.map((item) => item.root));
      const plan = planImport(media, itemsRef.current, roots);
      if (!plan) return;
      const name = basename(plan.dir);

      if (plan.status === 'unchanged') {
        const wasExcluded = excludedRef.current.some((dir) => hidesDir(dir, plan.dir));
        if (wasExcluded) setExcluded((previous) => previous.filter((dir) => !hidesDir(dir, plan.dir)));
        notifyRef.current({
          tone: 'info',
          title: wasExcluded ? `« ${name} » est de nouveau affiché` : `« ${name} » est déjà à jour`,
          description: wasExcluded ? undefined : 'Aucun fichier ajouté, modifié ou supprimé depuis le dernier chargement.',
        });
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      const total = plan.sources.length;
      let lastUpdate = 0;
      setImportStatus({ folder: name, current: 0, total, queued: queueRef.current.length });

      const before = itemsRef.current.filter((item) => isUnder(item.id, plan.dir));
      const result = await indexSources(plan.sources, {
        signal: controller.signal,
        reuse: new Map(before.map((item) => [item.id, item])),
        onProgress: (done) => {
          const now = performance.now();
          if (done === total || now - lastUpdate > PROGRESS_INTERVAL_MS) {
            lastUpdate = now;
            setImportStatus({ folder: name, current: done, total, queued: queueRef.current.length });
          }
        },
      });
      abortRef.current = null;

      if (controller.signal.aborted) {
        notifyRef.current({ tone: 'info', title: `Import de « ${name} » annulé`, description: 'La bibliothèque est restée inchangée.' });
        return;
      }

      const keptIds = new Set(result.items.map((item) => item.id));
      releaseThumbnails(before.filter((item) => !keptIds.has(item.id)));
      updateItems((previous) =>
        sortItems([...previous.filter((item) => !isUnder(item.id, plan.dir)), ...result.items], 'date-desc'),
      );
      setExcluded((previous) => previous.filter((dir) => !hidesDir(dir, plan.dir)));

      const count = formatCount(result.items.length, 'élément');
      const difference = result.items.length - before.length;
      const failedNote = result.failed > 0 ? `${formatCount(result.failed, 'fichier illisible ignoré', 'fichiers illisibles ignorés')}.` : undefined;
      if (plan.status === 'new') {
        notifyRef.current({ tone: 'success', title: `« ${name} » ajouté : ${count}`, description: failedNote });
      } else {
        const change = difference === 0 ? 'même nombre d’éléments' : `${difference > 0 ? '+' : '−'}${Math.abs(difference)}`;
        notifyRef.current({ tone: 'success', title: `« ${name} » actualisé : ${count} (${change})`, description: failedNote });
      }
    },
    [setExcluded, updateItems],
  );

  const runQueue = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      while (queueRef.current.length > 0) {
        const next = queueRef.current.shift()!;
        try {
          await processRequest(next);
        } catch (error) {
          console.error(error);
          notifyRef.current({ tone: 'error', title: 'L’import a échoué', description: 'Réessayez ; si le problème persiste, rechargez la page.' });
        }
      }
    } finally {
      runningRef.current = false;
      setImportStatus(null);
    }
  }, [processRequest]);

  const importSources = useCallback(
    (sources: SourceFile[]) => {
      if (sources.length === 0) return;
      const groups = Array.from(groupByRoot(sources).values());
      queueRef.current.push(...groups);
      if (runningRef.current) {
        setImportStatus((status) => (status ? { ...status, queued: queueRef.current.length } : status));
        notifyRef.current({ tone: 'info', title: 'Dossier ajouté à la file d’attente', description: 'Il sera chargé à la fin de l’import en cours.' });
      }
      void runQueue();
    },
    [runQueue],
  );

  const cancelImport = useCallback(() => {
    queueRef.current = [];
    abortRef.current?.abort();
  }, []);

  // -------------------------------------------------------------------------
  // Dossiers
  // -------------------------------------------------------------------------

  const removeFolder = useCallback(
    (root: string) => {
      const removed = itemsRef.current.filter((item) => item.root === root);
      updateItems((previous) => previous.filter((item) => item.root !== root));
      notifyRef.current({
        tone: 'info',
        title: `« ${root} » retiré de la bibliothèque`,
        description: 'Les fichiers restent sur votre ordinateur.',
        action: {
          label: 'Annuler',
          onClick: () => updateItems((previous) => sortItems([...previous.filter((item) => item.root !== root), ...removed], 'date-desc')),
        },
      });
    },
    [updateItems],
  );

  const clearLibrary = useCallback(() => {
    cancelImport();
    releaseThumbnails(itemsRef.current);
    updateItems(() => []);
  }, [cancelImport, updateItems]);

  const setFolderExcluded = useCallback(
    (dir: string, value: boolean) => {
      setExcluded((previous) => {
        const withoutOverlaps = previous.filter((entry) => !isUnder(entry, dir));
        return value ? [...withoutOverlaps, dir] : previous.filter((entry) => entry !== dir);
      });
    },
    [setExcluded],
  );

  // -------------------------------------------------------------------------
  // Corbeille et éléments masqués
  // -------------------------------------------------------------------------

  const restore = useCallback(
    (ids: string[]) => {
      const set = new Set(ids);
      setTrashList((previous) => previous.filter((id) => !set.has(id)));
    },
    [setTrashList],
  );

  const moveToTrash = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      setTrashList((previous) => Array.from(new Set([...previous, ...ids])));
      notifyRef.current({
        tone: 'info',
        title: `${formatCount(ids.length, 'élément placé', 'éléments placés')} dans la corbeille`,
        action: { label: 'Annuler', onClick: () => restore(ids) },
      });
    },
    [restore, setTrashList],
  );

  const hidePermanently = useCallback(
    (ids: string[]) => {
      const set = new Set(ids);
      setHiddenList((previous) => Array.from(new Set([...previous, ...ids])));
      setTrashList((previous) => previous.filter((id) => !set.has(id)));
    },
    [setHiddenList, setTrashList],
  );

  const unhideAll = useCallback(() => setHiddenList([]), [setHiddenList]);

  // -------------------------------------------------------------------------
  // Favoris
  // -------------------------------------------------------------------------

  const toggleFavorite = useCallback(
    (id: string) => setFavoriteList((previous) => (previous.includes(id) ? previous.filter((entry) => entry !== id) : [...previous, id])),
    [setFavoriteList],
  );

  const setFavorite = useCallback(
    (ids: string[], value: boolean) => {
      const set = new Set(ids);
      setFavoriteList((previous) => (value ? Array.from(new Set([...previous, ...ids])) : previous.filter((id) => !set.has(id))));
    },
    [setFavoriteList],
  );

  // -------------------------------------------------------------------------
  // Albums
  // -------------------------------------------------------------------------

  const createAlbum = useCallback(
    (name: string, mediaIds: string[] = []): Album => {
      const album: Album = { id: createId(), name: name.trim(), mediaIds: Array.from(new Set(mediaIds)), createdAt: Date.now() };
      setAlbums((previous) => [...previous, album]);
      return album;
    },
    [setAlbums],
  );

  const renameAlbum = useCallback(
    (id: string, name: string) => setAlbums((previous) => previous.map((album) => (album.id === id ? { ...album, name: name.trim() } : album))),
    [setAlbums],
  );

  const deleteAlbum = useCallback((id: string) => setAlbums((previous) => previous.filter((album) => album.id !== id)), [setAlbums]);

  const addToAlbum = useCallback(
    (albumId: string, ids: string[]) =>
      setAlbums((previous) =>
        previous.map((album) => (album.id === albumId ? { ...album, mediaIds: Array.from(new Set([...album.mediaIds, ...ids])) } : album)),
      ),
    [setAlbums],
  );

  const removeFromAlbum = useCallback(
    (albumId: string, ids: string[]) => {
      const set = new Set(ids);
      setAlbums((previous) =>
        previous.map((album) => (album.id === albumId ? { ...album, mediaIds: album.mediaIds.filter((id) => !set.has(id)) } : album)),
      );
    },
    [setAlbums],
  );

  return {
    items,
    importStatus,
    favorites,
    trash,
    hidden,
    excluded,
    albums,
    importSources,
    cancelImport,
    removeFolder,
    clearLibrary,
    setFolderExcluded,
    moveToTrash,
    restore,
    hidePermanently,
    unhideAll,
    toggleFavorite,
    setFavorite,
    createAlbum,
    renameAlbum,
    deleteAlbum,
    addToAlbum,
    removeFromAlbum,
  };
}

export type Library = ReturnType<typeof useLibrary>;
