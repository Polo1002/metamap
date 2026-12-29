import { describe, expect, it } from 'vitest';
import type { MediaItem } from '../types';
import { candidatesFor, changeOf, fingerprintOf, keepFingerprints, matchLostFiles, renameFingerprints, validateFingerprints, wasRead, type LostFile } from './fileTracking';
import { relinkPlaces } from './manualPlaces';

const item = (id: string, more: Partial<MediaItem> = {}) =>
  ({ id, root: id.split('/')[0], name: id.split('/').pop()!, size: 100, lastModified: 1, date: new Date(2024, 6, 14), hasCaptureDate: true, ...more }) as MediaItem;
const lost = (id: string, hash = 'a', more: Partial<LostFile> = {}): LostFile => ({ id, print: { hash, size: 100, modified: 1 }, ...more });
const match = (files: LostFile[], items: MediaItem[], hashes: Record<string, string>, tracked: string[] = []) =>
  Object.fromEntries(matchLostFiles(files, candidatesFor(files, items), new Map(Object.entries(hashes)), new Set(tracked)));

describe('matchLostFiles', () => {
  it('retrouve un fichier déplacé ou renommé', () => {
    expect(match([lost('P/IMG_1.JPG')], [item('P/2024/IMG_1.JPG'), item('P/IMG_2.JPG')], { 'P/2024/IMG_1.JPG': 'a', 'P/IMG_2.JPG': 'b' })).toEqual({ 'P/IMG_1.JPG': 'P/2024/IMG_1.JPG' });
    expect(match([lost('P/IMG_1.JPG')], [item('P/plage.jpg')], { 'P/plage.jpg': 'a' })).toEqual({ 'P/IMG_1.JPG': 'P/plage.jpg' });
  });

  it('ne rattache rien à une autre photo, même de même nom', () => {
    expect(match([lost('P/IMG_1.JPG')], [item('P/2/IMG_1.JPG'), item('P/3/IMG_1.JPG', { size: 99 })], { 'P/2/IMG_1.JPG': 'b', 'P/3/IMG_1.JPG': 'a' })).toEqual({});
  });

  it('préfère le même nom, puis une copie pas encore rangée', () => {
    const items = [item('P/a/copie.jpg'), item('Q/b/IMG_1.JPG')];
    expect(match([lost('P/IMG_1.JPG')], items, { 'P/a/copie.jpg': 'a', 'Q/b/IMG_1.JPG': 'a' })).toEqual({ 'P/IMG_1.JPG': 'Q/b/IMG_1.JPG' });
    const twins = [item('P/a/1.jpg'), item('P/a/2.jpg')];
    expect(match([lost('P/IMG_1.JPG')], twins, { 'P/a/1.jpg': 'a', 'P/a/2.jpg': 'a' }, ['P/a/1.jpg'])).toEqual({ 'P/IMG_1.JPG': 'P/a/2.jpg' });
  });

  it('préfère la copie qui a gardé la date du fichier', () => {
    const items = [item('P/a/1.jpg', { lastModified: 9_000_000 }), item('P/z/2.jpg')];
    expect(match([lost('P/IMG_1.JPG')], items, { 'P/a/1.jpg': 'a', 'P/z/2.jpg': 'a' })).toEqual({ 'P/IMG_1.JPG': 'P/z/2.jpg' });
  });

  it('sépare deux copies identiques déplacées, et les réunit s’il n’en reste qu’une', () => {
    const files = [lost('P/x/1.jpg'), lost('P/y/2.jpg')];
    expect(match(files, [item('P/z/1.jpg'), item('P/z/2.jpg')], { 'P/z/1.jpg': 'a', 'P/z/2.jpg': 'a' })).toEqual({ 'P/x/1.jpg': 'P/z/1.jpg', 'P/y/2.jpg': 'P/z/2.jpg' });
    expect(match(files, [item('P/z/1.jpg')], { 'P/z/1.jpg': 'a' })).toEqual({ 'P/x/1.jpg': 'P/z/1.jpg', 'P/y/2.jpg': 'P/z/1.jpg' });
  });

  it('ne cherche un fichier d’un dossier retiré que dans les dossiers ajoutés', () => {
    const file = lost('Ancien/1.jpg', 'a', { within: ['Nouveau'] });
    expect(match([file], [item('Autre/1.jpg')], { 'Autre/1.jpg': 'a' })).toEqual({});
    expect(match([file], [item('Autre/1.jpg'), item('Nouveau/1.jpg')], { 'Autre/1.jpg': 'a', 'Nouveau/1.jpg': 'a' })).toEqual({ 'Ancien/1.jpg': 'Nouveau/1.jpg' });
  });
});

describe('wasRead', () => {
  it('ne prend pas un fichier illisible ou un disque absent pour un fichier parti', () => {
    const dirs = new Map([['P', { unreadable: ['P/Privé'], failed: new Set(['P/abîmée.jpg']) }]]);
    expect(wasRead('P/1.jpg', dirs)).toBe(true);
    expect(wasRead('P/Privé/1.jpg', dirs)).toBe(false);
    expect(wasRead('P/abîmée.jpg', dirs)).toBe(false);
    expect(wasRead('Disque/1.jpg', dirs)).toBe(false);
  });
});

describe('changeOf', () => {
  it('distingue une photo retouchée d’une autre photo qui a pris son nom', () => {
    const print = fingerprintOf(item('P/1.jpg'), 'a');
    expect(changeOf(print, item('P/1.jpg', { size: 90 }))).toBe('same');
    expect(changeOf(print, item('P/1.jpg', { date: new Date(2025, 0, 1) }))).toBe('other');
    expect(changeOf(print, item('P/1.jpg', { hasCaptureDate: false }))).toBe('unsure');
  });
});

describe('empreintes enregistrées', () => {
  it('suivent les fichiers renommés et oublient ceux qui ne sont plus rangés', () => {
    const prints = { 'P/1.jpg': lost('').print, 'P/2.jpg': lost('').print };
    expect(Object.keys(renameFingerprints(prints, (id) => id.replace('P/', 'Q/')))).toEqual(['Q/1.jpg', 'Q/2.jpg']);
    expect(Object.keys(keepFingerprints(prints, new Set(['P/2.jpg'])))).toEqual(['P/2.jpg']);
    expect(keepFingerprints(prints, new Set(['P/1.jpg', 'P/2.jpg']))).toBe(prints);
  });

  it('refusent une valeur abîmée', () => {
    expect(validateFingerprints([])).toBeUndefined();
    expect(validateFingerprints({ a: { hash: 'x', size: 1, modified: 2, autre: 3 }, b: null, c: { hash: 1 } })).toEqual({ a: { hash: 'x', size: 1, modified: 2 } });
  });
});

describe('relinkPlaces', () => {
  it('déplace les lieux sans remplacer celui du fichier d’arrivée', () => {
    const place = (lat: number) => ({ lat, lon: 0, name: String(lat) }) as never;
    const places = { a: place(1), b: place(2), c: place(3) };
    expect(relinkPlaces(places, new Map([['a', 'b'], ['b', 'd']]))).toEqual({ b: place(1), c: place(3), d: place(2) });
    expect(relinkPlaces(places, new Map([['a', 'c']]))).toEqual({ b: place(2), c: place(3) });
    expect(relinkPlaces(places, new Map([['x', 'y']]))).toBe(places);
  });
});
