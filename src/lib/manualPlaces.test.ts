import { describe, expect, it } from 'vitest';
import type { MediaItem } from '../types';
import { parseCities } from './places';
import { applyManualPlaces, formatGap, renamePlaceIds, searchCities, snapshotPlaces, suggestPlaces, validateManualPlaces, withPlaces } from './manualPlaces';

const item = (id: string, extra: Partial<MediaItem> = {}) => ({ id, hasCaptureDate: true, date: new Date('2024-07-14T12:00:00'), ...extra }) as MediaItem;
const at = (time: string) => new Date(`2024-07-14T${time}`);

describe('validateManualPlaces', () => {
  it('garde les coordonnées valables et écarte le reste', () => {
    expect(validateManualPlaces({ a: { lat: 45.7, lon: 4.8 }, b: { lat: 95, lon: 0 }, c: { lat: '1', lon: 2 }, d: null })).toEqual({ a: { lat: 45.7, lon: 4.8 } });
    expect(validateManualPlaces([])).toBeUndefined();
  });
});

describe('applyManualPlaces', () => {
  it('ajoute le lieu et le signale, sans toucher aux autres éléments', () => {
    const items = [item('a'), item('b', { lat: 1, lon: 2 })];
    expect(applyManualPlaces(items, {})).toBe(items);
    const placed = applyManualPlaces(items, { b: { lat: 45.7, lon: 4.8 } });
    expect(placed[0]).toBe(items[0]);
    expect(placed[1]).toMatchObject({ lat: 45.7, lon: 4.8, manualPlace: true });
  });

  it('se défait avec la photo des lieux d’avant', () => {
    const places = { a: { lat: 1, lon: 1 } };
    const before = snapshotPlaces(places, ['a', 'b']);
    const changed = withPlaces(places, [
      ['a', { lat: 2, lon: 2 }],
      ['b', { lat: 3, lon: 3 }],
    ]);
    expect(withPlaces(changed, before)).toEqual(places);
  });

  it('suit un dossier renommé', () => {
    const places = { 'Photos/a.jpg': { lat: 1, lon: 1 } };
    expect(renamePlaceIds(places, (id) => id.replace('Photos/', 'Photos (Disque)/'))).toEqual({ 'Photos (Disque)/a.jpg': { lat: 1, lon: 1 } });
    expect(renamePlaceIds(places, (id) => id)).toBe(places);
  });
});

describe('suggestPlaces', () => {
  it('propose le lieu des photos prises peu avant ou après, sans doublon', () => {
    const target = item('cible', { date: at('12:00:00') });
    const items = [
      target,
      item('loin', { date: new Date('2024-07-15T09:00:00'), lat: 10, lon: 10 }),
      item('avant', { date: at('11:48:00'), lat: 45.764, lon: 4.8357 }),
      item('meme-lieu', { date: at('11:40:00'), lat: 45.7645, lon: 4.8359 }),
      item('apres', { date: at('14:05:00'), lat: 45.9, lon: 6.1 }),
      item('sans-date', { date: at('12:01:00'), hasCaptureDate: false, lat: 1, lon: 1 }),
    ];
    const suggestions = suggestPlaces(target, items);
    expect(suggestions.map((suggestion) => suggestion.from.id)).toEqual(['avant', 'apres']);
    expect(suggestions[0].minutes).toBe(-12);
    expect(suggestPlaces({ ...target, hasCaptureDate: false }, items)).toEqual([]);
  });

  it('écrit l’écart de temps', () => {
    expect(formatGap(-12)).toBe('12 min avant');
    expect(formatGap(125)).toBe('2 h 05 après');
    expect(formatGap(60)).toBe('1 h après');
    expect(formatGap(0)).toBe('à la même minute');
  });
});

describe('searchCities', () => {
  const index = parseCities(['Saint-Étienne\tFR\t45434\t4390\t171', 'Saint-Malo\tFR\t48649\t-2025\t46', 'Lyon\tFR\t45748\t4847\t516', 'Villeurbanne\tFR\t45767\t4880\t150'].join('\n'));

  it('trouve sans accents ni tirets, les plus peuplées d’abord', () => {
    expect(searchCities(index, 'saint etienne').map((city) => city.name)).toEqual(['Saint-Étienne']);
    expect(searchCities(index, 'saint').map((city) => city.name)).toEqual(['Saint-Étienne', 'Saint-Malo']);
    expect(searchCities(index, 'urban').map((city) => city.name)).toEqual(['Villeurbanne']);
    expect(searchCities(index, 'l')).toEqual([]);
    expect(searchCities(index, 'lyon')[0]).toMatchObject({ name: 'Lyon', country: 'FR', lat: 45.748, lon: 4.847 });
  });
});
