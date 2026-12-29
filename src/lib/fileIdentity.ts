import type { MediaItem } from '../types';
import { identifyFiles, isDesktopApp } from '../platform/desktop';
import type { MediaFile } from './mediaFile';

/**
 * Empreinte rapide d'un fichier, pour le reconnaître après un déplacement ou un changement de nom :
 * SHA-256 de sa taille, puis de tout son contenu, ou de trois morceaux d'un mégaoctet (début, milieu,
 * fin) au-delà de 4 Mo. Une vidéo de 4 Go sur un NAS se reconnaît ainsi en lisant 3 Mo.
 *
 * Même calcul que `identify_file` (src-tauri/src/files.rs). Les doublons, eux, sont comparés octet pour
 * octet (voir fingerprint.ts) : on y supprime des fichiers, ici on ne fait que suivre un favori.
 */

const SAMPLE = 1024 * 1024;
const BATCH = 16;

export async function identifyFile(file: Pick<MediaFile, 'read' | 'size'>): Promise<string | null> {
  const { size } = file;
  const starts = size <= 4 * SAMPLE ? [0] : [0, Math.floor((size - SAMPLE) / 2), size - SAMPLE];
  const length = size <= 4 * SAMPLE ? size : SAMPLE;
  try {
    const bytes = new Uint8Array(8 + starts.length * length);
    new DataView(bytes.buffer).setBigUint64(0, BigInt(size));
    for (const [index, start] of starts.entries()) {
      const part = await file.read(start, start + length);
      if (part.length !== length) return null;
      bytes.set(part, 8 + index * length);
    }
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(digest.subarray(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

/** Empreintes déjà calculées pendant la session, par fichier et par état du fichier. */
const known = new Map<string, string>();
const stateOf = (item: MediaItem) => `${item.id}\n${item.size}\n${item.lastModified}`;

/**
 * Empreintes des éléments, par identifiant ; un fichier illisible (disque débranché) n'y est pas.
 * `stop` est demandé entre deux lots : le reste sera calculé une autre fois.
 */
export async function identifyItems(items: readonly MediaItem[], stop: () => boolean): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const pending = items.filter((item) => {
    const hash = known.get(stateOf(item));
    if (hash) result.set(item.id, hash);
    return !hash && item.size > 0;
  });
  for (let index = 0; index < pending.length && !stop(); index += BATCH) {
    const batch = pending.slice(index, index + BATCH);
    const native = isDesktopApp && batch.every((item) => item.file.path);
    const hashes = native ? await identifyFiles(batch.map((item) => item.file.path!)).catch(() => []) : await Promise.all(batch.map((item) => identifyFile(item.file)));
    batch.forEach((item, position) => {
      const hash = hashes[position];
      if (!hash) return;
      known.set(stateOf(item), hash);
      result.set(item.id, hash);
    });
  }
  return result;
}
