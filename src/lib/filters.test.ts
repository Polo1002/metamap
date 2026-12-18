import { describe, expect, it } from 'vitest';
import type { MediaItem } from '../types';
import { applyFilters, countFilters, hasFilters, NO_FILTERS, UNKNOWN_CAMERA } from './filters';

const item = (id: string, extra: Partial<MediaItem> = {}) => ({ id, kind: 'image', name: `${id}.jpg`, ...extra }) as MediaItem;

const items = [
  item('a', { make: 'Apple', model: 'iPhone 15', lat: 48.8, lon: 2.3 }),
  item('b', { make: 'Apple', model: 'iPhone 15' }),
  item('c', { kind: 'video', make: 'SONY', model: 'ILCE-7M3', lat: 45.7, lon: 4.8 }),
  item('d', { kind: 'video' }),
];
const favorites = new Set(['b', 'c']);
const ids = (list: MediaItem[]) => list.map((entry) => entry.id);

describe('applyFilters', () => {
  it('ne change rien sans filtre', () => {
    expect(hasFilters(NO_FILTERS)).toBe(false);
    expect(applyFilters(items, NO_FILTERS, favorites)).toBe(items);
  });

  it('combine type, favoris, lieu et appareil', () => {
    expect(ids(applyFilters(items, { ...NO_FILTERS, kind: 'video' }, favorites))).toEqual(['c', 'd']);
    expect(ids(applyFilters(items, { ...NO_FILTERS, favorites: true }, favorites))).toEqual(['b', 'c']);
    expect(ids(applyFilters(items, { ...NO_FILTERS, location: 'without' }, favorites))).toEqual(['b', 'd']);
    expect(ids(applyFilters(items, { ...NO_FILTERS, camera: 'Apple iPhone 15', location: 'with' }, favorites))).toEqual(['a']);
    expect(ids(applyFilters(items, { ...NO_FILTERS, camera: UNKNOWN_CAMERA }, favorites))).toEqual(['d']);
  });
});

describe('countFilters', () => {
  it('compte chaque pastille et range les appareils, l’inconnu en dernier', () => {
    const counts = countFilters(items, favorites);
    expect(counts).toMatchObject({ images: 2, videos: 2, favorites: 2, located: 2, unlocated: 2 });
    expect(counts.cameras).toEqual([
      { name: 'Apple iPhone 15', count: 2 },
      { name: 'SONY ILCE-7M3', count: 1 },
      { name: UNKNOWN_CAMERA, count: 1 },
    ]);
  });
});
