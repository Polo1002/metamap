import { describe, expect, it } from 'vitest';
import type { MediaItem } from '../types';
import { keepMarks, markOf, matchesMark, renameMarks, validateMarks, withMarks } from './fileMarks';

const photo = (size: number, date?: string) =>
  ({ id: 'DCIM/IMG_0001.JPG', size, hasCaptureDate: date !== undefined, date: new Date(date ?? '2026-01-01T00:00:00Z') }) as MediaItem;

describe('repères de la corbeille', () => {
  const trashed = markOf(photo(1000, '2024-07-14T10:00:00Z'));

  it('reconnaît le même fichier, même retouché ou lu dans un autre fuseau horaire', () => {
    expect(matchesMark(photo(1000, '2024-07-14T10:00:00Z'), trashed)).toBe(true);
    expect(matchesMark(photo(1234, '2024-07-14T10:00:00Z'), trashed)).toBe(true);
    expect(matchesMark(photo(1000, '2024-07-14T21:00:00Z'), trashed)).toBe(true);
  });

  it('écarte la photo d’une autre carte qui porte le même nom', () => {
    expect(matchesMark(photo(2000, '2025-12-24T20:00:00Z'), trashed)).toBe(false);
    // Même poids par hasard : la prise de vue tranche.
    expect(matchesMark(photo(1000, '2025-12-24T20:00:00Z'), trashed)).toBe(false);
  });

  it('sans date de prise de vue, la taille décide', () => {
    const undated = markOf(photo(1000));
    expect(undated).toEqual({ size: 1000 });
    expect(matchesMark(photo(1000), undated)).toBe(true);
    expect(matchesMark(photo(1001), undated)).toBe(false);
    expect(matchesMark(photo(1001, '2024-07-14T10:00:00Z'), undated)).toBe(false);
  });

  it('se complètent, se renomment et se nettoient', () => {
    const marks = withMarks({ 'A/x.jpg': { size: 1 } }, [photo(1000)]);
    expect(Object.keys(marks)).toEqual(['A/x.jpg', 'DCIM/IMG_0001.JPG']);
    expect(keepMarks(marks, new Set(['A/x.jpg']))).toEqual({ 'A/x.jpg': { size: 1 } });
    expect(renameMarks(marks, (id) => `Carte/${id}`)).toHaveProperty(['Carte/A/x.jpg'], { size: 1 });
  });

  it('ignore ce qui est abîmé dans le fichier enregistré', () => {
    expect(validateMarks([1, 2])).toBeUndefined();
    expect(validateMarks({ a: { size: 1, date: 2 }, b: { size: '1' }, c: null, d: { size: 3, date: 'x' } })).toEqual({ a: { size: 1, date: 2 }, d: { size: 3 } });
  });
});
