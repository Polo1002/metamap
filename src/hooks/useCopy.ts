import { useCallback, useEffect, useRef, useState } from 'react';
import type { ToastInput } from '../components/ui/Toaster';
import { endActivity, reportActivity } from '../lib/activity';
import { planCopy } from '../lib/copyGroups';
import { formatBytes, formatCount, formatNumber } from '../lib/format';
import { basename, dirname } from '../lib/paths';
import { cancelCopy, copyFiles, folderNames, isDesktopApp, onCopyProgress, pickDestination, revealInFinder, type CopyProblem, type CopyReport } from '../platform/desktop';
import type { MediaItem } from '../types';

/** Copie vérifiée vers un dossier ou un disque choisi (application Mac). */

export interface CopyStatus {
  folder: string;
  files: number;
  totalFiles: number;
  /** Part déjà copiée et relue, de 0 à 1. */
  part: number;
}

const PROBLEMS: Array<[CopyProblem, (count: number) => string]> = [
  ['different', (count) => `${formatCount(count, 'copie relue était abîmée et a été effacée', 'copies relues étaient abîmées et ont été effacées')} : vérifiez le disque.`],
  ['tooLarge', (count) => `${formatCount(count, 'fichier est trop gros', 'fichiers sont trop gros')} pour ce disque (4 Go au plus en FAT32).`],
  ['changed', (count) => `${formatCount(count, 'fichier a été modifié', 'fichiers ont été modifiés')} pendant la copie : recommencez.`],
  ['missing', (count) => `${formatCount(count, 'original est introuvable ou illisible', 'originaux sont introuvables ou illisibles')}.`],
  ['refused', (count) => `${formatCount(count, 'fichier a été refusé', 'fichiers ont été refusés')} par le disque.`],
];

/** Message de fin : ce qui est copié, ce qui ne l'est pas, et pourquoi. */
export function describeCopy(report: CopyReport, companions: ReadonlySet<string>, folder: string): Pick<ToastInput, 'tone' | 'title' | 'description' | 'persistent'> {
  const { copied, already, otherDates, incomplete, problems, stopped } = report;
  if (stopped === 'full' && report.needed > 0) {
    return {
      tone: 'error',
      title: `Pas assez de place dans « ${folder} »`,
      description: `Il faut ${formatBytes(report.needed)}, il reste ${formatBytes(report.available)}. Rien n’a été copié.`,
    };
  }
  const main = copied.filter((path) => !companions.has(path)).length;
  const extra = copied.length - main;
  const present = already.filter((path) => !companions.has(path)).length;
  const sentences = [
    stopped === 'cancelled' && 'Copie arrêtée : ce qui est déjà copié est complet.',
    stopped === 'full' && 'Le disque s’est rempli en route : ce qui est déjà copié est complet.',
    stopped === 'missing' && 'Le disque a été débranché en route : rebranchez-le, puis recommencez.',
    copied.length > 0 && !stopped && problems.length === 0 && incomplete.length === 0 && 'Copies relues et identiques, dates gardées.',
    extra > 0 && `${formatCount(extra, 'fichier d’informations copié', 'fichiers d’informations copiés')} avec.`,
    present > 0 && main > 0 && `${formatCount(present, 'y était', 'y étaient')} déjà.`,
    otherDates.length > 0 && `${formatCount(otherDates.length, 'fichier déjà présent a', 'fichiers déjà présents ont')} d’autres dates que l’original, et n’${otherDates.length === 1 ? 'a' : 'ont'} pas été modifié${otherDates.length === 1 ? '' : 's'}.`,
    incomplete.length > 0 && `Contenu identique, mais ce disque n’a pas gardé toutes les dates ou étiquettes du Finder de ${formatCount(incomplete.length, 'fichier')}.`,
    ...PROBLEMS.map(([problem, text]) => {
      const count = problems.filter((entry) => entry.problem === problem).length;
      return count > 0 && text(count);
    }),
  ];
  const failed = problems.length > 0 || stopped === 'full' || stopped === 'missing';
  const title =
    main > 0 || present === 0
      ? `${formatCount(main, 'fichier copié', 'fichiers copiés')} dans « ${folder} »`
      : `${present === 1 ? 'Ce fichier est' : `Ces ${present.toLocaleString('fr-FR')} fichiers sont`} déjà dans « ${folder} »`;
  return {
    tone: failed ? 'error' : stopped || copied.length === 0 || incomplete.length > 0 || otherDates.length > 0 ? 'info' : 'success',
    title,
    description: sentences.filter(Boolean).join(' ') || undefined,
    persistent: failed || incomplete.length > 0 || otherDates.length > 0 || undefined,
  };
}

const ACTIVITY = 'copie';

export function useCopy(notify: (toast: ToastInput) => void) {
  const [status, setStatus] = useState<CopyStatus | null>(null);
  const busyRef = useRef(false);
  const folderRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isDesktopApp) return;
    return onCopyProgress(({ files, totalFiles, bytes, totalBytes }) => {
      setStatus((current) => current && { ...current, files, totalFiles, part: totalBytes > 0 ? bytes / totalBytes : 0 });
      if (!folderRef.current) return;
      reportActivity(ACTIVITY, {
        kind: 'copy',
        title: `Copie dans « ${folderRef.current} »`,
        unit: ['Mo', 'Mo'],
        done: bytes / 1_000_000,
        total: totalBytes / 1_000_000,
        facts: [['Fichiers', `${formatNumber(files, 0)} sur ${formatNumber(totalFiles, 0)}`]],
        stop: () => void cancelCopy(),
      });
    });
  }, []);

  /** Demande le dossier d'arrivée puis copie. `onStart` : l'utilisateur a choisi, la copie commence. */
  const copy = useCallback(
    async (items: readonly MediaItem[], onStart: () => void) => {
      if (busyRef.current) {
        notify({ tone: 'info', title: 'Une copie est déjà en cours', description: 'Attendez qu’elle se termine, ou arrêtez-la.' });
        return;
      }
      const paths = items.flatMap((item) => item.file.path ?? []);
      busyRef.current = true;
      try {
        const destination = await pickDestination();
        if (!destination) return;
        const folder = basename(destination) || destination;
        setStatus({ folder, files: 0, totalFiles: paths.length, part: 0 });
        folderRef.current = folder;
        onStart();
        const dirs = [...new Set(paths.map(dirname))];
        const names = await folderNames(dirs);
        const plan = planCopy(paths, new Map(dirs.map((dir, index) => [dir, names[index] ?? []])));
        const report = await copyFiles(plan.groups, destination);
        endActivity(ACTIVITY, report.stopped ? 'stopped' : 'finished');
        for (const { path, problem, message } of report.problems) console.warn(`Non copié (${problem}) : ${path}`, message);
        notify({
          ...describeCopy(report, plan.companions, folder),
          action: report.copied.length + report.already.length > 0 ? { label: 'Afficher dans le Finder', onClick: () => void revealInFinder(destination) } : undefined,
        });
      } catch (error) {
        console.error(error);
        notify({ tone: 'error', title: 'La copie a échoué', description: 'Vérifiez que le disque d’arrivée est branché et que vous pouvez y écrire.' });
      } finally {
        // Copie échouée : elle ne reste pas affichée comme en cours.
        endActivity(ACTIVITY, 'stopped');
        folderRef.current = null;
        busyRef.current = false;
        setStatus(null);
      }
    },
    [notify],
  );

  const cancel = useCallback(() => void cancelCopy(), []);
  return { status, copy, cancel };
}
