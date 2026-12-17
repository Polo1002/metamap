import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileBackend } from './storage';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

type Report = Awaited<ReturnType<FileBackend['load']>>['report'];

function fakeBackend(values: Record<string, string> = {}, report: Partial<Report> = {}) {
  const sent: Array<[string, string]> = [];
  const backend = {
    load: vi.fn(async () => ({ values, report: { found: false, recoveredFrom: null, damagedCopy: null, ...report } })),
    set: vi.fn(async (key: string, json: string) => {
      sent.push([key, json]);
    }),
    setMany: vi.fn(async () => undefined),
    onError: vi.fn(() => () => undefined),
  } satisfies FileBackend;
  return { backend, sent };
}

/** Module neuf à chaque essai : son état (fichier, valeurs en mémoire) ne déborde pas d'un essai à l'autre. */
const loadModule = () => import('./storage');

let local: MemoryStorage;

beforeEach(() => {
  vi.resetModules();
  local = new MemoryStorage();
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('sessionStorage', new MemoryStorage());
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('version web', () => {
  it('lit et écrit dans le stockage du navigateur', async () => {
    const storage = await loadModule();
    await storage.initStorage(null);
    expect(storage.writeStored('favorites', ['a'])).toBe(true);
    expect(local.getItem('metamap_favorites')).toBe('["a"]');
    expect(storage.readStored('favorites', [])).toEqual(['a']);
    expect(storage.usesFile()).toBe(false);
  });
});

describe('application Mac', () => {
  it('reprend une seule fois les données de l’ancien stockage', async () => {
    local.setItem('metamap_favorites', '["a/1.jpg"]');
    local.setItem('metamap_settings', '{"theme":"dark"}');
    local.setItem('metamap_abime', '{pas du json');
    local.setItem('autre_cle', '1');
    const storage = await loadModule();
    const { backend } = fakeBackend();

    await storage.initStorage(backend);

    expect(backend.setMany).toHaveBeenCalledWith({ favorites: '["a/1.jpg"]', settings: '{"theme":"dark"}' });
    expect(storage.readStored('favorites', [])).toEqual(['a/1.jpg']);
    expect(local.getItem('metamap_storage')).toBe('file');
    // L'ancien stockage n'est pas effacé.
    expect(local.getItem('metamap_favorites')).toBe('["a/1.jpg"]');

    vi.resetModules();
    const again = await loadModule();
    const second = fakeBackend();
    await again.initStorage(second.backend);
    expect(second.backend.setMany).not.toHaveBeenCalled();
    expect(again.readStored('favorites', [])).toEqual([]);
  });

  it('préfère le fichier à l’ancien stockage et y envoie les changements', async () => {
    local.setItem('metamap_favorites', '["ancien"]');
    const storage = await loadModule();
    const { backend, sent } = fakeBackend({ favorites: '["fichier"]' }, { found: true });

    await storage.initStorage(backend);
    expect(backend.setMany).not.toHaveBeenCalled();
    expect(storage.readStored('favorites', [])).toEqual(['fichier']);

    storage.writeStored('favorites', ['fichier', 'nouveau']);
    storage.writeStored('favorites', ['fichier', 'nouveau']);
    expect(sent).toEqual([['favorites', '["fichier","nouveau"]']]);
    expect(local.getItem('metamap_favorites')).toBe('["ancien"]');
  });

  it('n’envoie rien pendant un remplacement, puis rattrape si on l’annule', async () => {
    const storage = await loadModule();
    const { backend, sent } = fakeBackend({}, { found: true });
    await storage.initStorage(backend);

    storage.freezeStorage();
    storage.writeStored('albums', [{ id: '1' }]);
    storage.writeStored('albums', [{ id: '2' }]);
    expect(sent).toEqual([]);

    storage.unfreezeStorage();
    expect(sent).toEqual([['albums', '[{"id":"2"}]']]);
  });

  it('signale la reprise d’une sauvegarde au démarrage, une seule fois', async () => {
    const storage = await loadModule();
    const { backend } = fakeBackend({}, { found: true, recoveredFrom: 'bibliotheque-2026-12-16.json', damagedCopy: 'bibliotheque-illisible.json' });
    await storage.initStorage(backend);
    const notices = storage.takeStartupNotices();
    expect(notices).toHaveLength(1);
    expect(notices[0].description).toContain('bibliotheque-2026-12-16.json');
    expect(storage.takeStartupNotices()).toEqual([]);
  });

  it('continue avec l’ancien stockage si le fichier est inutilisable', async () => {
    local.setItem('metamap_favorites', '["a"]');
    const storage = await loadModule();
    const { backend } = fakeBackend();
    backend.load.mockRejectedValueOnce(new Error('Disque plein.'));

    await storage.initStorage(backend);

    expect(storage.usesFile()).toBe(false);
    expect(storage.readStored('favorites', [])).toEqual(['a']);
    expect(storage.takeStartupNotices()[0]).toMatchObject({ tone: 'error' });
  });

  it('affiche après rechargement le message laissé avant', async () => {
    const storage = await loadModule();
    storage.setNoticeAfterReload({ tone: 'success', title: 'Sauvegarde restaurée' });
    vi.resetModules();
    const reloaded = await loadModule();
    await reloaded.initStorage(null);
    expect(reloaded.takeStartupNotices()).toEqual([{ tone: 'success', title: 'Sauvegarde restaurée' }]);
  });
});

describe('fichiers de sauvegarde', () => {
  it('relit ce qu’il écrit', async () => {
    const { parseBackup, serializeBackup } = await loadModule();
    const text = serializeBackup({ settings: '{"theme":"dark"}', favorites: '["a \\"b\\".jpg"]' }, 1_700_000_000_000);
    expect(text.startsWith('{"format":"metamap-library","version":1,"savedAt":1700000000000,"data":{"favorites"')).toBe(true);
    expect(parseBackup(text)).toEqual({ favorites: '["a \\"b\\".jpg"]', settings: '{"theme":"dark"}' });
  });

  it('refuse les autres fichiers', async () => {
    const { parseBackup } = await loadModule();
    expect(() => parseBackup('pas du json')).toThrow('illisible');
    expect(() => parseBackup('{"favorites":[]}')).toThrow('pas une sauvegarde');
    expect(() => parseBackup('{"format":"metamap-library","version":2,"data":{}}')).toThrow('plus récente');
    expect(() => parseBackup('{"format":"metamap-library","version":1,"data":[]}')).toThrow('pas de données');
  });

  it('version web : remplace seulement les données de MetaMap', async () => {
    local.setItem('metamap_favorites', '["a"]');
    local.setItem('metamap_trash', '["b"]');
    local.setItem('autre_cle', '1');
    const storage = await loadModule();
    storage.replaceBrowserValues({ favorites: '["c"]' });
    expect(local.getItem('metamap_favorites')).toBe('["c"]');
    expect(local.getItem('metamap_trash')).toBeNull();
    expect(local.getItem('autre_cle')).toBe('1');
    // Plus rien n'est écrit ensuite : la page va être rechargée.
    storage.writeStored('favorites', ['d']);
    expect(local.getItem('metamap_favorites')).toBe('["c"]');
  });
});
