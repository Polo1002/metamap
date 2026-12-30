import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { MediaItem } from '../../types';
import { detectKind } from '../files';
import { parseCities } from '../places';
import { isAlreadySorted, isNamedByUser, planOrganize, type OrganizeInput } from './plan';
import { checkFolders, reservedFolders, type FolderNames } from './reserved';

const NOW = new Date(2026, 11, 28);
const CITIES = parseCities('Lyon\tFR\t45750\t4850\t520\nParis\tFR\t48853\t2349\t2100\nVersailles\tFR\t48804\t2134\t85');
const LYON = { lat: 45.76, lon: 4.84 };
const PARIS = { lat: 48.86, lon: 2.34 };

/** Contenu d'un dossier d'après la liste de ses fichiers. */
function listingOf(paths: string[], closed: string[] = []): FolderNames[] {
  const folders = new Map<string, FolderNames>();
  const ensure = (rel: string): FolderNames => {
    let folder = folders.get(rel);
    if (!folder) {
      folder = { rel, files: [], folders: [], complete: true };
      folders.set(rel, folder);
      if (rel) ensure(rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '').folders.push(rel.slice(rel.lastIndexOf('/') + 1));
    }
    return folder;
  };
  ensure('');
  for (const path of paths) ensure(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '').files.push(path.slice(path.lastIndexOf('/') + 1));
  for (const path of closed) ensure(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '').folders.push(path.slice(path.lastIndexOf('/') + 1));
  return [...folders.values()];
}

type Extra = Partial<MediaItem> & { day?: string };
function plan(files: Record<string, Extra | null>, options: Partial<OrganizeInput> = {}) {
  const items = new Map<string, MediaItem>();
  for (const [path, extra] of Object.entries(files)) {
    if (extra === null) continue;
    const { day, ...rest } = extra;
    items.set(path, { kind: detectKind(path), date: new Date(day ?? '2026-06-01T10:00:00'), hasCaptureDate: day !== undefined, size: 10, lastModified: 20, ...rest } as MediaItem);
  }
  return planOrganize({ listing: listingOf(Object.keys(files)), items, mode: 'day', cities: CITIES, now: NOW, ...options });
}

/** `count` photos d'un même jour. */
const series = (dir: string, prefix: string, count: number, extra: Extra) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`${dir}/${prefix}${index + 1}.JPG`, extra]));

const targets = (result: ReturnType<typeof plan>) => result.folders.flatMap((folder) => folder.groups.flat().map((file) => `${file.from} > ${file.to}`));

describe('dossiers réservés aux photos', () => {
  const reserved = (paths: string[], closed: string[] = []) => reservedFolders(checkFolders(listingOf(paths, closed))).map((check) => check.rel);

  it('accepte les photos, les vidéos et leurs informations', () => {
    expect(reserved(['IMG_1.JPG', 'IMG_1.xmp', 'Google/IMG_2.JPG', 'Google/IMG_2.JPG.supplemental-metadata.json', 'Google/métadonnées.json', 'Drone/DJI_1.MP4', 'Drone/DJI_1.SRT', 'Thumbs.db'])).toEqual(['']);
  });

  it('écarte un dossier mélangé, mais propose ses sous-dossiers réservés', () => {
    expect(reserved(['Vieux/IMG_1.JPG', 'Vieux/film.mpg', 'Vieux/3D.MPO', 'Vieux/clip.wmv'])).toEqual(['']);
    expect(reserved(['Facture.pdf', 'Vacances/IMG_1.JPG', 'Projet/logo.png', 'Projet/package.json', 'Vide/Textes/note.txt'])).toEqual(['Vacances']);
  });

  it('protège les cartes d’appareil et les paquets', () => {
    expect(reserved(['Carte/DCIM/100MSDCF/DSC1.JPG', 'Carte/PRIVATE/AVCHD/BDMV/INDEX.BDM', 'Autre/IMG_1.JPG'])).toEqual(['Autre']);
    expect(reservedFolders(checkFolders(listingOf(['DSC1.JPG']), ['DCIM', 'PRIVATE']))).toEqual([]);
    expect(reservedFolders(checkFolders(listingOf(['DSC1.JPG']), ['DCIM', 'Vacances']))).toHaveLength(1);
    expect(reserved(['Images/IMG_1.JPG', 'Seul/IMG_2.JPG'], ['Images/Photothèque.photoslibrary'])).toEqual(['Seul']);
  });

  it('écarte ce qui n’a pas pu être lu', () => {
    const listing = listingOf(['A/IMG_1.JPG', 'B/IMG_2.JPG']);
    listing.find((folder) => folder.rel === 'A')!.complete = false;
    expect(reservedFolders(checkFolders(listing)).map((check) => check.rel)).toEqual(['B']);
  });

  it('dit ce qui gêne', () => {
    const check = checkFolders(listingOf(['A/IMG_1.JPG', 'A/Facture.pdf', 'A/note.txt'])).get('')!;
    expect(check.blocks).toEqual([{ reason: 'other', rel: 'A', count: 2, example: 'Facture.pdf' }]);
  });
});

