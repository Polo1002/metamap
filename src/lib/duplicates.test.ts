import { describe, expect, it } from 'vitest';
import type { MediaItem } from '../types';
import { groupByFingerprint, looksLikeCopy, onSeveralVolumes, pickKeeper, sameSizeCandidates, wastedBytes } from './duplicates';

const item = (id: string, size: number, extra: Partial<MediaItem> = {}) =>
  ({ id, name: id.split('/').pop(), size, lastModified: 1000, file: { path: null }, ...extra }) as MediaItem;

/** Élément de l'application Mac, dont on connaît le chemin sur le disque. */
const onDisk = (id: string, path: string, size = 100) => item(id, size, { file: { path } as MediaItem['file'] });

describe('sameSizeCandidates', () => {
  it('ne garde que les tailles partagées', () => {
    const groups = sameSizeCandidates([item('a', 10), item('b', 20), item('c', 10), item('d', 0), item('e', 0)]);
    expect(groups.map((group) => group.map((entry) => entry.id))).toEqual([['a', 'c']]);
  });
});

describe('groupByFingerprint', () => {
  it('regroupe les contenus identiques, sans les fichiers illisibles ni les empreintes différentes', () => {
    const candidates = [
      [item('P/a.jpg', 100), item('P/b.jpg', 100), item('P/c.jpg', 100), item('P/d.jpg', 100)],
      [item('Q/x.mov', 900), item('Q/y.mov', 900)],
    ];
    const fingerprints = new Map<string, string | null>([
      ['P/a.jpg', 'h1'],
      ['P/b.jpg', 'h2'],
      ['P/c.jpg', 'h1'],
      ['P/d.jpg', null],
      ['Q/x.mov', 'h3'],
      ['Q/y.mov', 'h3'],
    ]);
    const groups = groupByFingerprint(candidates, fingerprints);
    expect(groups.map((group) => group.items.map((entry) => entry.id))).toEqual([
      ['Q/x.mov', 'Q/y.mov'],
      ['P/a.jpg', 'P/c.jpg'],
    ]);
    expect(wastedBytes(groups[0])).toBe(900);
  });
});

describe('copies sur plusieurs disques', () => {
  const mac = onDisk('Photos/a.jpg', '/Users/p/Photos/a.jpg');
  const backup = onDisk('Sauvegarde/a.jpg', '/Volumes/Disque dur 5To/Sauvegarde/a.jpg');
  const backupTwice = onDisk('Sauvegarde/Bis/a.jpg', '/Volumes/Disque dur 5To/Sauvegarde/Bis/a.jpg');
  const macTwice = onDisk('Photos/a (1).jpg', '/Users/p/Photos/a (1).jpg');
  const sameHash = (items: MediaItem[]) => new Map(items.map((entry) => [entry.id, 'h']));

  it('une sauvegarde sur un autre disque n’est pas un doublon', () => {
    const items = [mac, backup];
    expect(sameSizeCandidates(items)).toEqual([]);
    expect(groupByFingerprint(sameSizeCandidates(items), sameHash(items))).toEqual([]);
    expect(onSeveralVolumes(items)).toBe(true);
    expect(onSeveralVolumes([mac, macTwice])).toBe(false);
    expect(onSeveralVolumes([])).toBe(false);
  });

  it('garde une copie par disque', () => {
    const items = [mac, backup, backupTwice, macTwice];
    const groups = groupByFingerprint(sameSizeCandidates(items), sameHash(items));
    expect(groups.map((group) => group.items.map((entry) => entry.id)).sort()).toEqual([
      ['Photos/a (1).jpg', 'Photos/a.jpg'],
      ['Sauvegarde/Bis/a.jpg', 'Sauvegarde/a.jpg'],
    ]);
    expect(new Set(groups.map((group) => group.key)).size).toBe(2);
    const kept = groups.map((group) => pickKeeper(group, { favorites: new Set(), inAlbums: new Set() }).id).sort();
    expect(kept).toEqual(['Photos/a.jpg', 'Sauvegarde/a.jpg']);
  });
});

describe('pickKeeper', () => {
  const none = { favorites: new Set<string>(), inAlbums: new Set<string>() };

  it('préfère le favori, puis le nom d’origine, puis le dossier le moins profond, puis le plus ancien', () => {
    const original = item('Photos/2024/IMG_1.jpg', 5);
    const copy = item('Photos/IMG_1 (1).jpg', 5);
    const deep = item('Photos/2024/Vacances/IMG_1.jpg', 5, { lastModified: 1 });
    const group = { key: 'k', items: [copy, deep, original] };
    expect(pickKeeper(group, none).id).toBe('Photos/2024/IMG_1.jpg');
    expect(pickKeeper(group, { ...none, favorites: new Set([deep.id]) }).id).toBe(deep.id);
    expect(pickKeeper({ key: 'k', items: [deep, item('Photos/2024/Autre/IMG_1.jpg', 5, { lastModified: 9 })] }, none).id).toBe(deep.id);
  });

  it('reconnaît les noms de copies', () => {
    expect(looksLikeCopy('IMG_1 (1).jpg')).toBe(true);
    expect(looksLikeCopy('IMG_1 copie.JPG')).toBe(true);
    expect(looksLikeCopy('IMG_1 copy 2.jpg')).toBe(true);
    expect(looksLikeCopy('IMG_1-copie.heic')).toBe(true);
    expect(looksLikeCopy('IMG_1.jpg')).toBe(false);
    expect(looksLikeCopy('Photo-2.jpg')).toBe(false);
    expect(looksLikeCopy('Copie de nuit.jpg')).toBe(false);
  });
});
