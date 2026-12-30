import { useCallback, useRef, useState, type RefObject } from 'react';
import type { ToastInput } from '../../components/ui/Toaster';
import { dropActivity, endActivity, reportActivity } from '../../lib/activity';
import type { MediaItem } from '../../types';
import type { CopyDetails, MergePlan } from '../../lib/duplicateMerge';
import { forgetFacts } from '../../lib/duplicateSearch';
import { READ_WHOLE } from '../../lib/fileIdentity';
import { formatCount } from '../../lib/format';
import { sortItems } from '../../lib/library';
import { putCached, toRecord } from '../../lib/metadataCache';
import { isDesktopApp, nativeFile, stopDuplicates, uniteCopies as uniteFiles, type KnownFile, type UniteProblem, type UniteRequest } from '../../platform/desktop';
import type { RecordUndo, UndoEntry } from './useUndoStack';

/**
 * Doublons : réunit les copies d'une même photo. Application Mac : les copies sont comparées une
 * dernière fois, puis dates et étiquettes du Finder passent sur celle qu'on garde. Ensuite viennent
 * favori, albums et lieu, et les autres copies vont à la corbeille de MetaMap. Une seule annulation
 * remet tout en place, dates comprises.
 */

export interface MergeStatus {
  /** Copies en trop déjà traitées. */
  done: number;
  total: number;
  /** Arrêt demandé : le groupe commencé se termine. */
  stopping?: boolean;
}

/** Un groupe à réunir, et l'état du fichier gardé avant (application Mac), pour l'annulation. */
export interface MergeJob {
  plan: MergePlan;
  before: CopyDetails | null;
}

