import type { MediaItem } from '../types';
import { volumeOf } from './paths';

/**
 * Doublons : fichiers au contenu identique, octet pour octet (même empreinte SHA-256), quel que soit
 * leur nom ou leur dossier. Seuls les fichiers de même taille sont comparés : le contenu n'est lu
 * que pour eux.
 *
 * Chaque disque est traité à part : une copie sur un autre disque est peut-être une sauvegarde, elle
 * n'est jamais proposée à la corbeille.
 */

export interface DuplicateGroup {
  /** Taille, empreinte et disque : identifiant stable du groupe. */
  key: string;
  /** Copies, rangées par chemin. */
  items: MediaItem[];
}

/** Groupes d'éléments de même taille sur un même disque : les seuls qui peuvent être des doublons. */
export function sameSizeCandidates(items: MediaItem[]): MediaItem[][] {
  const bySize = new Map<string, MediaItem[]>();
  for (const item of items) {
    if (item.size <= 0) continue;
    const key = `${item.size}:${volumeOf(item.file.path)}`;
    const group = bySize.get(key);
    if (group) group.push(item);
    else bySize.set(key, [item]);
  }
  return [...bySize.values()].filter((group) => group.length > 1);
}

/** Les éléments sont-ils répartis sur plusieurs disques ? */
export const onSeveralVolumes = (items: readonly MediaItem[]) => items.some((item) => volumeOf(item.file.path) !== volumeOf(items[0].file.path));

/** Place perdue par un groupe : toutes les copies sauf une. */
export const wastedBytes = (group: DuplicateGroup) => group.items[0].size * (group.items.length - 1);

const byId = (a: MediaItem, b: MediaItem) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Doublons parmi les candidats, d'après les empreintes (absente ou nulle : fichier non comparé ou
 * illisible, laissé de côté). Les groupes qui font perdre le plus de place d'abord.
 */
export function groupByFingerprint(candidates: MediaItem[][], fingerprints: ReadonlyMap<string, string | null>): DuplicateGroup[] {
  const groups: DuplicateGroup[] = [];
  for (const sameSize of candidates) {
    const byHash = new Map<string, MediaItem[]>();
    for (const item of sameSize) {
      const hash = fingerprints.get(item.id);
      if (!hash) continue;
      const group = byHash.get(hash);
      if (group) group.push(item);
      else byHash.set(hash, [item]);
    }
    for (const [hash, items] of byHash) {
      if (items.length > 1) groups.push({ key: `${items[0].size}:${hash}:${volumeOf(items[0].file.path)}`, items: [...items].sort(byId) });
    }
  }
  return groups.sort((a, b) => wastedBytes(b) - wastedBytes(a) || (a.key < b.key ? -1 : 1));
}

/** « IMG_1 (1).jpg », « IMG_1 copie.jpg », « IMG_1 copy 2.jpg », « IMG_1-copie.jpg ». */
const COPY_MARKER = /(?:\s\(\d+\)|[\s_-](?:copie|copy)(?:\s?\d+)?)$/i;

export function looksLikeCopy(name: string): boolean {
  return COPY_MARKER.test(name.replace(/\.[^.]+$/, ''));
}

export interface KeepContext {
  favorites: ReadonlySet<string>;
  /** Éléments rangés dans au moins un album. */
  inAlbums: ReadonlySet<string>;
}

/**
 * Copie à garder : celle qui est en favori ou dans un album, puis celle dont le nom n'a pas l'air
 * d'une copie, puis la moins enfouie dans les dossiers, la plus ancienne, et enfin la première par
 * ordre alphabétique.
 */
export function pickKeeper(group: DuplicateGroup, context: KeepContext): MediaItem {
  const valued = (item: MediaItem) => (context.favorites.has(item.id) || context.inAlbums.has(item.id) ? 0 : 1);
  const depth = (item: MediaItem) => item.id.split('/').length;
  return [...group.items].sort(
    (a, b) =>
      valued(a) - valued(b) ||
      Number(looksLikeCopy(a.name)) - Number(looksLikeCopy(b.name)) ||
      depth(a) - depth(b) ||
      a.lastModified - b.lastModified ||
      byId(a, b),
  )[0];
}
