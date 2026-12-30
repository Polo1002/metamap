import { describe, expect, it } from 'vitest';
import type { MediaItem, SourceFile } from '../types';
import { groupByRoot, isMediaSource } from './files';
import { formatBytes, formatDuration } from './format';
import { buildFolderTree, filterByView, groupItems, keepUnreadable, planFolderImport, planImport, qualityOf, searchItems, sortItems } from './library';
import { fromBrowserFile, type MediaFile } from './mediaFile';
import { isExcluded, isUnder, volumeOf } from './paths';
import { parseQuery } from './searchQuery';
import { DEFAULT_NAV, normalizeNav } from './settings';

const LAST_MODIFIED = 1_700_000_000_000;

function fakeFile(name: string, size: number, lastModified = LAST_MODIFIED): MediaFile {
  return fromBrowserFile(new File([new Uint8Array(size)], name, { lastModified }));
}

function source(path: string, size = 100, lastModified = LAST_MODIFIED): SourceFile {
  return { path, file: fakeFile(path.split('/').pop()!, size, lastModified) };
}

function item(path: string, overrides: Partial<MediaItem> = {}): MediaItem {
  const name = path.split('/').pop()!;
  return {
    id: path,
    root: path.split('/')[0],
    dir: path.slice(0, path.lastIndexOf('/')),
    file: fakeFile(name, overrides.size ?? 100),
    name,
    ext: name.split('.').pop()!.toLowerCase(),
    kind: 'image',
    date: new Date('2024-03-10T10:00:00Z'),
    hasCaptureDate: true,
    size: 100,
    lastModified: LAST_MODIFIED,
    width: 4032,
    height: 3024,
    settings: [],
    metadataCount: 20,
    ...overrides,
  };
}

describe('chemins', () => {
  it('isUnder ne confond pas les dossiers de même préfixe', () => {
    expect(isUnder('Photos/2023/a.jpg', 'Photos/2023')).toBe(true);
    expect(isUnder('Photos/2023', 'Photos/2023')).toBe(true);
    expect(isUnder('Photos/2023-bis/a.jpg', 'Photos/2023')).toBe(false);
  });

  it('volumeOf reconnaît le disque', () => {
    expect(volumeOf('/Volumes/NO NAME/DCIM/IMG_1.JPG')).toBe('/Volumes/NO NAME');
    expect(volumeOf('/Volumes/Photos 1')).toBe('/Volumes/Photos 1');
    expect(volumeOf('/Users/p/Volumes/a.jpg')).toBe('');
    expect(volumeOf(null)).toBe('');
  });

  it('isExcluded tient compte des dossiers parents', () => {
    expect(isExcluded('Photos/2023/Vacances/a.jpg', ['Photos/2023'])).toBe(true);
    expect(isExcluded('Photos/2024/a.jpg', ['Photos/2023'])).toBe(false);
  });
});

describe('fichiers', () => {
  it('ignore les fichiers cachés et les formats non pris en charge', () => {
    expect(isMediaSource(source('Photos/IMG_0001.HEIC'))).toBe(true);
    expect(isMediaSource(source('Photos/clip.MOV'))).toBe(true);
    expect(isMediaSource(source('Photos/._IMG_0001.JPG'))).toBe(false);
    expect(isMediaSource(source('Photos/.thumbnails/a.jpg'))).toBe(false);
    expect(isMediaSource(source('Photos/notes.txt'))).toBe(false);
    expect(isMediaSource(source('Photos/logo.svg'))).toBe(false);
  });

  it('regroupe les fichiers par dossier racine', () => {
    const groups = groupByRoot([source('A/1.jpg'), source('B/2.jpg'), source('A/sub/3.jpg'), source('isolée.jpg')]);
    expect(Array.from(groups.keys())).toEqual(['A', 'B', 'Fichiers déposés']);
    expect(groups.get('A')).toHaveLength(2);
    expect(groups.get('Fichiers déposés')?.[0].path).toBe('Fichiers déposés/isolée.jpg');
  });
});

