import type { MediaItem } from '../types';
import type { MediaFile } from './mediaFile';

/**
 * Empreinte du contenu entier d'un fichier, pour confirmer les doublons dans la version web (dans
 * l'application Mac, la partie Rust s'en charge : voir src-tauri/src/duplicates.rs).
 *
 * SHA-256 de chaque morceau de 8 Mo, puis de la suite de ces empreintes : une vidéo de plusieurs
 * gigaoctets n'est jamais chargée d'un bloc en mémoire. Les empreintes sont gardées pendant la session.
 */

const CHUNK_BYTES = 8 * 1024 * 1024;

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

/** Empreintes des éléments ; null pour un fichier illisible. Un arrêt laisse les suivants de côté. */
export async function fingerprintItems(items: readonly MediaItem[], signal: AbortSignal): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>();
  for (const item of items) {
    let hash = known.get(cacheKey(item));
    if (hash === undefined) {
      hash = await browserFingerprint(item.file, signal);
      if (signal.aborted) break;
      known.set(cacheKey(item), hash);
    }
    result.set(item.id, hash);
  }
  return result;
}
