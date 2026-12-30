import type { MediaItem } from '../types';
import type { ItemGroup } from './library';

/**
 * Mise en page de la galerie calculée d'avance : rangées de vignettes de même hauteur, titres des
 * groupes, et position de chacun. La galerie n'affiche ensuite que les blocs proches de l'écran,
 * quelle que soit la taille de la bibliothèque.
 */

/** Espace entre deux vignettes, et entre deux rangées. */
export const TILE_GAP = 4;
/** Titre d'un groupe (« Mars 2024 ») et marge sous le titre. */
export const HEADER_HEIGHT = 28;
export const HEADER_GAP = 12;
/** Espace entre deux groupes. */
export const GROUP_GAP = 32;
/** Marge au-dessus et au-dessous d'un titre dans sa bande, qui reste en haut pendant le défilement. */
export const TITLE_PAD = 10;

const MIN_RATIO = 0.4;
const MAX_RATIO = 3.2;
const DEFAULT_RATIO = 4 / 3;

export type GalleryBlock =
  | {
      kind: 'header';
      key: string;
      /** Clé du groupe : « 2024-03 » pour un mois. */
      groupKey: string;
      top: number;
      height: number;
      label: string;
      count: number;
      items: MediaItem[];
    }
  | { kind: 'row'; key: string; top: number; height: number; items: MediaItem[]; last: boolean };

export interface GalleryLayout {
  blocks: GalleryBlock[];
  height: number;
}

/** Proportions d'une vignette (largeur / hauteur), bornées pour les panoramas et les images très hautes. */
export function tileRatio(size: { width: number; height: number }, fallback?: { width: number; height: number } | null): number {
  const known = size.width > 0 && size.height > 0 ? size.width / size.height : null;
  const backup = fallback && fallback.width > 0 && fallback.height > 0 ? fallback.width / fallback.height : null;
  return Math.min(Math.max(known ?? backup ?? DEFAULT_RATIO, MIN_RATIO), MAX_RATIO);
}

/** Largeur d'une vignette avant étirement de sa rangée ; une vignette en hauteur ne dépasse pas la moitié de la largeur. */
export function tileBasis(ratio: number, rowHeight: number, width: number): number {
  return Math.min(ratio * rowHeight, ratio >= 1 ? width : width / 2);
}

/** Découpe une suite de vignettes en rangées qui tiennent dans la largeur disponible. */
export function splitRows(items: MediaItem[], width: number, rowHeight: number): MediaItem[][] {
  const rows: MediaItem[][] = [];
  let row: MediaItem[] = [];
  let used = 0;
  for (const item of items) {
    const basis = tileBasis(tileRatio(item), rowHeight, width);
    const needed = row.length === 0 ? basis : used + TILE_GAP + basis;
    if (row.length > 0 && needed > width) {
      rows.push(row);
      row = [item];
      used = basis;
    } else {
      row.push(item);
      used = needed;
    }
  }
  if (row.length > 0) rows.push(row);
  return rows;
}

export function layoutGallery(groups: ItemGroup[], width: number, rowHeight: number): GalleryLayout {
  const blocks: GalleryBlock[] = [];
  if (width <= 0) return { blocks, height: 0 };

  let top = 0;
  groups.forEach((group, groupIndex) => {
    if (groupIndex > 0) top += GROUP_GAP;
    if (group.label) {
      blocks.push({
        kind: 'header',
        key: `${group.key}:titre`,
        groupKey: group.key,
        top,
        height: HEADER_HEIGHT,
        label: group.label,
        count: group.items.length,
        items: group.items,
      });
      top += HEADER_HEIGHT + HEADER_GAP;
    }
    const rows = splitRows(group.items, width, rowHeight);
    rows.forEach((items, rowIndex) => {
      if (rowIndex > 0) top += TILE_GAP;
      blocks.push({ kind: 'row', key: `${group.key}:${rowIndex}`, top, height: rowHeight, items, last: rowIndex === rows.length - 1 });
      top += rowHeight;
    });
  });
  return { blocks, height: top };
}

/** Indice du premier bloc qui descend sous `y`. */
function firstBlockBelow(blocks: GalleryBlock[], y: number): number {
  let low = 0;
  let high = blocks.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (blocks[middle].top + blocks[middle].height <= y) low = middle + 1;
    else high = middle;
  }
  return low;
}

export type HeaderBlock = Extract<GalleryBlock, { kind: 'header' }>;

/** Titres des groupes, dans l'ordre. */
export function headerBlocks(layout: GalleryLayout): HeaderBlock[] {
  return layout.blocks.filter((block): block is HeaderBlock => block.kind === 'header');
}

/** Indice du dernier titre placé au-dessus de `y` (ou -1). */
export function headerAt(headers: HeaderBlock[], y: number): number {
  let low = 0;
  let high = headers.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (headers[middle].top <= y) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** Hauteur où la bande de chaque titre peut glisser : jusqu'à celle du titre suivant, qui la pousse. */
export function titleSpans(layout: GalleryLayout): number[] {
  const headers = headerBlocks(layout);
  return headers.map((header, index) => (headers[index + 1] ? headers[index + 1].top - TITLE_PAD : layout.height) - (header.top - TITLE_PAD));
}

/** Blocs qui croisent la bande [top, bottom] : indices de début (inclus) et de fin (exclue). */
export function blocksBetween(layout: GalleryLayout, top: number, bottom: number): [number, number] {
  const { blocks } = layout;
  const start = firstBlockBelow(blocks, top);
  let end = start;
  while (end < blocks.length && blocks[end].top < bottom) end += 1;
  return [start, end];
}
