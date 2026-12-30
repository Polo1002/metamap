import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { ToastInput } from '../../components/ui/Toaster';
import { endActivity, reportActivity } from '../../lib/activity';
import { formatCount } from '../../lib/format';
import { dirOfPath, pathOfDir, type LinkedFolder } from '../../lib/linkedFolders';
import type { OrganizePlan } from '../../lib/organize/plan';
import { basename } from '../../lib/paths';
import { cancelOrganize, isDesktopApp, onOrganizeProgress, organizeFiles, organizeHistory, settleOrganize, undoOrganize, type OrganizeEntry, type OrganizeOutcome } from '../../platform/desktop';
import type { RecordUndo, UndoEntry } from './useUndoStack';

/**
 * Rangement des photos en vrais dossiers (application Mac) : lance les déplacements, fait suivre la
 * bibliothèque et garde la liste des rangements qui peuvent être annulés, même après un redémarrage.
 */

export interface OrganizeStatus {
  kind: 'organize' | 'undo';
  folder: string;
  done: number;
  total: number;
}

const ACTIVITY = 'rangement';

interface OrganizerOptions {
  notifyRef: RefObject<(toast: ToastInput) => void>;
  foldersRef: RefObject<LinkedFolder[]>;
  record: RecordUndo;
  undoEntry: (entry: UndoEntry) => boolean;
  runExclusive: <T>(label: string, work: () => Promise<T>) => Promise<T>;
  /** Vrai une fois la bibliothèque enregistrée avec les nouveaux chemins. */
  followMoves: (dir: string, path: string, moved: OrganizeOutcome['moved']) => Promise<boolean>;
}

const leftNote = (count: number) => (count > 0 ? `${formatCount(count, 'fichier est resté', 'fichiers sont restés')} en place : modifié, déplacé ou refusé par macOS entre-temps.` : '');

export function useOrganizer({ notifyRef, foldersRef, record, undoEntry, runExclusive, followMoves }: OrganizerOptions) {
  const [status, setStatus] = useState<OrganizeStatus | null>(null);
  const [history, setHistory] = useState<OrganizeEntry[]>([]);
  const busyRef = useRef(false);
  /** Travail en cours, pour le panneau Activité. */
  const titleRef = useRef<string | null>(null);

  const refreshHistory = useCallback(async () => {
    if (!isDesktopApp) return;
    setHistory(await organizeHistory().catch(() => []));
  }, []);

  useEffect(() => {
    if (!isDesktopApp) return;
    void organizeHistory().then(setHistory, () => undefined);
    return onOrganizeProgress(({ done, total }) => {
      setStatus((current) => current && { ...current, done, total });
      if (titleRef.current) reportActivity(ACTIVITY, { kind: 'organize', title: titleRef.current, unit: ['fichier', 'fichiers'], done, total, stop: () => void cancelOrganize() });
    });
  }, []);

  /** Un seul rangement à la fois ; aucune relecture de dossier pendant ce temps. */
  const run = useCallback(
    async (start: OrganizeStatus, dir: string, path: string, work: () => Promise<OrganizeOutcome>): Promise<OrganizeOutcome | null> => {
      if (busyRef.current) return null;
      busyRef.current = true;
      setStatus(start);
      try {
        const title = start.kind === 'undo' ? `Retour en place dans « ${start.folder} »` : `Rangement de « ${start.folder} »`;
        return await runExclusive(title, async () => {
          titleRef.current = title;
          const outcome = await work();
          endActivity(ACTIVITY, outcome.stopped ? 'stopped' : 'finished');
          for (const { path: file, message } of outcome.problems) console.warn(`Resté en place : ${file}`, message);
          const saved = await followMoves(dir, path, outcome.moved);
          // Disque débranché en route : on ne sait pas où sont tous les fichiers. Leur place sera relue
          // quand il reviendra.
          if (saved && outcome.id && outcome.stopped !== 'missing') await settleOrganize(outcome.id).catch((error: unknown) => console.warn(error));
          return outcome;
        });
      } catch (error) {
        console.error(error);
        notifyRef.current({
          tone: 'error',
          title: start.kind === 'undo' ? 'Les fichiers n’ont pas pu être remis en place' : 'Le rangement n’a pas pu se faire',
          description: 'Vérifiez que le disque est branché et que vous pouvez y écrire, puis réessayez.',
        });
        return null;
      } finally {
        endActivity(ACTIVITY, 'stopped');
        titleRef.current = null;
        busyRef.current = false;
        setStatus(null);
        await refreshHistory();
      }
    },
    [followMoves, notifyRef, refreshHistory, runExclusive],
  );

  const undo = useCallback(
    async (entry: Pick<OrganizeEntry, 'id' | 'root' | 'files'>): Promise<void> => {
      const dir = dirOfPath(entry.root, foldersRef.current);
      const name = basename(dir ?? entry.root);
      if (!dir) {
        notifyRef.current({ tone: 'info', title: `« ${name} » n’est plus ouvert dans MetaMap`, description: 'Ajoutez de nouveau ce dossier, puis remettez ses fichiers en place.' });
        return;
      }
      const outcome = await run({ kind: 'undo', folder: name, done: 0, total: entry.files }, dir, entry.root, () => undoOrganize(entry.id));
      if (!outcome) return;
      const stopped = outcome.stopped === 'missing' ? 'Le disque a été débranché : rebranchez-le, puis recommencez.' : outcome.stopped ? 'Le reste peut encore être remis en place depuis la page Dossiers.' : '';
      notifyRef.current({
        tone: outcome.problems.length > 0 || outcome.stopped ? 'info' : 'success',
        title: `${formatCount(outcome.moved.length, 'fichier remis', 'fichiers remis')} en place dans « ${name} »`,
        description: [stopped, leftNote(outcome.problems.length)].filter(Boolean).join(' ') || undefined,
      });
    },
    [foldersRef, notifyRef, run],
  );

  /** Range `dir` (dossier de la bibliothèque) selon le plan montré à l'utilisateur. */
  const organize = useCallback(
    async (dir: string, plan: OrganizePlan): Promise<OrganizeOutcome | null> => {
      const path = pathOfDir(dir, foldersRef.current);
      if (!path || plan.files === 0) return null;
      const name = basename(dir);
      const outcome = await run({ kind: 'organize', folder: name, done: 0, total: plan.files }, dir, path, () =>
        organizeFiles(
          path,
          dir,
          plan.folders.flatMap((folder) => folder.groups),
        ),
      );
      if (!outcome) return null;
      const id = outcome.id;
      const files = outcome.moved.length;
      const entry = id && files > 0 ? record(`Rangement de « ${name} »`, () => void undo({ id, root: path, files })) : null;
      const stopped = outcome.stopped === 'missing' ? 'Le disque a été débranché en route.' : outcome.stopped ? 'Rangement arrêté : le reste n’a pas bougé.' : '';
      notifyRef.current({
        tone: outcome.stopped || outcome.problems.length > 0 ? 'info' : 'success',
        title: files > 0 ? `${formatCount(files, 'fichier rangé', 'fichiers rangés')} dans « ${name} »` : 'Aucun fichier n’a été déplacé',
        description: [stopped, leftNote(outcome.problems.length)].filter(Boolean).join(' ') || undefined,
        action: entry ? { label: 'Annuler', onClick: () => undoEntry(entry) } : undefined,
      });
      return outcome;
    },
    [foldersRef, notifyRef, record, run, undo, undoEntry],
  );

  const cancel = useCallback(() => void cancelOrganize(), []);

  return { status, history, organize, undo, cancel };
}

export type Organizer = ReturnType<typeof useOrganizer>;
