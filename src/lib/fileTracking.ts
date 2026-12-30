import type { MediaItem } from '../types';
import { basename, isUnder, rootOf } from './paths';

/**
 * Suivi des fichiers rangés par l'utilisateur (favoris, albums, lieux ajoutés). La bibliothèque les
 * retient par leur chemin ; leur empreinte permet de les retrouver s'ils ont été déplacés ou renommés
 * dans le Finder, même pendant que MetaMap était fermée.
 */
export interface Fingerprint {
  hash: string;
  size: number;
  modified: number;
  /** Date de prise de vue, si elle est connue. */
  date?: number;
}

export type Fingerprints = Readonly<Record<string, Fingerprint>>;

/** En dessous de cet écart, deux dates peuvent être la même, lue dans un autre fuseau horaire. */
const DATE_TOLERANCE_MS = 2 * 24 * 60 * 60 * 1000;

export function fingerprintOf(item: MediaItem, hash: string): Fingerprint {
  const print = { hash, size: item.size, modified: item.lastModified };
  return item.hasCaptureDate ? { ...print, date: item.date.getTime() } : print;
}

export function validateFingerprints(value: unknown): Fingerprints | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const prints: Record<string, Fingerprint> = {};
  for (const [id, print] of Object.entries(value as Record<string, Partial<Fingerprint> | null>)) {
    if (typeof print?.hash !== 'string' || typeof print.size !== 'number' || typeof print.modified !== 'number') continue;
    const { hash, size, modified, date } = print;
    prints[id] = typeof date === 'number' ? { hash, size, modified, date } : { hash, size, modified };
  }
  return prints;
}

export function renameFingerprints(prints: Fingerprints, rename: (id: string) => string): Fingerprints {
  const entries = Object.entries(prints);
  if (entries.every(([id]) => rename(id) === id)) return prints;
  return Object.fromEntries(entries.map(([id, print]) => [rename(id), print]));
}

/** Empreintes des seuls fichiers encore rangés quelque part. */
export function keepFingerprints(prints: Fingerprints, ids: ReadonlySet<string>): Fingerprints {
  const entries = Object.entries(prints);
  const kept = entries.filter(([id]) => ids.has(id));
  return kept.length === entries.length ? prints : Object.fromEntries(kept);
}

export const isCurrent = (print: Fingerprint | undefined, item: MediaItem) => print !== undefined && print.size === item.size && print.modified === item.lastModified;

/**
 * Le contenu a changé : est-ce toujours la même photo, retouchée ou complétée ? Oui si la prise de vue
 * est la même. Sinon (« unsure »), le fichier d'origine est peut-être ailleurs, et un autre a pris son nom.
 */
export function changeOf(print: Fingerprint, item: MediaItem): 'same' | 'unsure' | 'other' {
  const date = item.hasCaptureDate ? item.date.getTime() : undefined;
  if (date === undefined || print.date === undefined) return 'unsure';
  if (date === print.date) return 'same';
  return Math.abs(date - print.date) <= DATE_TOLERANCE_MS ? 'unsure' : 'other';
}

/** Dossier lu en entier pendant la session, et ce qui n'a pas pu l'être. */
export interface ReadDir {
  unreadable: readonly string[];
  failed: ReadonlySet<string>;
}

/** Si ce fichier n'est pas dans la bibliothèque, est-on sûr qu'il n'est plus à sa place ? */
export function wasRead(id: string, dirs: ReadonlyMap<string, ReadDir>): boolean {
  for (const [dir, { unreadable, failed }] of dirs) {
    if (isUnder(id, dir) && !failed.has(id) && !unreadable.some((part) => isUnder(id, part))) return true;
  }
  return false;
}

export interface LostFile {
  id: string;
  print: Fingerprint;
  /** Où le chercher ; partout par défaut. */
  within?: readonly string[];
}

const canBe = (lost: LostFile, item: MediaItem) => item.size === lost.print.size && (!lost.within || lost.within.some((dir) => isUnder(item.id, dir)));

/** Fichiers à comparer : ceux qui ont la même taille qu'un fichier perdu. */
export function candidatesFor(lost: readonly LostFile[], items: readonly MediaItem[]): MediaItem[] {
  if (lost.length === 0) return [];
  const sizes = new Set(lost.map(({ print }) => print.size));
  const ids = new Set(lost.map(({ id }) => id));
  return items.filter((item) => sizes.has(item.size) && !ids.has(item.id));
}

const fold = (name: string) => name.normalize('NFC').toLowerCase();

/**
 * Entre plusieurs copies identiques : même nom d'abord, puis même date de modification (un fichier
 * déplacé la garde), puis pas encore rangée, puis même dossier.
 */
function likeness(lost: LostFile, item: MediaItem, tracked: ReadonlySet<string>): number {
  const parts = lost.id.split('/').slice(0, -1);
  const shared = parts.filter((part, index) => part === item.id.split('/')[index]).length;
  const sameDate = Math.abs(lost.print.modified - item.lastModified) <= 2000;
  return (fold(basename(lost.id)) === fold(item.name) ? 16 : 0) + (sameDate ? 8 : 0) + (tracked.has(item.id) ? 0 : 4) + (rootOf(lost.id) === item.root ? 2 : 0) + shared / (parts.length + 1);
}

/**
 * Nouvelle place des fichiers perdus : ancien identifiant, nouvel identifiant. Deux fichiers perdus
 * identiques prennent deux copies différentes tant qu'il y en a ; sinon, ils se rejoignent.
 */
export function matchLostFiles(
  lost: readonly LostFile[],
  candidates: readonly MediaItem[],
  hashes: ReadonlyMap<string, string>,
  tracked: ReadonlySet<string>,
): Map<string, string> {
  const byHash = new Map<string, MediaItem[]>();
  for (const item of candidates) {
    const hash = hashes.get(item.id);
    if (hash) byHash.set(hash, [...(byHash.get(hash) ?? []), item]);
  }
  const pairs = lost
    .flatMap((file) => (byHash.get(file.print.hash) ?? []).filter((item) => canBe(file, item)).map((item) => ({ from: file.id, to: item.id, score: likeness(file, item, tracked) })))
    .sort((a, b) => b.score - a.score || (a.to < b.to ? -1 : 1));
  const links = new Map<string, string>();
  const taken = new Set<string>();
  for (const { from, to } of pairs) {
    if (links.has(from) || taken.has(to)) continue;
    links.set(from, to);
    taken.add(to);
  }
  for (const { from, to } of pairs) if (!links.has(from)) links.set(from, to);
  return links;
}
