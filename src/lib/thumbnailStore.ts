import type { RenderedImage } from './thumbnailWorkers';

/**
 * Version web : vignettes gardées dans le navigateur d'une visite à l'autre (Cache Storage). À la
 * visite suivante, elles s'affichent sans relire ni décoder les photos. Au-delà de MAX_ENTRIES,
 * les plus anciennes sont effacées. En cas d'erreur (navigation privée, quota), tout fonctionne
 * comme sans cache.
 */

const STORE_NAME = 'metamap-vignettes-1';
const MAX_ENTRIES = 12_000;
/** Nettoyage après ce nombre d'ajouts. */
const TRIM_EVERY = 250;
const PREFIX = '/__metamap/vignettes/';

let store: Promise<Cache | null> | null = null;
let writesSinceTrim = 0;

function openStore(): Promise<Cache | null> {
  store ??= typeof caches === 'undefined' ? Promise.resolve(null) : caches.open(STORE_NAME).catch(() => null);
  return store;
}

const urlOf = (key: string) => new URL(PREFIX + encodeURIComponent(key), globalThis.location?.href ?? 'http://localhost/').href;

function keyOfUrl(url: string): string | null {
  const path = new URL(url).pathname;
  if (!path.startsWith(PREFIX)) return null;
  try {
    return decodeURIComponent(path.slice(PREFIX.length));
  } catch {
    return null;
  }
}

export async function readStored(key: string): Promise<RenderedImage | null> {
  const cache = await openStore();
  if (!cache) return null;
  try {
    const response = await cache.match(urlOf(key));
    if (!response) return null;
    const width = Number(response.headers.get('X-Width'));
    const height = Number(response.headers.get('X-Height'));
    const blob = await response.blob();
    return width > 0 && height > 0 && blob.size > 0 ? { blob, width, height } : null;
  } catch {
    return null;
  }
}

async function trim(cache: Cache) {
  const requests = await cache.keys();
  // Les entrées sont rangées dans l'ordre d'ajout : les premières sont les plus anciennes.
  const excess = requests.length - MAX_ENTRIES;
  for (let index = 0; index < excess; index += 1) await cache.delete(requests[index]);
}

export async function writeStored(key: string, image: RenderedImage): Promise<void> {
  const cache = await openStore();
  if (!cache) return;
  try {
    const headers = { 'Content-Type': image.blob.type || 'image/jpeg', 'X-Width': String(image.width), 'X-Height': String(image.height) };
    await cache.put(urlOf(key), new Response(image.blob, { headers }));
    writesSinceTrim += 1;
    if (writesSinceTrim >= TRIM_EVERY) {
      writesSinceTrim = 0;
      await trim(cache);
    }
  } catch {
    // Quota atteint ou stockage refusé : la vignette sera refaite à la prochaine visite.
  }
}

/** Clés des vignettes déjà gardées. */
export async function storedKeys(): Promise<Set<string>> {
  const cache = await openStore();
  if (!cache) return new Set();
  try {
    const keys = (await cache.keys()).map((request) => keyOfUrl(request.url));
    return new Set(keys.filter((key): key is string => key !== null));
  } catch {
    return new Set();
  }
}

export function storeAvailable(): boolean {
  return typeof caches !== 'undefined';
}

/** Nombre de vignettes gardées, et place occupée par MetaMap dans ce navigateur si elle est connue. */
export async function storeSummary(): Promise<{ count: number; bytes: number | null }> {
  const count = (await storedKeys()).size;
  try {
    const estimate = (await navigator.storage?.estimate?.()) as (StorageEstimate & { usageDetails?: { caches?: number } }) | undefined;
    return { count, bytes: estimate?.usageDetails?.caches ?? estimate?.usage ?? null };
  } catch {
    return { count, bytes: null };
  }
}

export async function clearStore(): Promise<void> {
  store = null;
  if (typeof caches !== 'undefined') await caches.delete(STORE_NAME);
}
