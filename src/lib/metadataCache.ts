import type { MediaItem, SourceFile } from '../types';
import { basename, dirname, isUnder, rootOf } from './paths';

/**
 * Métadonnées déjà lues, gardées d'une session à l'autre (IndexedDB) : rouvrir un dossier ne relit
 * que les fichiers nouveaux ou modifiés. La clé est le chemin absolu dans l'application Mac, le
 * chemin relatif dans le navigateur. En cas d'erreur, tout fonctionne comme sans cache.
 */

const DB_NAME = 'metamap';
const STORE = 'metadata';
const DB_VERSION = 1;
/** À augmenter quand la lecture des métadonnées change, pour relire les fichiers. */
const RECORD_VERSION = 2;
/**
 * Version minimale acceptée par type : la version 2 lit la marque et le modèle des vidéos ; la
 * lecture des photos n'a pas changé, inutile de les relire.
 */
const MIN_VERSION: Record<MediaItem['kind'], number> = { image: 1, video: 2 };

export interface CachedRecord {
  key: string;
  v: number;
  ext: string;
  kind: MediaItem['kind'];
  date: number;
  hasCaptureDate: boolean;
  size: number;
  lastModified: number;
  width: number;
  height: number;
  make?: string;
  model?: string;
  lens?: string;
  settings: string[];
  duration?: number;
  fps?: number;
  codec?: string;
  lat?: number;
  lon?: number;
  description?: string;
  metadataCount: number;
}

let database: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  database ??= new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'key' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return database;
}

export const cacheKeyOf = (source: SourceFile) => source.file.path ?? source.path;

const rangeUnder = (prefix: string) => IDBKeyRange.bound(prefix, `${prefix}￿`);

export function toRecord(key: string, item: MediaItem): CachedRecord {
  return {
    key,
    v: RECORD_VERSION,
    ext: item.ext,
    kind: item.kind,
    date: item.date.getTime(),
    hasCaptureDate: item.hasCaptureDate,
    size: item.size,
    lastModified: item.lastModified,
    width: item.width,
    height: item.height,
    make: item.make,
    model: item.model,
    lens: item.lens,
    settings: item.settings,
    duration: item.duration,
    fps: item.fps,
    codec: item.codec,
    lat: item.lat,
    lon: item.lon,
    description: item.description,
    metadataCount: item.metadataCount,
  };
}

/** Élément reconstitué depuis le cache, ou null si le fichier a changé depuis. */
export function fromRecord(record: CachedRecord | undefined, source: SourceFile): MediaItem | null {
  if (!record || record.v < (MIN_VERSION[record.kind] ?? RECORD_VERSION) || record.size !== source.file.size || record.lastModified !== source.file.lastModified) {
    return null;
  }
  return {
    id: source.path,
    root: rootOf(source.path),
    dir: dirname(source.path),
    file: source.file,
    name: basename(source.path),
    ext: record.ext,
    kind: record.kind,
    date: new Date(record.date),
    hasCaptureDate: record.hasCaptureDate,
    size: record.size,
    lastModified: record.lastModified,
    width: record.width,
    height: record.height,
    make: record.make,
    model: record.model,
    lens: record.lens,
    settings: record.settings,
    duration: record.duration,
    fps: record.fps,
    codec: record.codec,
    lat: record.lat,
    lon: record.lon,
    description: record.description,
    metadataCount: record.metadataCount,
  };
}

/** Toutes les fiches dont la clé commence par `prefix` (un dossier suivi de « / »). */
export async function readCachedUnder(prefix: string): Promise<Map<string, CachedRecord>> {
  const db = await openDatabase();
  if (!db) return new Map();
  return new Promise((resolve) => {
    try {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll(rangeUnder(prefix));
      request.onsuccess = () => resolve(new Map((request.result as CachedRecord[]).map((record) => [record.key, record])));
      request.onerror = () => resolve(new Map());
    } catch {
      resolve(new Map());
    }
  });
}

/**
 * Enregistre des fiches sans toucher aux autres : pendant une longue lecture, ce qui est déjà lu est
 * gardé même si elle s'arrête en route.
 */
export async function putCached(records: readonly CachedRecord[]): Promise<void> {
  const db = await openDatabase();
  if (!db || records.length === 0) return;
  await new Promise<void>((resolve) => {
    try {
      const transaction = db.transaction(STORE, 'readwrite');
      const store = transaction.objectStore(STORE);
      for (const record of records) store.put(record);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Met à jour les fiches d'un dossier : enregistre les nouvelles et efface celles des fichiers qui
 * n'y sont plus. Celles des sous-dossiers illisibles (`unreadable`) sont gardées.
 */
export async function syncCachedUnder(prefix: string, fresh: CachedRecord[], keep: ReadonlySet<string>, unreadable: readonly string[] = []): Promise<void> {
  const db = await openDatabase();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const transaction = db.transaction(STORE, 'readwrite');
      const store = transaction.objectStore(STORE);
      for (const record of fresh) store.put(record);
      const cursor = store.openKeyCursor(rangeUnder(prefix));
      cursor.onsuccess = () => {
        const current = cursor.result;
        if (!current) return;
        const key = String(current.primaryKey);
        if (!keep.has(key) && !unreadable.some((dir) => isUnder(key, dir))) store.delete(current.primaryKey);
        current.continue();
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function deleteCached(keys: string[]): Promise<void> {
  const db = await openDatabase();
  if (!db || keys.length === 0) return;
  await new Promise<void>((resolve) => {
    try {
      const transaction = db.transaction(STORE, 'readwrite');
      const store = transaction.objectStore(STORE);
      for (const key of keys) store.delete(key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}