describe('planImport', () => {
  const existing = [item('Photos/2023/a.jpg'), item('Photos/2023/b.jpg', { size: 200 }), item('Photos/2024/c.jpg', { size: 300 })];
  const roots = new Set(['Photos']);

  it('reconnaît un nouveau dossier', () => {
    const plan = planImport([source('Voyage/x.jpg', 999)], existing, roots);
    expect(plan).toMatchObject({ root: 'Voyage', dir: 'Voyage', status: 'new' });
  });

  it('reconnaît un sous-dossier déjà chargé et reconstitue les chemins complets', () => {
    const plan = planImport([source('2023/a.jpg', 100), source('2023/b.jpg', 200)], existing, roots);
    expect(plan).toMatchObject({ root: 'Photos', dir: 'Photos/2023', status: 'unchanged' });
    expect(plan?.sources.map((entry) => entry.path)).toEqual(['Photos/2023/a.jpg', 'Photos/2023/b.jpg']);
  });

  it('détecte un fichier ajouté dans un dossier déjà chargé', () => {
    const plan = planImport([source('2023/a.jpg', 100), source('2023/b.jpg', 200), source('2023/new.jpg', 50)], existing, roots);
    expect(plan).toMatchObject({ dir: 'Photos/2023', status: 'changed' });
  });

  it('détecte un fichier modifié (date de modification différente)', () => {
    const plan = planImport([source('2023/a.jpg', 100, LAST_MODIFIED + 1000), source('2023/b.jpg', 200)], existing, roots);
    expect(plan?.status).toBe('changed');
  });

  it('traite un dossier racine de même nom comme une mise à jour', () => {
    const plan = planImport([source('Photos/autre.jpg', 1234)], existing, roots);
    expect(plan).toMatchObject({ dir: 'Photos', status: 'changed' });
  });
});

describe('planFolderImport (application Mac)', () => {
  const existing = [item('Photos/2023/a.jpg'), item('Photos/2023/b.jpg', { size: 200 }), item('Archives/Photos/2023/a.jpg')];

  it('reconnaît un dossier inconnu sans le confondre avec un homonyme', () => {
    const plan = planFolderImport([source('Voyages/a.jpg')], existing, 'Voyages');
    expect(plan).toMatchObject({ root: 'Voyages', dir: 'Voyages', status: 'new' });
  });

  it('détecte un sous-dossier inchangé ou modifié', () => {
    const same = [source('Photos/2023/a.jpg'), source('Photos/2023/b.jpg', 200)];
    expect(planFolderImport(same, existing, 'Photos/2023').status).toBe('unchanged');
    expect(planFolderImport([source('Photos/2023/a.jpg')], existing, 'Photos/2023').status).toBe('changed');
  });

  it('accepte un dossier devenu vide', () => {
    expect(planFolderImport([], existing, 'Photos/2023')).toMatchObject({ dir: 'Photos/2023', status: 'changed', sources: [] });
  });
});

describe('keepUnreadable (sous-dossiers que le Mac n’a pas pu lire)', () => {
  const existing = [item('Photos/a.jpg'), item('Photos/Privé/b.jpg'), item('Photos/Privé/2024/c.jpg'), item('Photos/Privé-bis/d.jpg')];
  const paths = (unreadable: string[], found = [source('Photos/a.jpg')]) => keepUnreadable(found, existing, unreadable).map((entry) => entry.path);

  it('garde leurs éléments connus, et seulement les leurs', () => {
    expect(paths([])).toEqual(['Photos/a.jpg']);
    expect(paths(['Photos/Privé'])).toEqual(['Photos/a.jpg', 'Photos/Privé/b.jpg', 'Photos/Privé/2024/c.jpg']);
  });

  it('dossier lu en partie : les fichiers trouvés ne sont pas répétés', () => {
    expect(paths(['Photos'])).toHaveLength(4);
    const plan = planFolderImport(keepUnreadable([source('Photos/a.jpg')], existing, ['Photos']), existing, 'Photos');
    expect(plan.status).toBe('unchanged');
  });
});

