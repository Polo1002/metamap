/**
 * Empreintes de fichiers gardées d'une session à l'autre (application Mac), par chemin : relancer la
 * recherche des doublons ne relit que les fichiers nouveaux ou modifiés. Base à part de celle des
 * métadonnées ; sans IndexedDB, rien n'est gardé et tout marche quand même.
 */

const DB_NAME = 'metamap-empreintes';
const STORE = 'empreintes';

export interface StoredPrint {
  path: string;
  size: number;
  modified: number;
  hash: string;
}

let database: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  database ??= new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'path' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return database;
}

async function transact(mode: IDBTransactionMode, work: (store: IDBObjectStore) => void): Promise<void> {
  const db = await openDatabase();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const transaction = db.transaction(STORE, mode);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => resolve();
      transaction.onabort = () => resolve();
      work(transaction.objectStore(STORE));
    } catch {
      resolve();
    }
  });
}

/** Empreintes connues de ces chemins ; à comparer à la taille et à la date du fichier. */
export async function readPrints(paths: readonly string[]): Promise<Map<string, StoredPrint>> {
  const found = new Map<string, StoredPrint>();
  await transact('readonly', (store) => {
    for (const path of paths) {
      const request = store.get(path) as IDBRequest<StoredPrint | undefined>;
      request.onsuccess = () => {
        if (request.result) found.set(path, request.result);
      };
    }
  });
  return found;
}

export function writePrints(prints: readonly StoredPrint[]): Promise<void> {
  return prints.length === 0
    ? Promise.resolve()
    : transact('readwrite', (store) => {
        for (const print of prints) store.put(print);
      });
}