describe('planOrganize', () => {
  it('nomme les jours d’après la date et le lieu, et réunit les jours creux par mois', () => {
    const result = plan({ ...series('DCIM/100APPLE', 'IMG_', 6, { day: '2026-07-14T10:00:00', ...LYON }), 'DCIM/100APPLE/IMG_9.JPG': { day: '2026-07-20T10:00:00', ...PARIS } });
    expect(result.folders.map((folder) => [folder.rel, folder.files])).toEqual([
      ['2026/2026-07', 1],
      ['2026/2026-07/2026-07-14 Lyon', 6],
    ]);
    expect(targets(result)).toContain('DCIM/100APPLE/IMG_1.JPG > 2026/2026-07/2026-07-14 Lyon/IMG_1.JPG');
    expect(result.folders[1].groups[0][0]).toMatchObject({ size: 10, modified: 20 });
  });

  it('nomme deux lieux quand la journée se partage', () => {
    const day = '2026-07-14T10:00:00';
    expect(plan({ ...series('a1', 'IMG_', 0, {}), ...series('DCIM', 'L', 4, { day, ...LYON }), ...series('DCIM', 'P', 5, { day, ...PARIS }) }).folders[0].title).toBe('Paris et Lyon');
    expect(plan({ ...series('DCIM', 'L', 1, { day, ...LYON }), ...series('DCIM', 'P', 9, { day, ...PARIS }) }).folders[0].title).toBe('Paris');
  });

  it('garde la journée entière quand elle passe par plusieurs pays', () => {
    const cities = parseCities(readFileSync(new URL('../../data/villes.tsv', import.meta.url), 'utf-8'), { french: readFileSync(new URL('../../data/villes-fr.tsv', import.meta.url), 'utf-8') });
    const day = (counts: Array<[number, { lat: number; lon: number }]>) =>
      plan(Object.assign({}, ...counts.map(([count, place], index) => series('DCIM', `P${index}_`, count, { day: `2026-07-15T${10 + index}:00:00`, ...place }))), { cities }).folders.map((folder) => `${folder.rel} (${folder.files})`);
    const LONDON = { lat: 51.507, lon: -0.128 };
    const BRUSSELS = { lat: 50.846, lon: 4.352 };
    expect(day([[8, PARIS], [12, LONDON]])).toEqual(['2026/2026-07/2026-07-15 Londres et Paris (20)']);
    expect(day([[20, PARIS], [4, LONDON]])).toEqual(['2026/2026-07/2026-07-15 Paris (24)']);
    expect(day([[10, PARIS], [9, LONDON], [6, BRUSSELS]])).toEqual(['2026/2026-07/2026-07-15 Paris et Londres (25)']);
  });

  it('range une vidéo au jour du lieu où elle a été filmée', () => {
    const zones = 'America/New_York\tUS\t40714\t-74006\nAmerica/Los_Angeles\tUS\t34052\t-118243\nEurope/Paris\tFR\t48867\t2333';
    const cities = parseCities('Miami\tUS\t25774\t-80194\t440\nParis\tFR\t48853\t2349\t2100', { zones });
    const MIAMI = { lat: 25.77, lon: -80.19 };
    const result = plan(
      {
        ...series('DCIM', 'IMG_', 6, { day: '2026-04-25T18:00:00', ...MIAMI }),
        // 26 avril à 1 h 30 en heure universelle : 21 h 30 la veille à Miami.
        'DCIM/PXL_20260426_013000123.mp4': { day: '2026-04-26T01:30:00Z', ...MIAMI },
        'DCIM/20260425_213500.mp4': { day: '2026-04-26T01:35:00Z' },
        'DCIM/DJI_0001.MP4': { day: '2026-04-26T01:40:00Z' },
      },
      { cities },
    );
    expect(result.folders.map((folder) => `${folder.rel} (${folder.files})`)).toEqual(['2026/2026-04/2026-04-25 Miami (9)']);
  });

  it('déplace ensemble les fichiers liés, avec la date de la photo', () => {
    const result = plan({ 'DCIM/IMG_1.HEIC': { day: '2026-07-14T23:59:00' }, 'DCIM/IMG_1.MOV': { day: '2026-07-15T00:00:10' }, 'DCIM/IMG_1.AAE': null, 'DCIM/IMG_1.DNG': null }, { mode: 'month' });
    expect(result.folders).toHaveLength(1);
    expect(result.folders[0].groups).toHaveLength(1);
    expect(result.folders[0].groups[0].map((file) => file.to)).toEqual(['2026/2026-07/IMG_1.HEIC', '2026/2026-07/IMG_1.MOV', '2026/2026-07/IMG_1.DNG', '2026/2026-07/IMG_1.AAE']);
  });

  it('laisse en place ce dont il n’est pas sûr', () => {
    const result = plan({
      'DCIM/IMG_1.JPG': {}, // sans date de prise de vue ni date dans le nom
      'DCIM/IMG_2.JPG': { day: '2001-01-01T00:12:00' }, // horloge jamais réglée
      'DCIM/IMG_3.JPG': null, // pas lue
      'DCIM/IMG_4.JPG': { day: '2020-01-05T10:00:00' },
      'DCIM/IMG_4.MOV': { day: '2024-01-05T10:00:00' },
      'DCIM/IMG-20240714-WA0001.jpg': {},
    });
    expect(targets(result)).toEqual(['DCIM/IMG-20240714-WA0001.jpg > 2024/2024-07/IMG-20240714-WA0001.jpg']);
    expect(result.staying).toEqual({ noDate: ['DCIM/IMG_1.JPG', 'DCIM/IMG_2.JPG'], unread: ['DCIM/IMG_3.JPG'], differ: ['DCIM/IMG_4.JPG', 'DCIM/IMG_4.MOV'], clash: [], hidden: [], orphan: [] });
  });

  it('ne vise jamais un nom déjà pris', () => {
    const day = '2026-07-14T10:00:00';
    const result = plan({ '100APPLE/IMG_1.JPG': { day }, '101APPLE/img_1.jpg': { day }, '101APPLE/IMG_2.JPG': { day }, '2026/2026-07/IMG_2.JPG': { day } });
    expect(targets(result)).toEqual(['100APPLE/IMG_1.JPG > 2026/2026-07/IMG_1.JPG']);
    expect(result.staying.clash).toEqual(['101APPLE/img_1.jpg', '101APPLE/IMG_2.JPG'].sort());
    expect(result.inPlace).toBe(1);
  });

  it('respecte les dossiers nommés par l’utilisateur, sauf s’il les choisit', () => {
    const files = { '2013/Albums/20130216_Carnaval_Nice/IMG_1.JPG': { day: '2013-02-16T10:00:00' }, '2013/Mariage/100APPLE/IMG_2.JPG': { day: '2013-06-01T10:00:00' }, '2013/IMG_3.JPG': { day: '2013-06-01T10:00:00' } };
    const result = plan(files);
    expect(result.kept).toEqual([{ rel: '2013/Albums', media: 1 }, { rel: '2013/Mariage', media: 1 }]);
    expect(targets(result)).toEqual(['2013/IMG_3.JPG > 2013/2013-06/IMG_3.JPG']);
    expect(targets(plan(files, { included: new Set(['2013/Mariage']) }))).toHaveLength(2);
    expect(targets(plan(files, { excluded: ['2013'] }))).toEqual([]);
  });

  it('reconnaît les noms donnés par les appareils', () => {
    for (const name of ['DCIM', '100APPLE', '101D3200', '100_PANA', '102MSDCF', '201CANON', '202407__', '202407_a', 'Caméra', '2024', '2024-07', '2024-07-14', '2024-07-14 #2', 'Photos from 2024', 'Nouveau dossier 2', 'Vidéos']) expect(isNamedByUser(name), name).toBe(false);
    for (const name of ['Vacances', '2012_noel', '2014ski', '2007paris', '2015_jardin', '2012NOEL', '100jours', '365 jours', '2024-07-14 Lyon', '20130216_Carnaval_Nice', 'Captures d’écran', 'Jardin']) expect(isNamedByUser(name), name).toBe(true);
  });

  it('reconnaît les albums déjà datés et nommés', () => {
    for (const rel of ['20190420_Bruges', 'P/20140503_Rome_Colisée', '201009_ISLANDE/5_Vik', '20030000_ATHENES', '2012_noel', '2014ski', '2026/2026-07-14 Lyon', '20120310 au 20120325', '20080705_Canoë_Loire/normal']) expect(isAlreadySorted(rel), rel).toBe(true);
    for (const rel of ['DCIM/Camera', '2014', '2024-07', '202407__', '202407_a', 'S8', 'Redmi 9', 'Camera Uploads/2017', 'Miami', '100D5000', '1080p films', '20240714_101500']) expect(isAlreadySorted(rel), rel).toBe(false);
  });

  it('ne range rien dans un dossier masqué', () => {
    const day = '2024-07-14T10:00:00';
    const files = { 'DCIM/IMG_1.JPG': { day }, 'DCIM/IMG_2.JPG': { day: '2025-07-14T10:00:00' }, '2024/IMG_3.JPG': { day } };
    const result = plan(files, { excluded: ['2024'] });
    expect(targets(result)).toEqual(['DCIM/IMG_2.JPG > 2025/2025-07/IMG_2.JPG']);
    expect(result.staying.hidden).toEqual(['DCIM/IMG_1.JPG']);
  });

  it('emmène toutes les retouches d’une photo, et signale celles qui n’ont pas de photo', () => {
    const result = plan({ 'DCIM/IMG_1.CR2': null, 'DCIM/IMG_1.JPG': { day: '2024-07-14T10:00:00' }, 'DCIM/IMG_1.CR2.xmp': null, 'DCIM/IMG_1_01.CR2.xmp': null, 'DCIM/IMG_7.xmp': null });
    expect(result.folders[0].groups).toHaveLength(1);
    expect(result.folders[0].groups[0].map((file) => file.from).sort()).toEqual(['DCIM/IMG_1.CR2', 'DCIM/IMG_1.CR2.xmp', 'DCIM/IMG_1.JPG', 'DCIM/IMG_1_01.CR2.xmp']);
    expect(result.staying.orphan).toEqual(['DCIM/IMG_7.xmp']);
  });

  it('ne déplace plus rien une fois le rangement fait', () => {
    const files = { ...series('DCIM', 'IMG_', 6, { day: '2026-07-14T10:00:00', ...LYON }), 'DCIM/IMG_9.JPG': { day: '2026-07-20T10:00:00' } };
    const moved = Object.fromEntries(plan(files).folders.flatMap((folder) => folder.groups.flat().map((file) => [file.to, files[file.from as keyof typeof files]])));
    const again = plan(moved);
    expect(again.files).toBe(0);
    expect(again.kept).toEqual([]);
    expect(again.inPlace).toBe(7);
  });

  it('ajoute les photos d’un jour à son dossier, même renommé', () => {
    const sorted = { ...series('2026/2026-07-14 Fête chez Léa', 'IMG_', 8, { day: '2026-07-14T10:00:00', ...LYON }), '2026/2026-07-14 Vide/IMG_1.JPG': { day: '2026-07-14T10:00:00' } };
    const result = plan({ ...sorted, 'DCIM/NEW_1.JPG': { day: '2026-07-14T20:00:00', ...PARIS }, 'DCIM/NEW_2.JPG': { day: '2026-07-20T20:00:00' } });
    expect(targets(result)).toEqual(['DCIM/NEW_2.JPG > 2026/2026-07/NEW_2.JPG', 'DCIM/NEW_1.JPG > 2026/2026-07-14 Fête chez Léa/NEW_1.JPG']);
    expect(result.folders.map((folder) => folder.existing)).toEqual([false, true]);
    // Par mois, l'utilisateur a choisi de ne pas séparer les jours.
    expect(targets(plan({ ...sorted, 'DCIM/NEW_1.JPG': { day: '2026-07-14T20:00:00' } }, { mode: 'month' }))).toEqual(['DCIM/NEW_1.JPG > 2026/2026-07/NEW_1.JPG']);
  });

  it('retrouve un jour rangé dans son mois, et en garde le dossier', () => {
    const sorted = series('2026/2026-07/2026-07-14 Fête chez Léa', 'IMG_', 8, { day: '2026-07-14T10:00:00', ...LYON });
    const result = plan({ ...sorted, 'DCIM/NEW_1.JPG': { day: '2026-07-14T20:00:00', ...PARIS } });
    expect(targets(result)).toEqual(['DCIM/NEW_1.JPG > 2026/2026-07/2026-07-14 Fête chez Léa/NEW_1.JPG']);
    expect(result.folders[0]).toMatchObject({ existing: true, year: '2026', month: '2026-07', title: 'Fête chez Léa' });
    expect(result.inPlace).toBe(8);
    expect(result.kept).toEqual([]);
  });

  it('passe d’un rangement par mois à un rangement par jour', () => {
    const day = '2026-07-14T10:00:00';
    const files = { ...series('2026/2026-07', 'IMG_', 6, { day, ...LYON }), '2026/2026-07/IMG_9.JPG': { day: '2026-07-20T10:00:00' } };
    const result = plan(files);
    expect(result.folders.map((folder) => `${folder.rel} (${folder.files})`)).toEqual(['2026/2026-07/2026-07-14 Lyon (6)']);
    expect(result.inPlace).toBe(1);
    expect(plan(files, { mode: 'month' }).files).toBe(0);
  });

  it('garde un nom simple au dossier du mois qui contient des jours', () => {
    const files = { 'DCIM/IMG_1.JPG': { day: '2026-07-20T10:00:00' } };
    const titles = new Map([['2026-07', 'Vacances']]);
    expect(plan(files, { titles }).folders[0].rel).toBe('2026/2026-07');
    expect(plan(files, { titles, mode: 'month' }).folders[0].rel).toBe('2026/2026-07 Vacances');
  });

  it('prend le nom choisi par l’utilisateur', () => {
    const result = plan(series('DCIM', 'IMG_', 6, { day: '2026-07-14T10:00:00', ...LYON }), { titles: new Map([['2026-07-14', 'Feu d’artifice : Lyon']]) });
    expect(result.folders[0].rel).toBe('2026/2026-07/2026-07-14 Feu d’artifice Lyon');
  });
});
