import type { PreparationItem } from '../platform/desktop';
import type { MediaItem } from '../types';

/**
 * Tailles des vignettes, et ordre dans lequel l'application Mac les prépare à l'avance.
 */

/** Hauteur cible : rangées de 190 px affichées nettes sur écran haute densité. */
export const TARGET_HEIGHT = 400;
export const MAX_WIDTH = 1600;

/** Côté le plus long demandé à macOS pour une vignette de TARGET_HEIGHT pixels de haut. */
function nativeMaxPixelSize(item: MediaItem): number {
  if (item.width > 0 && item.height > 0) {
    const longest = Math.max(item.width, item.height);
    return Math.min(MAX_WIDTH, Math.max(TARGET_HEIGHT, (TARGET_HEIGHT * longest) / item.height));
  }
  return 600;
}

/** Taille demandée à macOS, la même pour l'affichage et pour la préparation à l'avance. */
export function nativeThumbnailSize(item: MediaItem): number {
  return Math.round(nativeMaxPixelSize(item));
}

/**
 * Ordre de préparation : d'abord la vue affichée, dans son ordre, puis toute la bibliothèque de la
 * plus récente à la plus ancienne ; sans doublon.
 */
export function preparationOrder(library: readonly MediaItem[], first: readonly MediaItem[]): MediaItem[] {
  const seen = new Set<string>();
  const order: MediaItem[] = [];
  const add = (item: MediaItem) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    order.push(item);
  };
  first.forEach(add);
  [...library].sort((a, b) => b.date.getTime() - a.date.getTime()).forEach(add);
  return order;
}

/** Application Mac : liste à préparer, sans les fichiers sans chemin. */
export function preparationList(library: readonly MediaItem[], first: readonly MediaItem[]): PreparationItem[] {
  return preparationOrder(library, first).flatMap((item): PreparationItem[] => {
    const { path, size, lastModified } = item.file;
    return path ? [[path, nativeThumbnailSize(item), size, lastModified]] : [];
  });
}
