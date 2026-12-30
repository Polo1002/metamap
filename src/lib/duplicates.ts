import type { MediaItem } from '../types';
import { isAlreadySorted, isNamedByUser } from './organize/plan';
import { preferredRank } from './folderRules';
import { basename, dirname, volumeOf } from './paths';

/**
 * Doublons : fichiers au contenu identique, quel que soit leur nom ou leur dossier. Seuls les fichiers
 * de même taille sont comparés : le contenu n'est lu que pour eux (voir duplicateSearch.ts).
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
export function sameSizeCandidates(items: readonly MediaItem[]): MediaItem[][] {
  const bySize = new Map<string, MediaItem[]>();
  const seen = new Set<string>();
  for (const item of items) {
    if (item.size <= 0) continue;
    // Un même fichier affiché deux fois n'est pas une copie : l'effacer « en trop » le perdrait.
    if (item.file.path) {
      if (seen.has(item.file.path)) continue;
      seen.add(item.file.path);
    }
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

/** Les groupes qui font perdre le plus de place d'abord. */
export const byWastedBytes = (a: DuplicateGroup, b: DuplicateGroup) => wastedBytes(b) - wastedBytes(a) || (a.key < b.key ? -1 : 1);

/**
 * Doublons parmi les candidats, d'après les empreintes (absente ou nulle : fichier non comparé ou
 * illisible, laissé de côté).
 */
export function groupByFingerprint(candidates: readonly MediaItem[][], fingerprints: ReadonlyMap<string, string | null>): DuplicateGroup[] {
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
  return groups.sort(byWastedBytes);
}

/**
 * Groupes trouvés plus tôt, d'après la bibliothèque du moment : une copie mise à la corbeille, partie
 * ou modifiée depuis en sort.
 */
export function currentGroups(groups: readonly DuplicateGroup[], items: readonly MediaItem[]): DuplicateGroup[] {
  const known = new Map(items.map((item) => [item.id, item]));
  return groups.flatMap((group) => {
    const left = group.items.flatMap((item) => {
      const now = known.get(item.id);
      return now && now.size === item.size && now.lastModified === item.lastModified ? [now] : [];
    });
    return left.length > 1 ? [{ ...group, items: left }] : [];
  });
}

/** « IMG_1 (1).jpg », « IMG_1 copie.jpg », « IMG_1 copy 2.jpg », « IMG_1-copie.jpg ». */
const COPY_MARKER = /(?:\s\(\d+\)|[\s_-](?:copie|copy)(?:\s?\d+)?)$/i;

export function looksLikeCopy(name: string): boolean {
  return COPY_MARKER.test(name.replace(/\.[^.]+$/, ''));
}

/** Infinity − Infinity ne se compare pas. */
const compareRanks = (a: number, b: number) => (a === b ? 0 : a < b ? -1 : 1);

/** Ce que le dossier dit de la photo : « 20190420_Bruges » mieux que « Vacances », mieux que « DCIM ». */
function folderRank(dir: string): number {
  if (isAlreadySorted(dir)) return 0;
  return isNamedByUser(basename(dir)) ? 1 : 2;
}

/**
 * Copie à garder : celle d'un dossier prioritaire (`preferred`, le premier d'abord), puis celle qui a un
 * fichier d'informations à côté d'elle (« .xmp », « .aae »…), celle du dossier le plus parlant, celle dont
 * le nom n'a pas l'air d'une copie, la moins enfouie dans les dossiers, et enfin la première par ordre
 * alphabétique.
 *
 * Favoris, albums et dates ne comptent pas : ils passent sur la copie gardée (voir duplicateMerge.ts). Et
 * la photo et la vidéo d'une Live Photo, choisies chacune de leur côté, restent ainsi dans le même dossier.
 */
export function pickKeeper(group: DuplicateGroup, hasCompanions: (id: string) => boolean = () => false, preferred: readonly string[] = []): MediaItem {
  const depth = (item: MediaItem) => item.id.split('/').length;
  return [...group.items].sort(
    (a, b) =>
      compareRanks(preferredRank(a.id, preferred), preferredRank(b.id, preferred)) ||
      Number(hasCompanions(b.id)) - Number(hasCompanions(a.id)) ||
      folderRank(dirname(a.id)) - folderRank(dirname(b.id)) ||
      Number(looksLikeCopy(a.name)) - Number(looksLikeCopy(b.name)) ||
      depth(a) - depth(b) ||
      byId(a, b),
  )[0];
}
