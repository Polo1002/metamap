import type { MediaItem } from '../types';

/**
 * Repères des fichiers mis à la corbeille. La corbeille retient des chemins (« DCIM/IMG_0001.JPG »),
 * et deux cartes d'appareil photo portent souvent les mêmes. Le repère dit quel fichier était visé :
 * un autre fichier trouvé au même endroit n'est pas à la corbeille.
 */
export interface FileMark {
  size: number;
  /** Date de prise de vue, si elle est connue. */
  date?: number;
}

export type FileMarks = Readonly<Record<string, FileMark>>;

/**
 * Une date de prise de vue sans fuseau horaire peut se décaler d'un jour quand le Mac change de
 * fuseau : en dessous de cet écart, à taille égale, c'est le même fichier.
 */
const DATE_TOLERANCE_MS = 2 * 24 * 60 * 60 * 1000;

export function markOf(item: MediaItem): FileMark {
  return item.hasCaptureDate ? { size: item.size, date: item.date.getTime() } : { size: item.size };
}

/**
 * L'élément est-il le fichier du repère ? À taille égale, oui, sauf si les prises de vue sont
 * éloignées. À taille différente, seulement si la prise de vue est la même (fichier retouché).
 */
export function matchesMark(item: MediaItem, mark: FileMark): boolean {
  const date = item.hasCaptureDate ? item.date.getTime() : undefined;
  const bothDated = date !== undefined && mark.date !== undefined;
  if (item.size === mark.size) return !bothDated || Math.abs(date - mark.date!) <= DATE_TOLERANCE_MS;
  return bothDated && date === mark.date;
}

/** Repères complétés par ceux de ces éléments (qui remplacent les anciens). */
export function withMarks(marks: FileMarks, items: readonly MediaItem[]): FileMarks {
  if (items.length === 0) return marks;
  return { ...marks, ...Object.fromEntries(items.map((item) => [item.id, markOf(item)])) };
}

/** Repères des seuls identifiants encore utiles. */
export function keepMarks(marks: FileMarks, ids: ReadonlySet<string>): FileMarks {
  const kept = Object.entries(marks).filter(([id]) => ids.has(id));
  return kept.length === Object.keys(marks).length ? marks : Object.fromEntries(kept);
}

export function renameMarks(marks: FileMarks, rename: (id: string) => string): FileMarks {
  return Object.fromEntries(Object.entries(marks).map(([id, mark]) => [rename(id), mark]));
}

export function validateMarks(value: unknown): FileMarks | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const marks: Record<string, FileMark> = {};
  for (const [id, mark] of Object.entries(value as Record<string, Partial<FileMark> | null>)) {
    if (typeof mark?.size !== 'number') continue;
    marks[id] = typeof mark.date === 'number' ? { size: mark.size, date: mark.date } : { size: mark.size };
  }
  return marks;
}
