import { describe, expect, it } from 'vitest';
import { hidesDir, renamePrefix, uniqueLabel, validateFolders } from './linkedFolders';

describe('dossiers suivis', () => {
  it('donne un nom unique', () => {
    expect(uniqueLabel('Photos', '/Users/a/Photos', new Set())).toBe('Photos');
    expect(uniqueLabel('Photos', '/Volumes/Disque/Photos', new Set(['Photos']))).toBe('Photos (Disque)');
    expect(uniqueLabel('Photos', '/Volumes/Disque/Photos', new Set(['Photos', 'Photos (Disque)']))).toBe('Photos (Disque) 2');
  });

  it('renomme les identifiants d’un dossier, et seulement les siens', () => {
    expect(renamePrefix('Photos/2024/a.jpg', 'Photos', 'Photos (Disque)')).toBe('Photos (Disque)/2024/a.jpg');
    expect(renamePrefix('Photos 2/a.jpg', 'Photos', 'X')).toBe('Photos 2/a.jpg');
    expect(hidesDir('Photos/2024', 'Photos/2024/Vacances')).toBe(true);
    expect(hidesDir('Photos/2024', 'Photos')).toBe(false);
  });

  it('écarte les dossiers mal enregistrés', () => {
    expect(validateFolders([{ path: '/a', label: 'a' }, { path: 1 }, null])).toEqual([{ path: '/a', label: 'a' }]);
    expect(validateFolders('x')).toBeUndefined();
  });
});
