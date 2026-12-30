import type { ImportStatus } from '../types';
import { isUnder, volumeOf } from './paths';

/**
 * File d'attente des dossiers à lire. Un disque ne lit bien qu'un dossier à la fois ; deux disques
 * différents (un disque dur et un NAS) avancent très bien ensemble. Tout le reste (fichiers choisis dans
 * le navigateur, rangement, doublons) se fait seul, à son tour.
 */

export interface QueueEntry {
  id: number;
  /** task : travail sur le disque pendant lequel aucun dossier ne doit être relu. */
  kind: 'files' | 'folder' | 'task';
  label: string;
  /** Chemin sur le disque ; null pour les fichiers du navigateur et les autres travaux. */
  path: string | null;
}

export interface ReadingProgress {
  current: number;
  /** 0 tant que la liste des fichiers n'est pas connue. */
  total: number;
  remaining?: number;
}

/** Dossier en cours de lecture ; sans `progress` : relu en silence (rien n'a encore changé). */
export interface RunningEntry extends QueueEntry {
  progress: ReadingProgress | null;
}

export interface QueueState {
  running: readonly RunningEntry[];
  waiting: readonly QueueEntry[];
}

/** Dossiers lus en même temps, chacun sur son disque. */
export const MAX_READING = 3;

const overlaps = (a: string, b: string) => isUnder(a, b) || isUnder(b, a);

/** Entrées de la file qui peuvent commencer maintenant, dans l'ordre. */
export function startable<T extends QueueEntry>(waiting: readonly T[], running: readonly QueueEntry[]): T[] {
  const started: T[] = [];
  const busy: QueueEntry[] = [...running];
  for (const entry of waiting) {
    if (busy.some(({ kind }) => kind !== 'folder') || busy.length >= MAX_READING) break;
    if (entry.kind !== 'folder') {
      // Attend que tout soit fini, et rien ne lui passe devant.
      if (busy.length === 0) started.push(entry);
      break;
    }
    const path = entry.path ?? '';
    if (busy.some((other) => volumeOf(other.path) === volumeOf(path) || overlaps(other.path ?? '', path))) continue;
    started.push(entry);
    busy.push(entry);
  }
  return started;
}

/** Place un élément à un rang de la liste. */
export function moveTo<T extends { id: number | string }>(list: readonly T[], id: T['id'], index: number): T[] {
  const entry = list.find((item) => item.id === id);
  if (!entry) return [...list];
  const others = list.filter((item) => item !== entry);
  others.splice(Math.max(0, Math.min(index, others.length)), 0, entry);
  return others;
}

/** Avancement de l'ensemble des lectures, pour la barre du haut ; null quand rien ne se lit. */
export function combinedStatus({ running, waiting }: QueueState): ImportStatus | null {
  const shown = running.filter((entry) => entry.progress !== null);
  if (shown.length === 0) return null;
  const counted = shown.filter(({ progress }) => progress!.total > 0);
  const remaining = counted.map(({ progress }) => progress!.remaining);
  return {
    folder: shown[0].label,
    folders: shown.length,
    current: counted.reduce((sum, { progress }) => sum + progress!.current, 0),
    total: counted.reduce((sum, { progress }) => sum + progress!.total, 0),
    queued: waiting.length,
    // Chaque disque avance de son côté : le plus lent donne le temps restant.
    remaining: shown.length === counted.length && remaining.every((seconds) => seconds !== undefined) ? Math.max(...(remaining as number[])) : undefined,
  };
}

/** « Lecture de « Vacances » », « Lecture de 2 dossiers ». */
export const readingTitle = ({ folder, folders }: Pick<ImportStatus, 'folder' | 'folders'>) => (folders > 1 ? `Lecture de ${folders} dossiers` : `Lecture de « ${folder} »`);
