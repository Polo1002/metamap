import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ImportStatus, MediaItem, SourceFile } from '../types';
import { groupByRoot, isMediaSource } from '../lib/files';
import { formatCount, formatNumber } from '../lib/format';
import { indexSources } from '../lib/indexing';
import { keepUnreadable, planFolderImport, planImport, sortItems, type ImportPlan } from '../lib/library';
import { dirOfPath, hidesDir, placeFolder, renamePrefix, uniqueLabel, validateFolders, type LinkedFolder } from '../lib/linkedFolders';
import { applyManualPlaces } from '../lib/manualPlaces';
import { extractMetadata } from '../lib/metadata';
import { cacheKeyOf, deleteCached, putCached, readCachedUnder, syncCachedUnder, type CachedRecord } from '../lib/metadataCache';
import { basename, dirname, isUnder } from '../lib/paths';
import { createPace } from '../lib/readingPace';
import { isStringArray, usePersistentState, readStored, storageSaved } from '../lib/storage';
import { afterNextPaint, perfRecord, perfTimer } from '../lib/perf';
import { forgetFailedThumbnails, releaseThumbnails } from '../lib/thumbnails';
import { forgetUnfinished, rememberUnfinished, unfinishedFolders } from '../lib/unfinishedFolders';
import {
  folderCovers,
  folderPresent,
  isDesktopApp,
  launchPaths,
  moveToMacTrash,
  nativeFile,
  onFoldersChanged,
  pendingMoves,
  scanFolder,
  scanProblemOf,
  settleOrganize,
  watchFolders,
  type ScanResult,
  type TrashProblem,
  type WrittenFile,
} from '../platform/desktop';
import type { ToastInput } from '../components/ui/Toaster';
import { useCollections } from './library/useCollections';
import { useDuplicates } from './library/useDuplicates';
import { useFileTracking } from './library/useFileTracking';
import { useOrganizer } from './library/useOrganizer';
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
/** Longue lecture : ce qui est lu est enregistré à ce rythme, pour reprendre là si elle s'arrête. */
const SAVE_INTERVAL_MS = 5000;
/** À partir de ce nombre de fichiers jamais lus, dire pourquoi la lecture sera longue. */
const LONG_READ = 3000;
/** Laisse la page prendre en compte les dossiers lus avant de chercher les fichiers déplacés. */
const TRACK_DELAY_MS = 100;

/**
 * add : ajouté par l'utilisateur ; restore : rouvert au lancement ; refresh : relu à la demande ;
 * watch : relu parce que macOS a signalé un changement (suivi en direct, sans message).
 * Seuls les ajouts annoncent un dossier inchangé ; les relectures ne signalent que les changements.
 */
type FolderMode = 'add' | 'restore' | 'refresh' | 'watch';

/** Pourquoi un dossier suivi n'est pas affiché ou plus à jour. */
export type FolderProblem = 'missing' | 'denied' | 'unreadable';

type ImportRequest =
  | { kind: 'files'; sources: SourceFile[] }
  | { kind: 'folder'; path: string; mode: FolderMode }
  /** Travail sur le disque pendant lequel aucun dossier ne doit être relu (rangement). */
  | { kind: 'task'; run: () => Promise<void> };

