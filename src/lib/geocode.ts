import { readStored, writeStored } from './storage';

/**
 * Nom d'un lieu à partir de coordonnées, via le service Nominatim d'OpenStreetMap.
 * Les coordonnées sont arrondies (~100 m) et les réponses mémorisées pour respecter
 * la politique d'usage du service (une requête par seconde au maximum).
 */

const STORAGE_KEY = 'places';
const MAX_ENTRIES = 1000;
const MIN_INTERVAL_MS = 1100;

type PlaceCache = Record<string, string>;

let memory: PlaceCache | null = null;
let lastRequestAt = 0;
let queue: Promise<unknown> = Promise.resolve();
const inFlight = new Map<string, Promise<string | null>>();

function getCache(): PlaceCache {
  memory ??= readStored<PlaceCache>(STORAGE_KEY, {}, (value) =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as PlaceCache) : undefined,
  );
  return memory;
}

function saveCache(cache: PlaceCache) {
  const keys = Object.keys(cache);
  if (keys.length > MAX_ENTRIES) {
    for (const key of keys.slice(0, keys.length - MAX_ENTRIES)) delete cache[key];
  }
  writeStored(STORAGE_KEY, cache);
}

const cacheKey = (lat: number, lon: number, language: string) => `${lat.toFixed(3)},${lon.toFixed(3)},${language}`;

interface NominatimAddress {
  city?: string;
  town?: string;
  village?: string;
  municipality?: string;
  suburb?: string;
  county?: string;
  state?: string;
  country?: string;
}

function placeLabel(address: NominatimAddress | undefined, fallback?: string): string | null {
  const locality = address?.city ?? address?.town ?? address?.village ?? address?.municipality ?? address?.suburb ?? address?.county ?? address?.state;
  const parts = [locality ?? fallback, address?.country].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : null;
}

async function request(lat: number, lon: number, language: string): Promise<string | null> {
  const wait = lastRequestAt + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequestAt = Date.now();

  const params = new URLSearchParams({
    format: 'jsonv2',
    lat: lat.toFixed(4),
    lon: lon.toFixed(4),
    zoom: '10',
    'accept-language': language,
  });
  const response = await fetch(`https://nominatim.openstreetmap.org/reverse?${params}`);
  if (!response.ok) throw new Error(`Nominatim : HTTP ${response.status}`);
  const data = (await response.json()) as { name?: string; address?: NominatimAddress; error?: string };
  if (data.error) return null;
  return placeLabel(data.address, data.name);
}

export function getCachedPlaceName(lat: number, lon: number, language: string): string | undefined {
  return getCache()[cacheKey(lat, lon, language)];
}

export function reversePlaceName(lat: number, lon: number, language: string): Promise<string | null> {
  const key = cacheKey(lat, lon, language);
  const cached = getCache()[key];
  if (cached) return Promise.resolve(cached);

  let promise = inFlight.get(key);
  if (!promise) {
    // Les requêtes passent une par une, dans l'ordre.
    promise = queue
      .then(() => request(lat, lon, language))
      .then((name) => {
        if (name) {
          const cache = getCache();
          cache[key] = name;
          saveCache(cache);
        }
        return name;
      })
      .catch(() => null)
      .finally(() => inFlight.delete(key));
    queue = promise;
    inFlight.set(key, promise);
  }
  return promise;
}
