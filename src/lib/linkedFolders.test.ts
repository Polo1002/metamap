import { describe, expect, it } from 'vitest';
import { dirOfPath, hidesDir, pathOfDir, placeFolder, renamePrefix, uniqueLabel, validateFolders } from './linkedFolders';

describe('dossiers suivis', () => {
  it('donne un nom unique', () => {
    expect(uniqueLabel('Photos', '/Users/a/Photos', new Set())).toBe('Photos');
    expect(uniqueLabel('Photos', '/Volumes/Disque/Photos', new Set(['Photos']))).toBe('Photos (Disque)');
    expect(uniqueLabel('Photos', '/Volumes/Disque/Photos', new Set(['Photos', 'Photos (Disque)']))).toBe('Photos (Disque) 2');
  });

  it('passe du disque à la bibliothèque, par le dossier suivi le plus proche', () => {
    const folders = [
      { path: '/Users/a', label: 'a' },
      { path: '/Users/a/Library/CloudStorage/Drive', label: 'Drive' },
    ];
    expect(dirOfPath('/Users/a/Library/CloudStorage/Drive/Photos', folders)).toBe('Drive/Photos');
    expect(dirOfPath('/Users/a/Photos', folders)).toBe('a/Photos');
    expect(dirOfPath('/Volumes/Disque', folders)).toBeNull();
    expect(pathOfDir('Drive/Photos', folders)).toBe('/Users/a/Library/CloudStorage/Drive/Photos');
  });

  it('renomme les identifiants d’un dossier, et seulement les siens', () => {
    expect(renamePrefix('Photos/2024/a.jpg', 'Photos', 'Photos (Disque)')).toBe('Photos (Disque)/2024/a.jpg');
    expect(renamePrefix('Photos 2/a.jpg', 'Photos', 'X')).toBe('Photos 2/a.jpg');
    expect(hidesDir('Photos/2024', 'Photos/2024/Vacances')).toBe(true);
    expect(hidesDir('Photos/2024', 'Photos')).toBe(false);
  });

  it('suit à part un dossier que le dossier personnel ne lit pas', async () => {
    const folder = (path: string) => ({ path, label: path });
    const home = folder('/Users/a');
    const photos = folder('/Users/a/Photos');
    const drive = folder('/Users/a/Library/CloudStorage/Drive');
    const covers = (root: string, path: string) => Promise.resolve(!path.slice(root.length).startsWith('/Library/'));

    // Ajouté avant ou après le dossier personnel, Google Drive garde sa place.
    expect(await placeFolder(drive.path, [home], covers)).toEqual({ owner: undefined, absorbed: [], separate: [] });
    expect(await placeFolder(home.path, [photos, drive], covers)).toEqual({ owner: undefined, absorbed: [photos], separate: [drive] });
    // Relus ensuite, chacun reste lui-même.
    expect(await placeFolder(drive.path, [home, drive], covers)).toEqual({ owner: drive, absorbed: [], separate: [] });
    expect(await placeFolder(home.path, [home, drive], covers)).toEqual({ owner: home, absorbed: [], separate: [drive] });
    // Un sous-dossier ordinaire fait partie du dossier personnel ; « a2 » n'est pas dans « a ».
    expect((await placeFolder(photos.path, [home, drive], covers)).owner).toBe(home);
    expect((await placeFolder('/Users/a2', [home], covers)).owner).toBeUndefined();
  });

  it('écarte les dossiers mal enregistrés', () => {
    expect(validateFolders([{ path: '/a', label: 'a' }, { path: 1 }, null])).toEqual([{ path: '/a', label: 'a' }]);
    expect(validateFolders('x')).toBeUndefined();
  });
});
