import { describe, expect, it } from 'vitest';
import type { MediaItem } from '../types';
import { currentGroups, groupByFingerprint, looksLikeCopy, onSeveralVolumes, pickKeeper, sameSizeCandidates, wastedBytes } from './duplicates';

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
    const kept = groups.map((group) => pickKeeper(group).id).sort();
    expect(kept).toEqual(['Photos/a.jpg', 'Sauvegarde/a.jpg']);
  });
});

describe('pickKeeper', () => {
  const keep = (ids: string[], hasCompanions?: (id: string) => boolean) => pickKeeper({ key: 'k', items: ids.map((id) => item(id, 5)) }, hasCompanions).id;

  it('préfère le dossier le plus parlant, puis le nom d’origine, puis le dossier le moins profond', () => {
    expect(keep(['Photos/DCIM/IMG_1.jpg', 'Photos/Bruges/IMG_1.jpg'])).toBe('Photos/Bruges/IMG_1.jpg');
    expect(keep(['Photos/Vacances/IMG_1.jpg', 'Photos/20190420_Bruges/Zoé/IMG_1.jpg'])).toBe('Photos/20190420_Bruges/Zoé/IMG_1.jpg');
    expect(keep(['Photos/IMG_1 (1).jpg', 'Photos/2024/IMG_1.jpg'])).toBe('Photos/2024/IMG_1.jpg');
    expect(keep(['Photos/2024/07/IMG_1.jpg', 'Photos/2024/IMG_1.jpg'])).toBe('Photos/2024/IMG_1.jpg');
    expect(keep(['Photos/b/IMG_1.jpg', 'Photos/a/IMG_1.jpg'])).toBe('Photos/a/IMG_1.jpg');
  });

  it('garde d’abord la copie qui a ses fichiers d’informations', () => {
    expect(keep(['Photos/20190420_Bruges/IMG_1.jpg', 'Photos/DCIM/IMG_1.jpg'], (id) => id.includes('DCIM'))).toBe('Photos/DCIM/IMG_1.jpg');
  });

  it('garde avant tout la copie d’un dossier prioritaire, dans l’ordre choisi', () => {
    const items = ['Photos/20190420_Bruges/IMG_1.jpg', 'Téléchargements/IMG_1.jpg', 'Classe/IMG_1.jpg'].map((id) => item(id, 5));
    const kept = (preferred: string[]) => pickKeeper({ key: 'k', items }, (id) => id.startsWith('Photos'), preferred).id;
    expect(kept([])).toBe('Photos/20190420_Bruges/IMG_1.jpg');
    expect(kept(['Classe'])).toBe('Classe/IMG_1.jpg');
    expect(kept(['Téléchargements', 'Classe'])).toBe('Téléchargements/IMG_1.jpg');
    // Deux copies dans le même dossier prioritaire : les autres critères décident.
    expect(pickKeeper({ key: 'k', items: [item('Classe/IMG_1 (1).jpg', 5), item('Classe/IMG_1.jpg', 5)] }, undefined, ['Classe']).id).toBe('Classe/IMG_1.jpg');
  });

  it('garde la photo et la vidéo d’une Live Photo dans le même dossier', () => {
    const dirs = ['Photos/DCIM', 'Photos/Bruges', 'Photos/Bruges/Copie'];
    const photo = keep(dirs.map((dir) => `${dir}/IMG_1.HEIC`));
    const video = keep([...dirs].reverse().map((dir) => `${dir}/IMG_1.MOV`));
    expect(photo.replace('.HEIC', '')).toBe(video.replace('.MOV', ''));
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

describe('currentGroups', () => {
  it('retire les copies parties, modifiées ou mises à la corbeille', () => {
    const [a, b, c] = ['P/a.jpg', 'P/b.jpg', 'P/c.jpg'].map((id) => item(id, 5));
    const group = { key: 'k', items: [a, b, c] };
    expect(currentGroups([group], [a, b, c])[0].items).toEqual([a, b, c]);
    expect(currentGroups([group], [a, c])[0].items).toEqual([a, c]);
    expect(currentGroups([group], [a, { ...c, lastModified: 2 }])).toEqual([]);
  });

  it('ne compte pas deux fois un même fichier', () => {
    expect(sameSizeCandidates([onDisk('Photos/a.jpg', '/Users/p/Photos/a.jpg'), onDisk('Tout/Photos/a.jpg', '/Users/p/Photos/a.jpg')])).toEqual([]);
  });
});
