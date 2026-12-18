import type { MediaItem } from '../types';
import type { MediaFile } from './mediaFile';
import { hashFiles, isDesktopApp } from '../platform/desktop';

/**
 * Empreinte du contenu d'un fichier, pour reconnaître les doublons.
 *
 * - Application Mac : SHA-256 du fichier, calculé par la partie Rust (rapide, sans copie).
 * - Version web : SHA-256 de chaque morceau de 8 Mo, puis de la suite de ces empreintes ; une
 *   vidéo de plusieurs gigaoctets n'est jamais chargée d'un bloc en mémoire.
 *
 * Les empreintes sont gardées pendant la session : relancer la recherche est immédiat.
 */

const CHUNK_BYTES = 8 * 1024 * 1024;
const DESKTOP_BATCH = 8;
const CONCURRENCY = 2;

const known = new Map<string, string | null>();
const cacheKey = (item: MediaItem) => `${item.id}\n${item.size}\n${item.lastModified}`;

const toHex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');

async function browserFingerprint(file: MediaFile, signal: AbortSignal): Promise<string | null> {
  try {
    const digests: Uint8Array[] = [];
    for (let start = 0; start < file.size; start += CHUNK_BYTES) {
      if (signal.aborted) return null;
      const chunk = await file.read(start, Math.min(file.size, start + CHUNK_BYTES));
      digests.push(new Uint8Array(await crypto.subtle.digest('SHA-256', chunk as Uint8Array<ArrayBuffer>)));
    }
    const all = new Uint8Array(digests.length * 32 + 8);
    digests.forEach((digest, index) => all.set(digest, index * 32));
    new DataView(all.buffer).setFloat64(digests.length * 32, file.size);
    return toHex(await crypto.subtle.digest('SHA-256', all));
  } catch {
    return null;
  }
}

/**
 * Empreintes des éléments (null : fichier illisible). `onProgress` reçoit le nombre de fichiers
 * traités ; après une annulation, les empreintes déjà calculées sont renvoyées.
 */
export async function fingerprintItems(
  items: MediaItem[],
  options: { signal: AbortSignal; onProgress: (done: number) => void },
): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>();
  const pending: MediaItem[] = [];
  for (const item of items) {
    const cached = known.get(cacheKey(item));
    if (cached !== undefined) result.set(item.id, cached);
    else pending.push(item);
  }
  let done = result.size;
  options.onProgress(done);

  const store = (item: MediaItem, hash: string | null) => {
    known.set(cacheKey(item), hash);
    result.set(item.id, hash);
    done += 1;
  };

  // Lots traités chacun par une file : sur le Mac, plusieurs fichiers par appel à la partie Rust.
  const batches: MediaItem[][] = [];
  const size = isDesktopApp ? DESKTOP_BATCH : 1;
  for (let index = 0; index < pending.length; index += size) batches.push(pending.slice(index, index + size));
  let cursor = 0;

  const worker = async () => {
    while (!options.signal.aborted && cursor < batches.length) {
      const batch = batches[cursor++];
      if (isDesktopApp && batch.every((item) => item.file.path)) {
        const hashes = await hashFiles(batch.map((item) => item.file.path!)).catch(() => batch.map(() => null));
        batch.forEach((item, index) => store(item, hashes[index] ?? null));
      } else {
        for (const item of batch) store(item, await browserFingerprint(item.file, options.signal));
      }
      options.onProgress(done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, worker));
  return result;
}