/** Messages d'un dossier suivi qui n'a pas pu être relu. Ses photos déjà affichées le restent. */
const FOLDER_PROBLEMS: Record<FolderProblem, (name: string) => Pick<ToastInput, 'title' | 'description'>> = {
  missing: (name) => ({
    title: `« ${name} » est introuvable`,
    description: 'Branchez le disque qui le contient, ou retirez ce dossier depuis la page Dossiers.',
  }),
  denied: (name) => ({
    title: `macOS refuse l’accès à « ${name} »`,
    description: 'Autorisez MetaMap dans Réglages Système > Confidentialité et sécurité > Fichiers et dossiers, puis actualisez les dossiers (⌘R).',
  }),
  unreadable: (name) => ({
    title: `« ${name} » n’a pas pu être lu`,
    description: 'Le disque a renvoyé une erreur ; la bibliothèque est restée inchangée. Vérifiez-le, puis actualisez les dossiers (⌘R).',
  }),
};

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
  const [missingFolders, setMissingFolders] = useState<ReadonlyMap<string, FolderProblem>>(() => new Map());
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

  const { record, undoEntry, undo, undoLabel, clearUndo } = useUndoStack();
  const collections = useCollections({ record, undoEntry, notifyRef, items, itemsRef });
  const { purgeIds, markTrashed, copyPlace } = collections;

  const updateItems = useCallback((update: (previous: MediaItem[]) => MediaItem[]) => {
    const next = update(itemsRef.current);
    itemsRef.current = next;
    setItemsState(next);
  }, []);

  const setMissing = useCallback((path: string, problem: FolderProblem | null) => {
    setMissingFolders((previous) => {
      if ((previous.get(path) ?? null) === problem) return previous;
      const next = new Map(previous);
      if (problem) next.set(path, problem);
      else next.delete(path);
      return next;
    });
  }, []);

  /** Renomme un dossier dans tout ce qui est mémorisé (favoris, corbeille, albums, dossiers masqués…). */
  const { renameIds: renameCollectionIds } = collections;
  const renameIds = useCallback(
    (from: string, to: string) => {
      renameCollectionIds((id) => renamePrefix(id, from, to));
      setExcluded((previous) => previous.map((id) => renamePrefix(id, from, to)));
    },
    [renameCollectionIds, setExcluded],
  );

  // -------------------------------------------------------------------------
  // Fichiers déplacés par un rangement
  // -------------------------------------------------------------------------

  /**
   * Fichiers déplacés dans un dossier suivi : la bibliothèque les suit sans rien relire. Favoris,
   * albums, corbeille, lieux et informations déjà lues passent de l'ancien chemin au nouveau. Renvoie
   * vrai une fois tout enregistré ; refaire le même suivi ne change rien.
   */
  const followMoves = useCallback(
    async (dir: string, path: string, moved: ReadonlyArray<{ from: string; to: string }>): Promise<boolean> => {
      if (moved.length === 0) return true;
      const ids = new Map(moved.map(({ from, to }) => [`${dir}/${from}`, `${dir}/${to}`]));
      const paths = new Map(moved.map(({ from, to }) => [`${path}/${from}`, `${path}/${to}`]));
      const records = [...(await readCachedUnder(`${path}/`)).values()].filter((record) => paths.has(record.key));
      await putCached(records.map((record) => ({ ...record, key: paths.get(record.key)! })));
      // Un ancien chemin peut être le nouveau d'un autre fichier : sa fiche vient d'être écrite.
      const arrivals = new Set(paths.values());
      await deleteCached([...paths.keys()].filter((key) => !arrivals.has(key)));

      releaseThumbnails(itemsRef.current.filter((item) => ids.has(item.id)));
      // Rendu tout de suite : les changements partent vers le fichier de la bibliothèque sans attendre.
      flushSync(() => {
        updateItems((previous) =>
          previous.map((item) => {
            const id = ids.get(item.id);
            if (!id) return item;
            const file = nativeFile(`${path}${id.slice(dir.length)}`, item.size, item.lastModified);
            return { ...item, id, dir: dirname(id), name: basename(id), file };
          }),
        );
        renameCollectionIds((id) => ids.get(id) ?? id);
        // Les actions d'avant visaient les anciens chemins : les défaire n'aurait plus de sens.
        clearUndo();
      });
      return storageSaved();
    },
    [clearUndo, renameCollectionIds, updateItems],
  );

  /** Des déplacements attendent-ils peut-être d'être suivis ? Vrai au lancement et après un rangement. */
  const unsettledRef = useRef(isDesktopApp);

  /**
   * Application quittée ou disque débranché pendant un rangement : la bibliothèque ne sait pas encore
   * où sont les fichiers. À faire avant de relire un dossier, sinon les favoris viseraient l'ancien chemin.
   */
  const settleMoves = useCallback(async () => {
    if (!unsettledRef.current) return;
    try {
      const { ready, waiting } = await pendingMoves();
      let left = waiting;
      for (const { id, root, label, moved } of ready) {
        if (await followMoves(dirOfPath(root, foldersRef.current) ?? label, root, moved)) await settleOrganize(id);
        else left += 1;
      }
      unsettledRef.current = left > 0;
    } catch (error) {
      console.warn('Suivi des rangements impossible', error);
    }
  }, [followMoves]);

  // -------------------------------------------------------------------------
  // Import (une file d'attente : un dossier à la fois)
  // -------------------------------------------------------------------------

  const queueRef = useRef<ImportRequest[]>([]);
  const runningRef = useRef(false);
  const { track, noteRead, noteAdded, forgetRead } = useFileTracking({ notifyRef, itemsRef, foldersRef, missingRef, busyRef: runningRef, ...collections });
  const abortRef = useRef<AbortController | null>(null);
  /** Pour relancer une lecture depuis un message : `importFolders` est défini plus bas. */
  const importFoldersRef = useRef<(paths: string[], mode?: FolderMode) => void>(() => undefined);

  /**
   * Lit les fichiers prévus par `plan` puis remplace d'un coup le contenu du dossier dans la
   * bibliothèque. Si l'import est arrêté, ou si le disque part pendant la lecture (« lost »), la
   * bibliothèque reste inchangée : des fichiers devenus illisibles ne sont pas des fichiers supprimés.
   */
  const indexPlan = useCallback(
    async (
      plan: ImportPlan,
      cachePrefix: string,
      {
        absorbed = [],
        unreadable = [],
        unreadableDirs = [],
        present,
        resume,
      }: {
        /** Dossiers déjà suivis que celui-ci contient : leur nom actuel, et leur future place. */
        absorbed?: Array<{ label: string; dir: string }>;
        /** Dossiers illisibles : chemins sur le disque, et dans la bibliothèque. */
        unreadable?: string[];
        unreadableDirs?: string[];
        present?: () => Promise<boolean>;
        resume?: () => void;
      } = {},
    ) => {
      const name = basename(plan.dir);
      const controller = new AbortController();
      abortRef.current = controller;
      const total = plan.sources.length;
      let lastUpdate = 0;
      setImportStatus({ folder: name, current: 0, total, queued: queueRef.current.length });

      const own = itemsRef.current.filter((item) => isUnder(item.id, plan.dir));
      const before = absorbed.length === 0 ? own : itemsRef.current.filter((item) => isUnder(item.id, plan.dir) || absorbed.some(({ label }) => isUnder(item.id, label)));
      const importStart = performance.now();
      const importTimer = perfTimer('import');

      // Dossier absent de la bibliothèque : ses photos s'affichent au fur et à mesure de la lecture. Un
      // dossier déjà affiché, lui, n'est remplacé qu'à la fin, pour ne rien faire disparaître en route ;
      // de même pour les dossiers déjà suivis qu'il contient, dont les photos ne sont pas montrées deux fois.
      const progressive = own.length === 0;
      const isNew = (item: MediaItem) => !absorbed.some(({ dir }) => isUnder(item.id, dir));
      let shown = 0;
      let lastShown = importStart;
      const showPartial = (partial: MediaItem[]) => {
        const first = shown === 0;
        shown = partial.length;
        updateItems((previous) => sortItems([...previous.filter((item) => !isUnder(item.id, plan.dir)), ...partial], 'date-desc'));
        if (first) void afterNextPaint().then(() => perfRecord('import:first-items', { items: partial.length, ms: Math.round(performance.now() - importStart) }));
      };
      // Un fichier illisible : on vérifie que le disque est toujours là, une demande à la fois.
      let lost = false;
      let checking: Promise<void> | null = null;
      const checkDisk = () => {
        if (!present || lost) return;
        checking ??= present().then((there) => {
          checking = null;
          if (there) return;
          lost = true;
          controller.abort();
        });
      };
      const cacheTimer = perfTimer('cache:read');
      const cached = await readCachedUnder(cachePrefix);
      cacheTimer({ records: cached.size });
      const reuse = new Map(before.map((item) => [item.id, item]));
      const unread = plan.sources.filter((source) => {
        const { size, lastModified } = reuse.get(source.path) ?? cached.get(cacheKeyOf(source)) ?? {};
        return size !== source.file.size || lastModified !== source.file.lastModified;
      }).length;
      if (isDesktopApp && unread >= LONG_READ) {
        notifyRef.current({
          tone: 'info',
          title: `Première lecture de « ${name} »`,
          description: `${formatNumber(unread, 0)} fichiers à lire une première fois : c’est long sur un disque dur. Vous pouvez utiliser MetaMap pendant ce temps, et les prochaines ouvertures seront rapides.`,
        });
      }
      const fresh: CachedRecord[] = [];
      let saved = 0;
      let lastSaved = importStart;
      const saveFresh = () => {
        const records = fresh.slice(saved);
        saved = fresh.length;
        return putCached(records);
      };
      const pace = createPace(total);
      const indexTimer = perfTimer('index');
      // Les plus récents d'abord (date du fichier) : le haut de la galerie, trié du plus récent au plus
      // ancien, se remplit dès le début et ne bouge plus pendant que la lecture continue plus bas.
      const sources = progressive ? [...plan.sources].sort((a, b) => b.file.lastModified - a.file.lastModified) : plan.sources;
      const result = await indexSources(sources, {
        signal: controller.signal,
        reuse,
        cached,
        fresh,
        onProgress: (done, ready) => {
          const now = performance.now();
          if (done === total || now - lastUpdate > PROGRESS_INTERVAL_MS) {
            lastUpdate = now;
            setImportStatus({ folder: name, current: done, total, queued: queueRef.current.length, remaining: pace(done, now) });
          }
          if (now - lastSaved > SAVE_INTERVAL_MS) {
            lastSaved = now;
            void saveFresh();
          }
          if (progressive && done < total && ready.length > shown && now - lastShown > (shown === 0 ? FIRST_DISPLAY_MS : DISPLAY_INTERVAL_MS)) {
            lastShown = now;
            showPartial(absorbed.length === 0 ? ready.slice() : ready.filter(isNew));
          }
        },
        onFailed: checkDisk,
      });
      if (result.failed > 0) {
        // Le disque a pu partir juste après la dernière vérification.
        await checking;
        checkDisk();
        await checking;
      }
      abortRef.current = null;
      indexTimer({ files: total, reused: result.reused, fromCache: result.fromCache, extracted: result.extracted, failed: result.failed });

      if (controller.signal.aborted) {
        await saveFresh();
        if (shown > 0) {
          // Retire les photos affichées pendant la lecture.
          releaseThumbnails(itemsRef.current.filter((item) => isUnder(item.id, plan.dir)));
          updateItems((previous) => previous.filter((item) => !isUnder(item.id, plan.dir)));
        }
        if (lost) return 'lost';
        const known = result.extracted + result.fromCache;
        notifyRef.current({
          tone: 'info',
          title: `Lecture de « ${name} » arrêtée`,
          description:
            known > 0
              ? `${formatCount(known, 'fichier déjà lu est gardé en mémoire', 'fichiers déjà lus sont gardés en mémoire')} : la lecture reprendra là où elle s’est arrêtée.`
              : 'La bibliothèque est restée inchangée.',
          action: resume && { label: 'Reprendre', onClick: resume },
        });
        return 'cancelled';
      }

      const writeTimer = perfTimer('cache:write');
      void syncCachedUnder(cachePrefix, fresh.slice(saved), new Set(plan.sources.map(cacheKeyOf)), unreadable).then(() => writeTimer({ records: fresh.length }));
      const keptIds = new Set(result.items.map((item) => item.id));
      releaseThumbnails(before.filter((item) => !keptIds.has(item.id)));
      const replaced = [plan.dir, ...absorbed.map(({ label }) => label)];
      updateItems((previous) =>
        sortItems([...previous.filter((item) => !replaced.some((dir) => isUnder(item.id, dir))), ...result.items], 'date-desc'),
      );
      markTrashed(result.items);
      setExcluded((previous) => previous.filter((dir) => !hidesDir(dir, plan.dir)));
      void afterNextPaint().then(() => importTimer({ files: total, items: itemsRef.current.length, painted: true }));
      // Un fichier illisible est toujours à sa place : il n'est pas à chercher ailleurs.
      for (const { label } of absorbed) forgetRead(label);
      noteRead(plan.dir, { unreadable: unreadableDirs, failed: new Set(result.failed > 0 ? plan.sources.map(({ path }) => path).filter((id) => !keptIds.has(id)) : []) });
      return { ...result, difference: result.items.length - before.length };
    },
    [forgetRead, markTrashed, noteRead, setExcluded, updateItems],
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
      if (typeof result === 'object') announce(plan, result);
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
        forgetUnfinished(path);
        const problem = scanProblemOf(error);
        if (linked) forgetRead(linked.label);
        // Suivi en direct : un dossier qui disparaît (disque éjecté, dossier renommé) n'est signalé qu'une fois.
        if (mode === 'watch' && linked && missingRef.current.has(linked.path)) return;
        if (problem === 'notFolder') {
          notifyRef.current({ tone: 'info', title: `« ${basename(path)} » n’est pas un dossier`, description: 'Déposez ou choisissez le dossier qui contient vos photos et vidéos.' });
        } else if (linked) {
          setMissing(linked.path, problem);
          notifyRef.current({ tone: 'error', ...FOLDER_PROBLEMS[problem](linked.label) });
        } else if (problem === 'denied') {
          notifyRef.current({ tone: 'error', ...FOLDER_PROBLEMS.denied(basename(path)) });
        } else {
          notifyRef.current({ tone: 'error', title: `« ${basename(path)} » n’a pas pu être lu`, description: 'Vérifiez que le dossier existe et que vous pouvez l’ouvrir dans le Finder.' });
        }
        return;
      }

      const current = foldersRef.current;
      const root = scan.root;
      const { owner, absorbed, separate } = await placeFolder(root, current, folderCovers);
      let label: string;
      let dir: string;
      if (owner) {
        label = owner.label;
        dir = root === owner.path ? owner.label : `${owner.label}/${root.slice(owner.path.length + 1)}`;
      } else {
        const taken = new Set(current.filter((folder) => !absorbed.includes(folder)).map((folder) => folder.label));
        label = uniqueLabel(scan.name, root, taken);
        dir = label;
      }

      if (!owner && scan.files.length === 0) {
        notifyRef.current({
          tone: 'info',
          title: `Aucune photo ni vidéo dans « ${scan.name} »`,
          description: scan.unreadable.length > 0 ? 'Une partie du dossier n’a pas pu être lue.' : undefined,
        });
        return;
      }

      const under = (base: string, rel: string) => (rel ? `${base}/${rel}` : base);
      const found: SourceFile[] = scan.files.map((file) => ({
        path: `${dir}/${file.rel}`,
        file: nativeFile(`${root}/${file.rel}`, file.size, file.modified),
      }));
      const unreadableDirs = scan.unreadable.map((rel) => under(dir, rel));
      const sources = keepUnreadable(found, itemsRef.current, unreadableDirs);
      const plan = planFolderImport(sources, itemsRef.current, dir);
      const linkedPath = owner?.path ?? root;
      if (missingRef.current.has(linkedPath)) {
        // Disque de nouveau branché : les vignettes en échec sont redemandées (nouveaux objets).
        forgetFailedThumbnails(itemsRef.current.filter((item) => isUnder(item.id, dir)));
        updateItems((previous) => previous.map((item) => (isUnder(item.id, dir) ? { ...item } : item)));
      }
      setMissing(linkedPath, null);
      if (scan.unreadable.length > 0 && (mode === 'add' || mode === 'refresh')) {
        notifyRef.current({
          tone: 'info',
          title: `Une partie de « ${basename(dir)} » n’a pas pu être lue`,
          description: `${formatCount(scan.unreadable.length, 'dossier illisible', 'dossiers illisibles')}. Les photos déjà connues restent affichées.`,
        });
      }

      if (plan.status === 'unchanged' && absorbed.length === 0) {
        perfRecord('import:unchanged', { files: sources.length });
        noteRead(dir, { unreadable: unreadableDirs, failed: new Set() });
        handleUnchanged(plan, mode !== 'add');
        return;
      }

      const newPlace = (folder: LinkedFolder) => `${label}/${folder.path.slice(root.length + 1)}`;
      if (!owner) rememberUnfinished(root);
      const result = await indexPlan(plan, `${root}/`, {
        absorbed: absorbed.map((folder) => ({ label: folder.label, dir: newPlace(folder) })),
        unreadableDirs,
        // Les informations déjà lues d'un dossier suivi à part restent aussi en mémoire.
        unreadable: [...scan.unreadable.map((rel) => under(root, rel)), ...separate.map((folder) => folder.path)],
        present: () => folderPresent(root, scan.device).catch(() => true),
        resume: () => importFoldersRef.current([path], mode === 'refresh' ? 'refresh' : 'add'),
      });
      forgetUnfinished(root);
      if (typeof result !== 'object') forgetRead(dir);
      if (result === 'lost') {
        if (owner) setMissing(owner.path, 'missing');
        notifyRef.current({
          tone: 'error',
          title: `« ${basename(dir)} » a été débranché pendant la lecture`,
          description: owner
            ? 'La bibliothèque est restée inchangée. Rebranchez le disque, puis actualisez les dossiers (⌘R).'
            : 'Rebranchez le disque, puis ajoutez de nouveau ce dossier : la lecture reprendra là où elle s’est arrêtée.',
        });
        return;
      }
      if (result === 'cancelled') return;

      if (!owner) {
        for (const folder of absorbed) renameIds(folder.label, newPlace(folder));
        setFolders((previous) => [...previous.filter((folder) => !absorbed.some((entry) => entry.path === folder.path)), { path: root, label }]);
        noteAdded(label);
      }
      if (mode === 'add' || (mode === 'refresh' && plan.status === 'changed')) announce(plan, result);
      else if (result.failed > 0 && mode === 'watch') {
        notifyRef.current({ tone: 'info', title: `${formatCount(result.failed, 'fichier illisible ignoré', 'fichiers illisibles ignorés')} dans « ${basename(plan.dir)} »` });
      }
    },
    [announce, forgetRead, handleUnchanged, indexPlan, noteAdded, noteRead, renameIds, setFolders, setMissing, updateItems],
  );

  const runQueue = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      while (queueRef.current.length > 0) {
        const next = queueRef.current.shift()!;
        try {
          if (next.kind === 'files') await processFiles(next.sources);
          else if (next.kind === 'task') await next.run();
          else {
            await settleMoves();
            await processFolder(next.path, next.mode);
          }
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
      // Une fois tous les dossiers lus : un fichier a pu passer de l'un à l'autre.
      setTimeout(() => void track(), TRACK_DELAY_MS);
    }
  }, [processFiles, processFolder, settleMoves, track]);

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

  useEffect(() => {
    importFoldersRef.current = importFolders;
  }, [importFolders]);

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
      // Lecture interrompue par la fermeture de l'application : elle reprend.
      importFolders(unfinishedFolders(), 'add');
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
    queueRef.current = queueRef.current.filter((request) => request.kind === 'task');
    abortRef.current?.abort();
  }, []);

  // -------------------------------------------------------------------------
  // Dossiers
  // -------------------------------------------------------------------------

  const removeFolder = useCallback(
    (root: string) => {
      const removed = itemsRef.current.filter((item) => item.root === root);
      const unlinked = foldersRef.current.find((folder) => folder.label === root);
      forgetRead(root);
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
    [forgetRead, record, setFolders, undoEntry, updateItems],
  );

  /** Dossier suivi mais introuvable (disque débranché) : ne plus le rouvrir. */
  const forgetFolder = useCallback(
    (path: string) => {
      setFolders((previous) => previous.filter((folder) => folder.path !== path));
      setMissing(path, null);
    },
    [setFolders, setMissing],
  );

  const clearLibrary = useCallback(() => {
    cancelImport();
    releaseThumbnails(itemsRef.current);
    for (const root of new Set(itemsRef.current.map((item) => item.root))) forgetRead(root);
    updateItems(() => []);
    setFolders([]);
  }, [cancelImport, forgetRead, setFolders, updateItems]);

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
      copyPlace(neighbour.id, item.id);
      return item;
    },
    [copyPlace, updateItems],
  );

  const runExclusive = useCallback(
    <T,>(work: () => Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const run = () => {
          unsettledRef.current = true;
          return work().then(resolve, reject);
        };
        enqueue([{ kind: 'task', run }], false);
      }),
    [enqueue],
  );

  const organizer = useOrganizer({ notifyRef, foldersRef, record, undoEntry, runExclusive, followMoves });
  const duplicates = useDuplicates({ notifyRef, itemsRef, record, undoEntry, runExclusive, updateItems, uniteCopies: collections.uniteCopies });

  // -------------------------------------------------------------------------
  // Corbeille du Mac
  // -------------------------------------------------------------------------

  /**
   * Application Mac : met les fichiers dans la Corbeille du Mac (récupérables depuis le Finder) et
   * les retire de la bibliothèque. Un fichier qui n'est plus celui de `selected` reste en place.
   * Renvoie le nombre de fichiers déplacés et, pour les autres, les raisons.
   */
  const sendToMacTrash = useCallback(
    async (selected: MediaItem[]) => {
      const chosen = selected.filter((item) => item.file.path);
      const outcomes = await moveToMacTrash(chosen.map(({ file }) => ({ path: file.path!, size: file.size, modified: file.lastModified })));
      const problems = new Map<string, TrashProblem>();
      for (const { path, problem, message } of outcomes) {
        if (!problem) continue;
        problems.set(path, problem);
        console.warn(`Resté en place : ${path}`, message);
      }
      const done = chosen.filter((item) => !problems.has(item.file.path!));
      const doneIds = new Set(done.map((item) => item.id));

      releaseThumbnails(done);
      updateItems((previous) => previous.filter((item) => !doneIds.has(item.id)));
      purgeIds(doneIds);
      void deleteCached(done.map((item) => item.file.path!));
      return { done: done.length, problems: [...problems.values()] };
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
    organizer,
    duplicates,
    manualPlaces: collections.manualPlaces,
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
