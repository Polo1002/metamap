import type { MediaItem } from '../types';
import { normalizeText } from './format';
import type { CityIndex } from './places';

/**
 * Lieux ajoutés à la main : pour les photos sans coordonnées GPS (appareil photo, scan, capture)
 * ou dont le GPS est faux. Ils sont gardés dans la bibliothèque de MetaMap ; les fichiers ne sont
 * jamais modifiés.
 */

export interface ManualPlace {
  lat: number;
  lon: number;
}

/** Lieux ajoutés, par identifiant d'élément. */
export type ManualPlaces = Record<string, ManualPlace>;

const isCoordinate = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= max;

export function validateManualPlaces(value: unknown): ManualPlaces | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const places: ManualPlaces = {};
  for (const [id, place] of Object.entries(value)) {
    if (typeof place !== 'object' || place === null) continue;
    const { lat, lon } = place as Record<string, unknown>;
    if (isCoordinate(lat, 90) && isCoordinate(lon, 180)) places[id] = { lat, lon };
  }
  return places;
}

/** Éléments avec leurs lieux ajoutés à la main (qui l'emportent sur le GPS du fichier). */
export function applyManualPlaces(items: MediaItem[], places: ManualPlaces): MediaItem[] {
  if (Object.keys(places).length === 0) return items;
  return items.map((item) => {
    const place = places[item.id];
    return place ? { ...item, lat: place.lat, lon: place.lon, manualPlace: true } : item;
  });
}

/** Lieux de `ids` avant un changement : `null` pour ceux qui n'en avaient pas (pour l'annulation). */
export function snapshotPlaces(places: ManualPlaces, ids: string[]): Array<[string, ManualPlace | null]> {
  return ids.map((id) => [id, places[id] ?? null]);
}

export function withPlaces(places: ManualPlaces, entries: Array<[string, ManualPlace | null]>): ManualPlaces {
  const next = { ...places };
  for (const [id, place] of entries) {
    if (place) next[id] = place;
    else delete next[id];
  }
  return next;
}

/** Renomme les identifiants qui commencent par `from` (dossier renommé dans la bibliothèque). */
export function renamePlaceIds(places: ManualPlaces, rename: (id: string) => string): ManualPlaces {
  const entries = Object.entries(places);
  if (entries.every(([id]) => rename(id) === id)) return places;
  return Object.fromEntries(entries.map(([id, place]) => [rename(id), place]));
}

/** Lieux de fichiers retrouvés ailleurs. Un lieu déjà donné au fichier d'arrivée est gardé. */
export function relinkPlaces(places: ManualPlaces, links: ReadonlyMap<string, string>): ManualPlaces {
  const entries = Object.entries(places);
  const moved = entries.filter(([id]) => links.has(id));
  if (moved.length === 0) return places;
  const next = Object.fromEntries(entries.filter(([id]) => !links.has(id)));
  for (const [id, place] of moved) next[links.get(id)!] ??= place;
  return next;
}

// ---------------------------------------------------------------------------
// Suggestions : le lieu des photos prises peu avant ou peu après
// ---------------------------------------------------------------------------

export interface PlaceSuggestion extends ManualPlace {
  /** Photo dont vient le lieu. */
  from: MediaItem;
  /** Écart de temps, en minutes (négatif : prise avant). */
  minutes: number;
}

/** Au-delà de cet écart, le lieu d'une autre photo n'a plus de raison d'être le même. */
const MAX_HOURS = 12;
/** Deux suggestions plus proches que cela (environ 200 m) n'en font qu'une. */
const SAME_PLACE_DEGREES = 0.002;

/**
 * Lieux des photos prises dans les 12 heures autour de `target` (date de prise de vue connue des
 * deux côtés), les plus proches dans le temps d'abord, sans doublon de lieu.
 */
export function suggestPlaces(target: MediaItem, items: MediaItem[], limit = 3): PlaceSuggestion[] {
  if (!target.hasCaptureDate) return [];
  const time = target.date.getTime();
  const candidates = items
    .filter((item) => item.id !== target.id && item.hasCaptureDate && item.lat !== undefined && item.lon !== undefined)
    .map((item) => ({ item, minutes: (item.date.getTime() - time) / 60_000 }))
    .filter(({ minutes }) => Math.abs(minutes) <= MAX_HOURS * 60)
    .sort((a, b) => Math.abs(a.minutes) - Math.abs(b.minutes));
  const suggestions: PlaceSuggestion[] = [];
  for (const { item, minutes } of candidates) {
    const lat = item.lat!;
    const lon = item.lon!;
    if (suggestions.some((known) => Math.abs(known.lat - lat) < SAME_PLACE_DEGREES && Math.abs(known.lon - lon) < SAME_PLACE_DEGREES)) continue;
    suggestions.push({ lat, lon, from: item, minutes: Math.round(minutes) });
    if (suggestions.length >= limit) break;
  }
  return suggestions;
}

/** « 12 min avant », « 2 h 05 après », « à la même minute ». */
export function formatGap(minutes: number): string {
  const absolute = Math.abs(minutes);
  if (absolute < 1) return 'à la même minute';
  const side = minutes < 0 ? 'avant' : 'après';
  if (absolute < 60) return `${absolute} min ${side}`;
  const hours = Math.floor(absolute / 60);
  const rest = absolute % 60;
  return `${hours} h${rest > 0 ? ` ${String(rest).padStart(2, '0')}` : ''} ${side}`;
}

// ---------------------------------------------------------------------------
// Recherche d'une ville dans la liste hors ligne
// ---------------------------------------------------------------------------

export interface CityMatch extends ManualPlace {
  name: string;
  country: string;
  index: number;
}

/**
 * Villes dont le nom commence par la recherche (puis celles qui la contiennent), les plus
 * peuplées d'abord. Sans accents ni majuscules : « saint etienne » trouve « Saint-Étienne ».
 */
export function searchCities(index: CityIndex, query: string, limit = 8): CityMatch[] {
  const wanted = normalizeText(query).replace(/[-']/g, ' ').trim();
  if (wanted.length < 2) return [];
  const starts: number[] = [];
  const contains: number[] = [];
  for (let city = 0; city < index.names.length; city++) {
    // « Londres » comme « London ».
    const names = [...new Set([index.names[city], index.originalNames[city]])].map((name) => normalizeText(name).replace(/[-']/g, ' '));
    if (names.some((name) => name.startsWith(wanted))) starts.push(city);
    else if (names.some((name) => name.includes(wanted))) contains.push(city);
  }
  // L'étendue estimée croît avec la population : elle sert à classer.
  const byPopulation = (a: number, b: number) => index.radii[b] - index.radii[a];
  return [...starts.sort(byPopulation), ...contains.sort(byPopulation)]
    .slice(0, limit)
    .map((city) => ({ name: index.names[city], country: index.countries[city], index: city, lat: index.lats[city], lon: index.lons[city] }));
}
