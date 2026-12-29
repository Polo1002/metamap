import { isUnder } from '../paths';
import { familyOf, fold, isCompanion, isFolderFile, isPhotoOrVideo } from './fileNames';

/**
 * Quels dossiers peut-on ranger ? Seulement ceux qui ne contiennent, sous-dossiers compris, que des
 * photos, des vidéos et leurs informations. Un seul autre fichier (facture, projet, musique…) suffit à
 * écarter un dossier : ses photos y sont sans doute pour une raison.
 */

/** Contenu d'un dossier, tel que l'application Mac le lit (`rel` vide : le dossier choisi). */
export interface FolderNames {
  rel: string;
  files: string[];
  folders: string[];
  /** Faux si une partie du dossier n'a pas pu être lue. */
  complete: boolean;
}

export interface FolderListing {
  folders: FolderNames[];
  /** Dossiers voisins du « DCIM » où se trouve le dossier choisi (vide sinon). */
  beside: string[];
}

/** other : autres fichiers ; card : carte d'appareil photo ; closed : paquet ou dossier réservé au système ; unreadable : illisible. */
export type BlockReason = 'other' | 'card' | 'closed' | 'unreadable';

export interface Block {
  reason: BlockReason;
  /** Dossier en cause. */
  rel: string;
  /** Nombre de fichiers en cause, et l'un d'eux. */
  count: number;
  example?: string;
}

export interface FolderCheck {
  rel: string;
  /** Photos et vidéos, sous-dossiers compris. */
  media: number;
  /** Ce qui empêche de ranger ce dossier ; vide s'il est réservé aux photos. */
  blocks: Block[];
}

const joinRel = (rel: string, name: string) => (rel ? `${rel}/${name}` : name);

/** Structure imposée des cartes et des caméscopes : la défaire rend les vidéos illisibles par l'appareil. */
const CAMERA_FOLDERS = new Set(['avchd', 'bdmv', 'avf_info', 'mp_root', 'm4root', 'xdroot', 'clpr']);

function isCard(folders: readonly string[]): boolean {
  const names = new Set(folders.map(fold));
  if ([...names].some((name) => CAMERA_FOLDERS.has(name))) return true;
  return names.has('dcim') && (names.has('private') || names.has('misc'));
}

/** Examine le dossier choisi et tous ses sous-dossiers, chacun avec ce qu'il contient. */
export function checkFolders(listing: readonly FolderNames[], beside: readonly string[] = []): Map<string, FolderCheck> {
  const listed = new Set(listing.map((folder) => folder.rel));
  const checks = new Map<string, FolderCheck>(listing.map((folder) => [folder.rel, { rel: folder.rel, media: 0, blocks: [] }]));

  for (const folder of listing) {
    const media = folder.files.filter(isPhotoOrVideo);
    const families = new Set(media.map(familyOf));
    const others = folder.files.filter((name) => !isPhotoOrVideo(name) && !isFolderFile(name) && !isCompanion(name, families));
    // Un sous-dossier vu mais pas parcouru est un paquet (Photothèque…) ou un dossier du système.
    const closed = folder.folders.filter((name) => !listed.has(joinRel(folder.rel, name)));

    const blocks: Block[] = [];
    if (!folder.complete) blocks.push({ reason: 'unreadable', rel: folder.rel, count: 1 });
    if (isCard(folder.folders) || (folder.rel === '' && isCard(beside))) blocks.push({ reason: 'card', rel: folder.rel, count: 1 });
    if (closed.length > 0) blocks.push({ reason: 'closed', rel: folder.rel, count: closed.length, example: closed[0] });
    if (others.length > 0) blocks.push({ reason: 'other', rel: folder.rel, count: others.length, example: others[0] });

    // Ce que contient un dossier vaut aussi pour ceux qui le contiennent.
    for (let rel: string | null = folder.rel; rel !== null; rel = rel === '' ? null : rel.slice(0, Math.max(0, rel.lastIndexOf('/')))) {
      const check = checks.get(rel);
      if (check) {
        check.media += media.length;
        check.blocks.push(...blocks);
      }
    }
  }
  return checks;
}

/** Une carte d'appareil protège tout ce qu'elle contient : son dossier DCIM aussi. */
const inCard = (rel: string, cards: readonly string[]) => cards.some((card) => card === '' || isUnder(rel, card));

/** Les plus grands dossiers réservés aux photos : aucun n'est dans un autre. */
export function reservedFolders(checks: ReadonlyMap<string, FolderCheck>): FolderCheck[] {
  const cards = [...checks.values()].flatMap((check) => check.blocks.filter((block) => block.reason === 'card').map((block) => block.rel));
  const found: FolderCheck[] = [];
  const sorted = [...checks.values()].sort((a, b) => a.rel.split('/').length - b.rel.split('/').length || a.rel.localeCompare(b.rel, 'fr'));
  for (const check of sorted) {
    if (check.media === 0 || check.blocks.length > 0 || inCard(check.rel, cards)) continue;
    if (found.some((parent) => parent.rel === '' || isUnder(check.rel, parent.rel))) continue;
    found.push(check);
  }
  return found.sort((a, b) => a.rel.localeCompare(b.rel, 'fr', { numeric: true }));
}