describe('vues, recherche et tri', () => {
  const items = [
    item('Photos/IMG_1.jpg', { date: new Date('2024-02-03T10:00:00Z'), make: 'Apple', model: 'iPhone 14 Pro', lat: 45.76, lon: 4.83 }),
    item('Photos/Capture d’écran 1.png', { date: new Date('2024-02-20T10:00:00Z'), size: 900 }),
    item('Photos/clip.mov', { kind: 'video', date: new Date('2023-12-25T10:00:00Z'), size: 5000 }),
  ];

  it('filtre par vue', () => {
    const favorites = new Set(['Photos/clip.mov']);
    expect(filterByView(items, 'videos', { favorites })).toHaveLength(1);
    expect(filterByView(items, 'photos', { favorites })).toHaveLength(2);
    expect(filterByView(items, 'favorites', { favorites }).map((entry) => entry.name)).toEqual(['clip.mov']);
    expect(filterByView(items, 'screenshots', { favorites })).toHaveLength(1);
    expect(filterByView(items, 'places', { favorites })).toHaveLength(1);
    expect(filterByView(items, 'recent', { favorites, now: new Date('2024-02-25T00:00:00Z').getTime() })).toHaveLength(2);
  });

  it('cherche sans tenir compte des accents ni de la casse, sur plusieurs mots', () => {
    expect(searchItems(items, parseQuery('fevrier', null)).map((entry) => entry.name)).toEqual(['IMG_1.jpg', 'Capture d’écran 1.png']);
    expect(searchItems(items, parseQuery('iphone 2024', null))).toHaveLength(1);
    expect(searchItems(items, parseQuery('decembre video', null))).toHaveLength(1);
    expect(searchItems(items, parseQuery('introuvable', null))).toHaveLength(0);
    expect(searchItems(items, parseQuery('   ', null))).toHaveLength(3);
  });

  it('cherche aussi dans ce que l’analyse a vu', () => {
    const seen = item('Images/a.jpg');
    seen.file = { ...seen.file, path: '/Images/a.jpg' };
    const other = item('Images/plage.jpg');
    const both = [seen, other];
    const needs = parseQuery('plage images', null);
    expect(searchItems(both, needs)).toEqual([other]);
    expect(searchItems(both, needs, new Map([['plage', new Set(['/Images/a.jpg'])]]))).toEqual([seen, other]);
    expect(searchItems(both, parseQuery('plage neige', null), new Map([['plage', new Set(['/Images/a.jpg'])]]))).toEqual([]);
  });

  it('demande le mot entier pour un contenu connu', () => {
    const files = [item('Images/Numérique/a.jpg'), item('Images/Bord de mer/b.jpg'), item('Images/mers_du_sud.jpg')];
    const [need] = parseQuery('mer', null);
    expect(searchItems(files, [need])).toHaveLength(3);
    expect(searchItems(files, [{ ...need, whole: true }])).toEqual(files.slice(1));
  });

  it('trie et regroupe par mois en sections consécutives', () => {
    const sorted = sortItems(items, 'date-desc');
    expect(sorted.map((entry) => entry.name)).toEqual(['Capture d’écran 1.png', 'IMG_1.jpg', 'clip.mov']);
    const groups = groupItems(sorted, 'date-desc');
    expect(groups.map((group) => [group.label, group.items.length])).toEqual([
      ['Février 2024', 2],
      ['Décembre 2023', 1],
    ]);
  });

  it('ne regroupe pas les tris par nom ou par taille', () => {
    const groups = groupItems(sortItems(items, 'size-desc'), 'size-desc');
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBeNull();
    expect(groups[0].items[0].name).toBe('clip.mov');
  });

  it('calcule la qualité', () => {
    expect(qualityOf({ width: 8192, height: 5464 })).toBe('8k');
    expect(qualityOf({ width: 4032, height: 3024 })).toBe('4k');
    expect(qualityOf({ width: 1920, height: 1080 })).toBe('below-4k');
    expect(qualityOf({ width: 0, height: 0 })).toBeNull();
  });
});

describe('arborescence', () => {
  it('additionne les éléments de chaque dossier', () => {
    const tree = buildFolderTree([item('Photos/2023/a.jpg'), item('Photos/2023/b.jpg'), item('Photos/c.jpg')]);
    expect(tree).toHaveLength(1);
    expect(tree[0]).toMatchObject({ path: 'Photos', count: 3, size: 300 });
    expect(tree[0].children.map((child) => [child.path, child.count])).toEqual([['Photos/2023', 2]]);
  });
});

describe('réglages', () => {
  it('complète une configuration de navigation ancienne', () => {
    const nav = normalizeNav([
      { id: 'trash', label: 'Corbeille', section: 'bottom', visible: false },
      { id: 'inconnu', section: 'main', visible: true },
      { id: 'all', section: 'main', visible: false },
    ]);
    expect(nav[0]).toEqual({ id: 'trash', section: 'bottom', visible: false });
    expect(nav[1]).toEqual({ id: 'all', section: 'main', visible: true });
    // Les vues apparues depuis (Ménage…) sont ajoutées, visibles.
    expect(nav).toHaveLength(DEFAULT_NAV.length);
    expect(nav.find((item) => item.id === 'cleanup')).toEqual({ id: 'cleanup', section: 'bottom', visible: true });
    // … juste après l'onglet qui les précède d'habitude.
    expect(nav[2].id).toBe('places');
  });

  it('remplace l’onglet Doublons par Ménage, à la même place', () => {
    const nav = normalizeNav([
      { id: 'all', section: 'main', visible: true },
      { id: 'duplicates', section: 'main', visible: false },
    ]);
    expect(nav.find((item) => item.id === 'cleanup')).toEqual({ id: 'cleanup', section: 'main', visible: false });
    expect(nav).toHaveLength(DEFAULT_NAV.length);
  });
});

describe('formats', () => {
  it('formate tailles et durées', () => {
    expect(formatBytes(0)).toBe('0 o');
    expect(formatBytes(1536)).toBe('1,5 Ko');
    expect(formatBytes(5 * 1024 ** 3)).toBe('5 Go');
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(3725)).toBe('1:02:05');
  });
});