interface DuplicatesOptions {
  notifyRef: RefObject<(toast: ToastInput) => void>;
  itemsRef: RefObject<MediaItem[]>;
  record: RecordUndo;
  undoEntry: (entry: UndoEntry) => boolean;
  runExclusive: <T>(label: string, work: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
  updateItems: (update: (previous: MediaItem[]) => MediaItem[]) => void;
  uniteCopies: (plans: readonly MergePlan[]) => { trashed: number; revert: () => void };
}

const MAX_GROUPS = 32;
const MAX_BYTES = 256 * 1024 * 1024;
const ACTIVITY = 'doublons:réunion';

const PROBLEMS: Array<[UniteProblem, string]> = [
  ['different', 'Comparés en entier, certains fichiers ne sont pas identiques : ils sont tous gardés.'],
  ['changed', 'Certains fichiers ont été modifiés depuis la recherche : relancez-la.'],
  ['missing', 'Leur disque est peut-être débranché.'],
  ['refused', 'Certains sont verrouillés, ou leur disque est en lecture seule.'],
];

const knownFile = (item: MediaItem): KnownFile => ({ path: item.file.path!, size: item.size, modified: item.lastModified });

function requestFor({ keeper, extras, created, modified, marks }: MergePlan): UniteRequest {
  return { keep: knownFile(keeper), others: extras.map(knownFile), created, modified, marks: marks.map(({ from, name }) => ({ from: from.file.path!, name })) };
}

/** Petits lots : la progression avance, et un arrêt prend effet vite. */
function inBatches(jobs: readonly MergeJob[]): MergeJob[][] {
  const batches: MergeJob[][] = [];
  let bytes = Infinity;
  for (const job of jobs) {
    // Les petits fichiers ont déjà été comparés en entier à la recherche.
    const cost = job.plan.keeper.size > READ_WHOLE ? job.plan.keeper.size * (job.plan.extras.length + 1) : 0;
    if (bytes + cost > MAX_BYTES || batches.at(-1)!.length >= MAX_GROUPS) {
      batches.push([]);
      bytes = 0;
    }
    batches.at(-1)!.push(job);
    bytes += cost;
  }
  return batches;
}

export function useDuplicates({ notifyRef, itemsRef, record, undoEntry, runExclusive, updateItems, uniteCopies }: DuplicatesOptions) {
  const [status, setStatus] = useState<MergeStatus | null>(null);
  /** Groupes qui ne sont pas de vrais doublons : reconnus à la dernière comparaison. */
  const [different, setDifferent] = useState<ReadonlySet<string>>(() => new Set());
  const busyRef = useRef(false);
  const stopRef = useRef(() => {});

  /** Le disque a changé la date de ces fichiers : la bibliothèque suit, sans les relire. */
  const followDates = useCallback(
    (dates: ReadonlyMap<string, number>) => {
      const changed: MediaItem[] = [];
      const next = itemsRef.current.map((item) => {
        const modified = dates.get(item.id);
        if (modified === undefined || modified === item.lastModified || !item.file.path) return item;
        const dated = { ...item, lastModified: modified, date: item.hasCaptureDate ? item.date : new Date(modified), file: nativeFile(item.file.path, item.size, modified) };
        changed.push(dated);
        return dated;
      });
      if (changed.length === 0) return;
      updateItems(() => sortItems(next, 'date-desc'));
      void putCached(changed.map((item) => toRecord(item.file.path!, item)));
    },
    [itemsRef, updateItems],
  );

  /** Annulation : rend au fichier gardé ses dates d'avant et retire les étiquettes reprises. */
  const giveBack = useCallback(
    async (jobs: readonly MergeJob[], dates: ReadonlyMap<string, number>) => {
      const changed = jobs.filter(({ plan, before }) => before && (plan.modified || plan.created || plan.marks.length > 0));
      if (changed.length === 0) return;
      try {
        await runExclusive('Annulation de la réunion des doublons', async () => {
          const outcomes = await uniteFiles(
            changed.map(({ plan, before }) => ({
              keep: { ...knownFile(plan.keeper), modified: dates.get(plan.keeper.id) ?? plan.keeper.lastModified },
              others: [],
              created: plan.modified || plan.created ? before!.created : null,
              modified: plan.modified || plan.created ? before!.modified : null,
              marks: [],
              unmark: plan.marks.map(({ name }) => name),
            })),
          );
          followDates(new Map(outcomes.flatMap(({ problem, modified }, index) => (problem ? [] : [[changed[index].plan.keeper.id, modified] as const]))));
          const failed = outcomes.filter(({ problem }) => problem);
          if (failed.length === 0) return;
          console.warn('Dates non rendues', failed);
          notifyRef.current({
            tone: 'info',
            title: failed.length === 1 ? 'Un fichier n’a pas retrouvé sa date d’avant' : `${failed.length.toLocaleString('fr-FR')} fichiers n’ont pas retrouvé leur date d’avant`,
            description: 'Leur disque est peut-être débranché. Les copies, elles, sont sorties de la corbeille.',
          });
        });
      } catch (error) {
        console.error(error);
        notifyRef.current({ tone: 'error', title: 'Les dates d’avant n’ont pas pu être rendues', description: 'Les copies, elles, sont sorties de la corbeille.' });
      }
      forgetFacts();
    },
    [followDates, notifyRef, runExclusive],
  );

  const merge = useCallback(
    async (jobs: readonly MergeJob[]): Promise<void> => {
      if (busyRef.current || jobs.length === 0) return;
      busyRef.current = true;
      const controller = new AbortController();
      const { signal } = controller;
      const stop = () => {
        controller.abort();
        if (isDesktopApp) void stopDuplicates().catch(() => undefined);
        setStatus((current) => current && { ...current, stopping: true });
      };
      stopRef.current = stop;
      const total = jobs.reduce((sum, { plan }) => sum + plan.extras.length, 0);
      const united: MergeJob[] = [];
      const dates = new Map<string, number>();
      const problems = new Set<UniteProblem>();
      let left = 0;
      let failed = false;
      try {
        if (!isDesktopApp) united.push(...jobs);
        else {
          const show = (done: number) => {
            setStatus({ done, total, stopping: signal.aborted });
            reportActivity(ACTIVITY, {
              kind: 'merge',
              title: 'Réunion des doublons',
              unit: ['copie', 'copies'],
              done,
              total,
              note: signal.aborted ? 'Arrêt…' : undefined,
              facts: [['Groupes laissés en place', left.toLocaleString('fr-FR')]],
              stop,
            });
          };
          show(0);
          await runExclusive('Réunion des doublons', async () => {
            let done = 0;
            for (const batch of inBatches(jobs)) {
              if (signal.aborted) break;
              const outcomes = await uniteFiles(batch.map(({ plan }) => requestFor(plan)));
              batch.forEach((job, index) => {
                const { problem, message, modified } = outcomes[index];
                // Pas commencé : ni une erreur, ni un groupe à vérifier.
                if (problem === 'stopped') return;
                done += job.plan.extras.length;
                if (problem) {
                  problems.add(problem);
                  left += 1;
                  if (problem === 'different') setDifferent((previous) => new Set(previous).add(job.plan.key));
                  console.warn(`Doublons laissés en place : ${job.plan.keeper.id}`, message);
                } else {
                  united.push(job);
                  dates.set(job.plan.keeper.id, modified);
                }
              });
              show(done);
            }
          }, signal);
        }
      } catch (error) {
        // Arrêtée pendant qu'elle attendait la fin d'une lecture : rien n'avait commencé.
        if (!signal.aborted) {
          console.error(error);
          failed = true;
        }
      }

      // Même après une erreur ou un arrêt : ce qui a été vérifié et reporté est terminé.
      if (united.length > 0) {
        followDates(dates);
        const { trashed, revert } = uniteCopies(united.map(({ plan }) => plan));
        const entry = record(`Mise à la corbeille de ${formatCount(trashed, 'doublon')}`, () => {
          revert();
          void giveBack(united, dates);
        });
        notifyRef.current({
          tone: 'info',
          title: `${formatCount(trashed, 'copie placée', 'copies placées')} dans la corbeille`,
          action: { label: 'Annuler', onClick: () => undoEntry(entry) },
        });
        forgetFacts();
      }
      if (left > 0 || failed) {
        notifyRef.current({
          tone: failed ? 'error' : 'info',
          title: left > 0 ? `${formatCount(left, 'groupe laissé', 'groupes laissés')} en place` : 'Les doublons n’ont pas tous pu être traités',
          description:
            PROBLEMS.filter(([problem]) => problems.has(problem))
              .map(([, reason]) => reason)
              .join(' ') || undefined,
        });
      }
      if (united.length + left > 0) endActivity(ACTIVITY, signal.aborted ? 'stopped' : 'finished');
      else dropActivity(ACTIVITY);
      if (signal.aborted) {
        const remaining = jobs.length - united.length - left;
        notifyRef.current({ tone: 'info', title: 'Réunion des doublons arrêtée', description: remaining > 0 ? `${formatCount(remaining, 'groupe n’a pas été touché', 'groupes n’ont pas été touchés')}.` : undefined });
      }
      busyRef.current = false;
      stopRef.current = () => {};
      setStatus(null);
    },
    [followDates, giveBack, notifyRef, record, runExclusive, undoEntry, uniteCopies],
  );

  const stop = useCallback(() => stopRef.current(), []);

  return { status, different, merge, stop };
}

export type Duplicates = ReturnType<typeof useDuplicates>;
