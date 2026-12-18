import type { MediaItem } from '../types';
import { hasLocation } from './library';
import { cameraLabel } from './metadataParsers';

/** Filtres rapides de la galerie (pastilles), appliqués à la vue en cours. */
export interface QuickFilters {
  kind: 'image' | 'video' | null;
  favorites: boolean;
  location: 'with' | 'without' | null;
  camera: string | null;
}

export const NO_FILTERS: QuickFilters = { kind: null, favorites: false, location: null, camera: null };

export const UNKNOWN_CAMERA = 'Appareil inconnu';

export const hasFilters = (filters: QuickFilters) =>
  filters.kind !== null || filters.favorites || filters.location !== null || filters.camera !== null;

export const itemCamera = (item: MediaItem) => cameraLabel(item.make, item.model) ?? UNKNOWN_CAMERA;

export function applyFilters(items: MediaItem[], filters: QuickFilters, favorites: ReadonlySet<string>): MediaItem[] {
  if (!hasFilters(filters)) return items;
  return items.filter(
    (item) =>
      (filters.kind === null || item.kind === filters.kind) &&
      (!filters.favorites || favorites.has(item.id)) &&
      (filters.location === null || hasLocation(item) === (filters.location === 'with')) &&
      (filters.camera === null || itemCamera(item) === filters.camera),
  );
}

export interface FilterCounts {
  images: number;
  videos: number;
  favorites: number;
  located: number;
  unlocated: number;
  /** Appareils, du plus représenté au moins représenté ; « Appareil inconnu » en dernier. */
  cameras: Array<{ name: string; count: number }>;
}

/** Nombre d'éléments de la vue pour chaque pastille. */
export function countFilters(items: MediaItem[], favorites: ReadonlySet<string>): FilterCounts {
  const counts: FilterCounts = { images: 0, videos: 0, favorites: 0, located: 0, unlocated: 0, cameras: [] };
  const cameras = new Map<string, number>();
  for (const item of items) {
    if (item.kind === 'video') counts.videos++;
    else counts.images++;
    if (favorites.has(item.id)) counts.favorites++;
    if (hasLocation(item)) counts.located++;
    else counts.unlocated++;
    const camera = itemCamera(item);
    cameras.set(camera, (cameras.get(camera) ?? 0) + 1);
  }
  counts.cameras = Array.from(cameras, ([name, count]) => ({ name, count })).sort(
    (a, b) => Number(a.name === UNKNOWN_CAMERA) - Number(b.name === UNKNOWN_CAMERA) || b.count - a.count || a.name.localeCompare(b.name, 'fr'),
  );
  return counts;
}
