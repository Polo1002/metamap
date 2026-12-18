import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ImportStatus, MediaItem, SourceFile } from '../types';
import { groupByRoot, isMediaSource } from '../lib/files';
import { formatCount } from '../lib/format';
import { indexSources } from '../lib/indexing';
import { planFolderImport, planImport, sortItems, type ImportPlan } from '../lib/library';
import { hidesDir, renamePrefix, uniqueLabel, validateFolders, type LinkedFolder } from '../lib/linkedFolders';
import { applyManualPlaces } from '../lib/manualPlaces';
import { extractMetadata } from '../lib/metadata';
import { cacheKeyOf, deleteCached, readCachedUnder, syncCachedUnder, type CachedRecord } from '../lib/metadataCache';
import { basename, isUnder } from '../lib/paths';
import { isStringArray, usePersistentState, readStored } from '../lib/storage';
import { afterNextPaint, perfRecord, perfTimer } from '../lib/perf';
import { releaseThumbnails } from '../lib/thumbnails';
import {
  isDesktopApp,
  launchPaths,
  moveToMacTrash,
  nativeFile,
  onFoldersChanged,
  scanFolder,
  watchFolders,
  type ScanResult,
  type WrittenFile,
} from '../platform/desktop';
import type { ToastInput } from '../components/ui/Toaster';
import { useCollections } from './library/useCollections';
import { useUndoStack } from './library/useUndoStack';

export type { LinkedFolder } from '../lib/linkedFolders';

/**
 * La bibliothèque : les éléments lus dans les dossiers (import en file d'attente, dossiers suivis
 * en direct sur Mac), les dossiers masqués, et ce que l'utilisateur range lui-même (favoris,
 * corbeille, albums, lieux : voir `library/useCollections.ts`). Les actions se défont avec ⌘Z.
 */

const PROGRESS_INTERVAL_MS = 120;
/** Nouveau dossier : premières photos affichées après ce délai, puis complétées à ce rythme pendant la lecture. */
const FIRST_DISPLAY_MS = 400;
const DISPLAY_INTERVAL_MS = 1000;

/**
 * add : ajouté par l'utilisateur ; restore : rouvert au lancement ; refresh : relu à la demande ;
 * watch : relu parce que macOS a signalé un changement (suivi en direct, sans message).
 * Seuls les ajouts annoncent un dossier inchangé ; les relectures ne signalent que les changements.
 */
type FolderMode = 'add' | 'restore' | 'refresh' | 'watch';

type ImportRequest = { kind: 'files'; sources: SourceFile[] } | { kind: 'folder'; path: string; mode: FolderMode };

const loadIdList = (key: string) => () => readStored<string[]>(key, [], isStringArray);

// Au lancement de l'application, les dossiers mémorisés ne doivent être rouverts qu'une fois
// (le mode strict de React exécute deux fois les effets en développement).
let restoreStarted = false;

