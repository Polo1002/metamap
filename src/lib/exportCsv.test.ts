import { describe, expect, it } from 'vitest';
import type { MediaItem } from '../types';
import { buildCsv, csvCell, csvFileName, formatCsvDate } from './exportCsv';
import { parseCities } from './places';

const photo = {
  id: 'Photos/IMG_1.HEIC',
  name: 'IMG_1.HEIC',
  dir: 'Photos/2026',
  root: 'Photos',
  file: { path: '/Users/moi/Photos/2026/IMG_1.HEIC' },
  ext: 'heic',
  kind: 'image',
  date: new Date(2026, 2, 19, 15, 46, 2),
  hasCaptureDate: true,
  size: 2_345_678,
  width: 4032,
  height: 3024,
  make: 'Apple',
  model: 'iPhone 8',
  lens: 'iPhone 8 back camera 6.86mm f/1.78',
  settings: ['f/1,8', '1/120 s', 'ISO 64'],
  lat: 48.928051,
  lon: 2.396271,
} as unknown as MediaItem;

describe('csvCell', () => {
  it('échappe séparateurs, guillemets et formules', () => {
    expect(csvCell('simple')).toBe('simple');
    expect(csvCell('a;b')).toBe('"a;b"');
    expect(csvCell('dit "oui"')).toBe('"dit ""oui"""');
    expect(csvCell('=SOMME(A1)')).toBe("'=SOMME(A1)");
    expect(csvCell(undefined)).toBe('');
  });
});

describe('buildCsv', () => {
  it('écrit une ligne par élément avec les informations lisibles', () => {
    const cities = parseCities('La Courneuve\tFR\t48928\t2396\t37');
    const csv = buildCsv([photo], { favorites: new Set([photo.id]), albums: [{ id: 'a', name: 'Noël', mediaIds: [photo.id] }], cities });
    expect(csv.startsWith('\uFEFFNom;Dossier;Chemin;Type')).toBe(true);
    const [, row] = csv.trim().split('\r\n');
    expect(row.split(';')).toEqual([
      'IMG_1.HEIC',
      'Photos/2026',
      '/Users/moi/Photos/2026/IMG_1.HEIC',
      'Photo',
      'HEIC',
      '2026-03-19 15:46:02',
      'oui',
      'Apple iPhone 8',
      'Caméra arrière 6,86 mm f/1,78',
      '"f/1,8, 1/120 s, ISO 64"'.replace(/^"|"$/g, ''),
      '4032',
      '3024',
      '',
      '',
      '',
      '48,928051',
      '2,396271',
      'La Courneuve, France',
      'non',
      '2345678',
      'oui',
      'Noël',
    ]);
  });
});

describe('noms et dates', () => {
  it('formate la date et le nom du fichier', () => {
    expect(formatCsvDate(new Date(2026, 0, 5, 7, 8, 9))).toBe('2026-01-05 07:08:09');
    expect(csvFileName(new Date(2026, 11, 17))).toBe('MetaMap-informations-2026-12-17.csv');
  });
});