export function useLibrary(notify: (toast: ToastInput) => void) {
  const [items, setItemsState] = useState<MediaItem[]>([]);
  const itemsRef = useRef<MediaItem[]>([]);
  const [importStatus, setImportStatus] = useState<ImportStatus | null>(null);

  const [excluded, setExcluded] = usePersistentState('excluded', loadIdList('excluded'));
  const [folders, setFolders] = usePersistentState<LinkedFolder[]>('folders', () => readStored('folders', [], validateFolders));
  const [missingFolders, setMissingFolders] = useState<ReadonlySet<string>>(() => new Set());
  const missingRef = useRef(missingFolders);
  useEffect(() => {
    missingRef.current = missingFolders;
  }, [missingFolders]);

  // Valeurs courantes lues par les traitements asynchrones (import), sans dépendre d'un rendu.
  const notifyRef = useRef(notify);
  const excludedRef = useRef(excluded);
  const foldersRef = useRef(folders);
  useEffect(() => {
    notifyRef.current = notify;
  }, [notify]);
  useEffect(() => {
    excludedRef.current = excluded;
  }, [excluded]);
  useEffect(() => {
    foldersRef.current = folders;
  }, [folders]);

  const { record, undoEntry, undo, undoLabel } = useUndoStack();
  const collections = useCollections({ record, undoEntry, notifyRef });
  const { purgeIds } = collections;

  const updateItems = useCallback((update: (previous: MediaItem[]) => MediaItem[]) => {
    const next = update(itemsRef.current);
    itemsRef.current = next;
    setItemsState(next);
  }, []);

  const setMissing = useCallback((path: string, missing: boolean) => {
    setMissingFolders((previous) => {
      if (previous.has(path) === missing) return previous;
      const next = new Set(previous);
      if (missing) next.add(path);
      else next.delete(path);
      return next;
    });
  }, []);

  /** Renomme un dossier dans tout ce qui est mémorisé (favoris, corbeille, albums, dossiers masqués…). */
  const { renameIds: renameCollectionIds } = collections;
  const renameIds = useCallback(
    (from: string, to: string) => {
      renameCollectionIds(from, to);
      setExcluded((previous) => previous.map((id) => renamePrefix(id, from, to)));
    },
    [renameCollectionIds, setExcluded],
  );

  // -------------------------------------------------------------------------
  // Import (une file d'attente : un dossier à la fois)
  // -------------------------------------------------------------------------

  const queueRef = useRef<ImportRequest[]>([]);
  const runningRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  /**
   * Lit les fichiers prévus par `plan` puis remplace d'un coup le contenu du dossier dans la
   * bibliothèque. Renvoie null si l'import a été annulé (la bibliothèque reste alors inchangée).
   */
  const indexPlan = useCallback(
    async (plan: ImportPlan, cachePrefix: string, extraReplacedDirs: string[] = []) => {
      const name = basename(plan.dir);
      const controller = new AbortController();
      abortRef.current = controller;
      const total = plan.sources.length;
      let lastUpdate = 0;
      setImportStatus({ folder: name, current: 0, total, queued: queueRef.current.length });

      const before = itemsRef.current.filter((item) => isUnder(item.id, plan.dir) || extraReplacedDirs.some((dir) => isUnder(item.id, dir)));
      const importStart = performance.now();
      const importTimer = perfTimer('import');

      // Dossier absent de la bibliothèque : ses photos s'affichent au fur et à mesure de la lecture. Un
      // dossier déjà affiché, lui, n'est remplacé qu'à la fin, pour ne rien faire disparaître en route.
      const progressive = before.length === 0;
      let shown = 0;
      let lastShown = importStart;
      const showPartial = (partial: MediaItem[]) => {
        const first = shown === 0;
        shown = partial.length;
        updateItems((previous) => sortItems([...previous.filter((item) => !isUnder(item.id, plan.dir)), ...partial], 'date-desc'));
        if (first) void afterNextPaint().then(() => perfRecord('import:first-items', { items: partial.length, ms: Math.round(performance.now() - importStart) }));
      };
      const cacheTimer = perfTimer('cache:read');
      const cached = await readCachedUnder(cachePrefix);
      cacheTimer({ records: cached.size });
      const fresh: CachedRecord[] = [];
      const indexTimer = perfTimer('index');
      // Les plus récents d'abord (date du fichier) : le haut de la galerie, trié du plus récent au plus
      // ancien, se remplit dès le début et ne bouge plus pendant que la lecture continue plus bas.
      const sources = progressive ? [...plan.sources].sort((a, b) => b.file.lastModified - a.file.lastModified) : plan.sources;
      const result = await indexSources(sources, {
        signal: controller.signal,
        reuse: new Map(before.map((item) => [item.id, item])),
        cached,
        fresh,
        onProgress: (done, ready) => {
          const now = performance.now();
          if (done === total || now - lastUpdate > PROGRESS_INTERVAL_MS) {
            lastUpdate = now;
            setImportStatus({ folder: name, current: done, total, queued: queueRef.current.length });
          }
          if (progressive && done < total && ready.length > shown && now - lastShown > (shown === 0 ? FIRST_DISPLAY_MS : DISPLAY_INTERVAL_MS)) {
            lastShown = now;
            showPartial(ready.slice());
          }
        },
      });
      abortRef.current = null;
      indexTimer({ files: total, reused: result.reused, fromCache: result.fromCache, extracted: result.extracted, failed: result.failed });

      if (controller.signal.aborted) {
        if (shown > 0) {
          // Retire les photos affichées pendant la lecture.
          releaseThumbnails(itemsRef.current.filter((item) => isUnder(item.id, plan.dir)));
          updateItems((previous) => previous.filter((item) => !isUnder(item.id, plan.dir)));
        }
        notifyRef.current({ tone: 'info', title: `Import de « ${name} » annulé`, description: 'La bibliothèque est restée inchangée.' });
        return null;
      }

      const writeTimer = perfTimer('cache:write');
      void syncCachedUnder(cachePrefix, fresh, new Set(plan.sources.map(cacheKeyOf))).then(() => writeTimer({ records: fresh.length }));
      const keptIds = new Set(result.items.map((item) => item.id));
      releaseThumbnails(before.filter((item) => !keptIds.has(item.id)));
      const replaced = [plan.dir, ...extraReplacedDirs];
      updateItems((previous) =>
        sortItems([...previous.filter((item) => !replaced.some((dir) => isUnder(item.id, dir))), ...result.items], 'date-desc'),
      );
      setExcluded((previous) => previous.filter((dir) => !hidesDir(dir, plan.dir)));
      void afterNextPaint().then(() => importTimer({ files: total, items: itemsRef.current.length, painted: true }));
      return { ...result, difference: result.items.length - before.length };
    },
    [setExcluded, updateItems],
  );

  const announce = useCallback((plan: ImportPlan, result: { items: MediaItem[]; failed: number; difference: number }) => {
    const name = basename(plan.dir);
    const count = formatCount(result.items.length, 'élément');
    const failedNote = result.failed > 0 ? `${formatCount(result.failed, 'fichier illisible ignoré', 'fichiers illisibles ignorés')}.` : undefined;
    if (plan.status === 'new') {
      notifyRef.current({ tone: 'success', title: `« ${name} » ajouté : ${count}`, description: failedNote });
    } else {
      const change = result.difference === 0 ? 'même nombre d’éléments' : `${result.difference > 0 ? '+' : '−'}${Math.abs(result.difference)}`;
      notifyRef.current({ tone: 'success', title: `« ${name} » actualisé : ${count} (${change})`, description: failedNote });
    }
  }, []);

  /** Dossier déjà à jour : on le réaffiche simplement s'il était masqué. */
  const handleUnchanged = useCallback(
    (plan: ImportPlan, quiet: boolean) => {
      const name = basename(plan.dir);
      const wasExcluded = excludedRef.current.some((dir) => hidesDir(dir, plan.dir));
      if (wasExcluded) setExcluded((previous) => previous.filter((dir) => !hidesDir(dir, plan.dir)));
      if (quiet && !wasExcluded) return;
      notifyRef.current({
        tone: 'info',
        title: wasExcluded ? `« ${name} » est de nouveau affiché` : `« ${name} » est déjà à jour`,
        description: wasExcluded ? undefined : 'Aucun fichier ajouté, modifié ou supprimé depuis le dernier chargement.',
      });
    },
    [setExcluded],
  );

  /** Version web : fichiers choisis ou déposés dans le navigateur. */
  const processFiles = useCallback(
    async (sources: SourceFile[]) => {
      const media = sources.filter(isMediaSource);
      const selectedName = sources[0] ? basename(sources[0].path.split('/')[0]) : 'Dossier';
      if (media.length === 0) {
        notifyRef.current({ tone: 'info', title: `Aucune photo ni vidéo dans « ${selectedName} »` });
        return;
      }
      const plan = planImport(media, itemsRef.current, new Set(itemsRef.current.map((item) => item.root)));
      if (!plan) return;
      if (plan.status === 'unchanged') {
        handleUnchanged(plan, false);
        return;
      }
      const result = await indexPlan(plan, `${plan.dir}/`);
      if (result) announce(plan, result);
    },
    [announce, handleUnchanged, indexPlan],
  );

  /** Application Mac : dossier du disque, lu par l'application puis mémorisé. */
  const processFolder = useCallback(
    async (path: string, mode: FolderMode) => {
      const linked = foldersRef.current.find((folder) => folder.path === path);
      // Suivi en direct : la progression n'apparaît que s'il y a des fichiers à lire.
      if (mode !== 'watch') setImportStatus({ folder: linked?.label ?? basename(path), current: 0, total: 0, queued: queueRef.current.length });

      let scan: ScanResult;
      try {
        const scanTimer = perfTimer('scan');
        scan = await scanFolder(path);
        scanTimer({ files: scan.files.length });
      } catch (error) {
        console.warn(error);
        // Suivi en direct : un dossier qui disparaît (disque éjecté, dossier renommé) n'est signalé qu'une fois.
        if (mode === 'watch' && linked && missingRef.current.has(linked.path)) return;
        if (/n’est pas un dossier/.test(String(error))) {
          notifyRef.current({ tone: 'info', title: `« ${basename(path)} » n’est pas un dossier`, description: 'Déposez ou choisissez le dossier qui contient vos photos et vidéos.' });
        } else if (linked) {
          setMissing(linked.path, true);
          notifyRef.current({
            tone: 'error',
            title: `« ${linked.label} » est introuvable`,
            description: 'Branchez le disque qui le contient, ou retirez ce dossier depuis la page Dossiers.',
          });
        } else {
          notifyRef.current({ tone: 'error', title: `« ${basename(path)} » n’a pas pu être lu`, description: 'Vérifiez que le dossier existe et que vous pouvez l’ouvrir dans le Finder.' });
        }
        return;
      }

      const current = foldersRef.current;
      const root = scan.root;
      const owner = current.find((folder) => root === folder.path || root.startsWith(`${folder.path}/`));
      let label: string;
      let dir: string;
      // Dossiers déjà suivis qui se trouvent à l'intérieur du nouveau : ils deviennent ses sous-dossiers.
      let absorbed: LinkedFolder[] = [];
      if (owner) {
        label = owner.label;
        dir = root === owner.path ? owner.label : `${owner.label}/${root.slice(owner.path.length + 1)}`;
      } else {
        absorbed = current.filter((folder) => folder.path.startsWith(`${root}/`));
        const taken = new Set(current.filter((folder) => !absorbed.includes(folder)).map((folder) => folder.label));
        label = uniqueLabel(scan.name, root, taken);
        dir = label;
      }

      if (!owner && scan.files.length === 0) {
        notifyRef.current({ tone: 'info', title: `Aucune photo ni vidéo dans « ${scan.name} »` });
        return;
      }

      const sources: SourceFile[] = scan.files.map((file) => ({
        path: `${dir}/${file.rel}`,
        file: nativeFile(`${root}/${file.rel}`, file.size, file.modified),
      }));
      const plan = planFolderImport(sources, itemsRef.current, dir);
      setMissing(owner?.path ?? root, false);

      if (plan.status === 'unchanged' && absorbed.length === 0) {
        perfRecord('import:unchanged', { files: sources.length });
        handleUnchanged(plan, mode !== 'add');
        return;
      }

      const result = await indexPlan(
        plan,
        `${root}/`,
        absorbed.map((folder) => folder.label),
      );
      if (!result) return;

      if (!owner) {
        for (const folder of absorbed) renameIds(folder.label, `${label}/${folder.path.slice(root.length + 1)}`);
        setFolders((previous) => [...previous.filter((folder) => !absorbed.some((entry) => entry.path === folder.path)), { path: root, label }]);
      }
      if (mode === 'add' || (mode === 'refresh' && plan.status === 'changed')) announce(plan, result);
      else if (result.failed > 0 && mode === 'watch') {
        notifyRef.current({ tone: 'info', title: `${formatCount(result.failed, 'fichier illisible ignoré', 'fichiers illisibles ignorés')} dans « ${basename(plan.dir)} »` });
      }
    },
    [announce, handleUnchanged, indexPlan, renameIds, setFolders, setMissing],
  );

  const runQueue = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      while (queueRef.current.length > 0) {
        const next = queueRef.current.shift()!;
        try {
          if (next.kind === 'files') await processFiles(next.sources);
          else await processFolder(next.path, next.mode);
        } catch (error) {
          console.error(error);
          notifyRef.current({ tone: 'error', title: 'L’import a échoué', description: 'Réessayez ; si le problème persiste, redémarrez MetaMap.' });
        }
      }
    } finally {
      runningRef.current = false;
      setImportStatus(null);
      // Les dossiers lus sont désormais ouverts dans l'application : on peut les suivre.
      syncWatchRef.current();
    }
  }, [processFiles, processFolder]);

  const enqueue = useCallback(
    (requests: ImportRequest[], announceQueued: boolean) => {
      // Un dossier déjà en attente de relecture n'est pas ajouté une seconde fois.
      const waiting = (request: ImportRequest) =>
        request.kind === 'folder' &&
        request.mode !== 'add' &&
        queueRef.current.some((queued) => queued.kind === 'folder' && queued.path === request.path && queued.mode !== 'add');
      requests = requests.filter((request) => !waiting(request));
      if (requests.length === 0) return;
      queueRef.current.push(...requests);
      if (runningRef.current) {
        setImportStatus((status) => (status ? { ...status, queued: queueRef.current.length } : status));
        if (announceQueued) {
          notifyRef.current({ tone: 'info', title: 'Dossier ajouté à la file d’attente', description: 'Il sera chargé à la fin de l’import en cours.' });
        }
      }
      void runQueue();
    },
    [runQueue],
  );

  /** Version web : fichiers d'un ou plusieurs dossiers choisis ou déposés. */
  const importSources = useCallback(
    (sources: SourceFile[]) => {
      const groups = Array.from(groupByRoot(sources).values());
      enqueue(
        groups.map((group) => ({ kind: 'files', sources: group })),
        true,
      );
    },
    [enqueue],
  );

  /** Application Mac : dossiers du disque (choisis, déposés ou à relire). */
  const importFolders = useCallback(
    (paths: string[], mode: FolderMode = 'add') => {
      enqueue(
        paths.map((path) => ({ kind: 'folder', path, mode })),
        mode === 'add',
      );
    },
    [enqueue],
  );

  /** Relit tous les dossiers suivis (fichiers ajoutés, modifiés ou supprimés depuis le Finder). */
  const refreshFolders = useCallback(() => {
    importFolders(
      foldersRef.current.map((folder) => folder.path),
      'refresh',
    );
  }, [importFolders]);

  // Application Mac : au lancement, on rouvre les dossiers mémorisés et ceux passés en argument.
  useEffect(() => {
    if (!isDesktopApp || restoreStarted) return;
    restoreStarted = true;
    queueMicrotask(() => {
      importFolders(
        foldersRef.current.map((folder) => folder.path),
        'restore',
      );
      void launchPaths().then((paths) => importFolders(paths, 'add'));
    });
  }, [importFolders]);

  // Application Mac : suivi en direct des dossiers (fichiers ajoutés, modifiés ou supprimés dans le Finder).
  const syncWatchRef = useRef(() => {});
  useEffect(() => {
    if (!isDesktopApp) return;
    syncWatchRef.current = () => {
      void watchFolders(foldersRef.current.filter((folder) => !missingRef.current.has(folder.path)).map((folder) => folder.path)).catch((error: unknown) =>
        console.warn('Suivi des dossiers indisponible', error),
      );
    };
    // Dossiers retirés ou oubliés : le suivi s'arrête pour eux (les ajouts sont suivis après leur lecture).
    if (!runningRef.current) syncWatchRef.current();
  }, [folders, missingFolders]);

  useEffect(() => {
    if (!isDesktopApp) return;
    return onFoldersChanged((paths) => {
      const known = new Set(foldersRef.current.map((folder) => folder.path));
      importFolders(
        paths.filter((path) => known.has(path)),
        'watch',
      );
    });
  }, [importFolders]);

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
      const unlinked = foldersRef.current.find((folder) => folder.label === root);
      updateItems((previous) => previous.filter((item) => item.root !== root));
      if (unlinked) setFolders((previous) => previous.filter((folder) => folder.path !== unlinked.path));
      const entry = record(`Retrait du dossier « ${root} »`, () => {
        updateItems((previous) => sortItems([...previous.filter((item) => item.root !== root), ...removed], 'date-desc'));
        if (unlinked) setFolders((previous) => [...previous.filter((folder) => folder.path !== unlinked.path), unlinked]);
      });
      notifyRef.current({
        tone: 'info',
        title: `« ${root} » retiré de la bibliothèque`,
        description: isDesktopApp ? 'Les fichiers restent sur votre Mac.' : 'Les fichiers restent sur votre ordinateur.',
        action: { label: 'Annuler', onClick: () => undoEntry(entry) },
      });
    },
    [record, setFolders, undoEntry, updateItems],
  );

  /** Dossier suivi mais introuvable (disque débranché) : ne plus le rouvrir. */
  const forgetFolder = useCallback(
    (path: string) => {
      setFolders((previous) => previous.filter((folder) => folder.path !== path));
      setMissing(path, false);
    },
    [setFolders, setMissing],
  );

  const clearLibrary = useCallback(() => {
    cancelImport();
    releaseThumbnails(itemsRef.current);
    updateItems(() => []);
    setFolders([]);
  }, [cancelImport, setFolders, updateItems]);

  const setFolderExcluded = useCallback(
    (dir: string, value: boolean) => {
      const before = excludedRef.current;
      record(value ? `Masquage du dossier « ${dir} »` : `Réaffichage du dossier « ${dir} »`, () => setExcluded(before));
      setExcluded((previous) => {
        const withoutOverlaps = previous.filter((entry) => !isUnder(entry, dir));
        return value ? [...withoutOverlaps, dir] : previous.filter((entry) => entry !== dir);
      });
    },
    [record, setExcluded],
  );

  /** Ajoute un fichier que l'application vient d'écrire (copie retouchée) à côté de `neighbour`. */
  const addWrittenFile = useCallback(
    async (written: WrittenFile, neighbour: MediaItem) => {
      const source: SourceFile = { path: `${neighbour.dir}/${basename(written.path)}`, file: nativeFile(written.path, written.size, written.modified) };
      const item = await extractMetadata(source);
      if (!item) return null;
      updateItems((previous) => sortItems([...previous.filter((entry) => entry.id !== item.id), item], 'date-desc'));
      return item;
    },
    [updateItems],
  );

  // -------------------------------------------------------------------------
  // Corbeille du Mac
  // -------------------------------------------------------------------------

  /**
   * Application Mac : met les fichiers dans la Corbeille du Mac (récupérables depuis le Finder) et
   * les retire de la bibliothèque. Renvoie le nombre de fichiers déplacés et d'échecs.
   */
  const sendToMacTrash = useCallback(
    async (ids: string[]) => {
      const wanted = new Set(ids);
      const chosen = itemsRef.current.filter((item) => wanted.has(item.id) && item.file.path);
      const outcomes = await moveToMacTrash(chosen.map((item) => item.file.path!));
      const failedPaths = new Set(outcomes.filter((outcome) => outcome.error).map((outcome) => outcome.path));
      const done = chosen.filter((item) => !failedPaths.has(item.file.path!));
      const doneIds = new Set(done.map((item) => item.id));

      releaseThumbnails(done);
      updateItems((previous) => previous.filter((item) => !doneIds.has(item.id)));
      purgeIds(doneIds);
      void deleteCached(done.map((item) => item.file.path!));
      return { done: done.length, failed: failedPaths.size };
    },
    [purgeIds, updateItems],
  );

  // Les lieux ajoutés à la main l'emportent sur le GPS des fichiers.
  const placedItems = useMemo(() => applyManualPlaces(items, collections.manualPlaces), [items, collections.manualPlaces]);

  return {
    items: placedItems,
    importStatus,
    favorites: collections.favorites,
    trash: collections.trash,
    hidden: collections.hidden,
    excluded,
    albums: collections.albums,
    folders,
    missingFolders,
    importSources,
    importFolders,
    refreshFolders,
    cancelImport,
    removeFolder,
    forgetFolder,
    clearLibrary,
    setFolderExcluded,
    addWrittenFile,
    moveToTrash: collections.moveToTrash,
    restore: collections.restore,
    hidePermanently: collections.hidePermanently,
    sendToMacTrash,
    unhideAll: collections.unhideAll,
    toggleFavorite: collections.toggleFavorite,
    setFavorite: collections.setFavorite,
    createAlbum: collections.createAlbum,
    renameAlbum: collections.renameAlbum,
    deleteAlbum: collections.deleteAlbum,
    addToAlbum: collections.addToAlbum,
    removeFromAlbum: collections.removeFromAlbum,
    setManualPlace: collections.setManualPlace,
    undo,
    undoLabel,
  };
}

export type Library = ReturnType<typeof useLibrary>;
