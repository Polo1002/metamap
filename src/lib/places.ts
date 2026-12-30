import { useEffect, useState } from 'react';
import type { MediaItem } from '../types';

/**
 * Villes connues hors ligne (GeoNames, villes de plus de 15 000 habitants) : nommer le lieu d'une
 * photo sans rien demander à Internet, et ranger les lieux par pays puis par ville.
 */

export interface CityIndex {
  names: string[];
  /** Noms du fichier d'origine (« London » pour « Londres »), pour trouver une ville sous ses deux noms. */
  originalNames: string[];
  countries: string[];
  lats: Float64Array;
  lons: Float64Array;
  /** Étendue estimée de chaque ville (km), d'après sa population. */
  radii: Float64Array;
  /** Villes rangées par case d'un degré de côté. */
  cells: Map<number, number[]>;
  /** Fuseaux horaires de chaque pays, avec la position d'une ville repère. */
  zones: Map<string, TimeZone[]>;
}

interface TimeZone {
  name: string;
  lat: number;
  lon: number;
}

/** Fichiers facultatifs : noms français (villes-fr.tsv) et fuseaux horaires (fuseaux.tsv). */
export interface CityExtras {
  french?: string;
  zones?: string;
}

export interface NearestCity {
  name: string;
  country: string;
  /** Rang de la ville dans l'index : deux villes du même nom restent distinctes. */
  index: number;
  /** Distance au centre de la ville. */
  distanceKm: number;
  /** Distance au-delà de l'étendue estimée de la ville (0 : dans la ville). */
  outsideKm: number;
}

/** Au-delà, la photo est « loin de toute ville » plutôt que rattachée à une ville sans rapport. */
export const MAX_CITY_DISTANCE_KM = 150;

const EARTH_RADIUS_KM = 6371;
const KM_PER_DEGREE = 111.2;
/**
 * Densité supposée pour estimer l'étendue d'une ville d'après sa population : Paris couvre ainsi
 * 6,7 km autour de son centre, une ville de 30 000 habitants un peu moins d'un kilomètre. Une photo
 * prise au Trocadéro est à Paris, pas à Boulogne dont le centre est presque aussi proche.
 */
const PEOPLE_PER_KM2 = 15_000;
/** Étendue de la plus grande ville estimée (Tokyo, Shanghai) : marge de recherche autour d'un point. */
const LARGEST_RADIUS_KM = 25;

const radiusKm = (thousands: number) => Math.sqrt((Math.max(1, thousands) * 1000) / (Math.PI * PEOPLE_PER_KM2));

const wrapLonCell = (cell: number) => ((cell % 360) + 360) % 360;
const cellKey = (latCell: number, lonCell: number) => (latCell + 90) * 360 + wrapLonCell(lonCell);

const dataLines = (text = '') => text.split('\n').filter((line) => line && !line.startsWith('#')).map((line) => line.split('\t'));

function parseZones(text?: string): Map<string, TimeZone[]> {
  const zones = new Map<string, TimeZone[]>();
  for (const [name, country, lat, lon] of dataLines(text)) {
    zones.set(country, [...(zones.get(country) ?? []), { name, lat: Number(lat) / 1000, lon: Number(lon) / 1000 }]);
  }
  return zones;
}

/**
 * Lit le fichier des villes : « nom, pays, latitude, longitude, population » (positions en millièmes de
 * degré, population en milliers, facultative), lignes « # » ignorées.
 */
export function parseCities(text: string, extras: CityExtras = {}): CityIndex {
  const french = new Map(dataLines(extras.french).map(([country, name, translated]) => [`${country}:${name}`, translated]));
  const names: string[] = [];
  const originalNames: string[] = [];
  const countries: string[] = [];
  const lats: number[] = [];
  const lons: number[] = [];
  const radii: number[] = [];
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [name, country, lat, lon, population] = line.split('\t');
    const latitude = Number(lat) / 1000;
    const longitude = Number(lon) / 1000;
    if (!name || !country || !Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
    names.push(french.get(`${country}:${name}`) ?? name);
    originalNames.push(name);
    countries.push(country);
    lats.push(latitude);
    lons.push(longitude);
    radii.push(radiusKm(Number(population) || 1));
  }

  const cells = new Map<number, number[]>();
  lats.forEach((lat, index) => {
    const key = cellKey(Math.floor(lat), Math.floor(lons[index]));
    const cell = cells.get(key);
    if (cell) cell.push(index);
    else cells.set(key, [index]);
  });
  return { names, originalNames, countries, lats: Float64Array.from(lats), lons: Float64Array.from(lons), radii: Float64Array.from(radii), cells, zones: parseZones(extras.zones) };
}

function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Ville d'un point : celle dont il est le moins loin de l'étendue estimée ; entre deux villes qui le
 * couvrent toutes deux, la plus proche de son centre. Null si aucune n'est à moins de `maxKm`.
 */
export function nearestCity(index: CityIndex, lat: number, lon: number, maxKm = MAX_CITY_DISTANCE_KM): NearestCity | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const latCell = Math.floor(lat);
  const lonCell = Math.floor(lon);
  // Cases à parcourir : une case fait 111 km du nord au sud, moins d'est en ouest quand on monte en latitude.
  const reachKm = maxKm + LARGEST_RADIUS_KM;
  const latReach = Math.ceil(reachKm / KM_PER_DEGREE);
  const narrowest = Math.cos((Math.min(89, Math.abs(lat) + latReach) * Math.PI) / 180);
  const lonReach = Math.min(180, Math.ceil(reachKm / (KM_PER_DEGREE * narrowest)));

  let best = -1;
  let bestOutside = Infinity;
  let bestDistance = Infinity;
  for (let dLat = -latReach; dLat <= latReach; dLat++) {
    const row = latCell + dLat;
    if (row < -90 || row > 89) continue;
    for (let dLon = -lonReach; dLon <= lonReach; dLon++) {
      const cell = index.cells.get(cellKey(row, lonCell + dLon));
      if (!cell) continue;
      for (const city of cell) {
        const distance = distanceKm(lat, lon, index.lats[city], index.lons[city]);
        const outside = Math.max(0, distance - index.radii[city]);
        if (outside > maxKm) continue;
        if (outside < bestOutside || (outside === bestOutside && distance < bestDistance)) {
          best = city;
          bestOutside = outside;
          bestDistance = distance;
        }
      }
    }
  }
  return best < 0
    ? null
    : { name: index.names[best], country: index.countries[best], index: best, distanceKm: bestDistance, outsideKm: bestOutside };
}

/**
 * Fuseau horaire d'un point (« America/New_York ») : celui de son pays ou, s'il en a plusieurs, celui
 * dont la ville repère est la plus proche. Null loin de toute ville, en pleine mer par exemple.
 */
export function timeZoneAt(index: CityIndex, lat: number, lon: number): string | null {
  const city = nearestCity(index, lat, lon);
  const zones = city && index.zones.get(city.country);
  if (!zones) return null;
  if (zones.length === 1) return zones[0].name;
  const distances = zones.map((zone) => distanceKm(lat, lon, zone.lat, zone.lon));
  return zones[distances.indexOf(Math.min(...distances))].name;
}

/** « Près de Lyon », « Près d’Annecy », « Près du Havre », « Près des Sables-d’Olonne ». */
export function nearCity(name: string): string {
  if (/^Le /.test(name)) return `Près du ${name.slice(3)}`;
  if (/^Les /.test(name)) return `Près des ${name.slice(4)}`;
  return /^[aeiouyàâäéèêëîïôöùûü]/i.test(name) ? `Près d’${name}` : `Près de ${name}`;
}

const countryNames = new Map<string, string>();
let regionNames: Intl.DisplayNames | null | undefined;

/** Nom du pays en français (« FR » → « France »), d'après le navigateur. */
export function countryName(code: string): string {
  const cached = countryNames.get(code);
  if (cached) return cached;
  if (regionNames === undefined) {
    try {
      regionNames = new Intl.DisplayNames(['fr'], { type: 'region' });
    } catch {
      regionNames = null;
    }
  }
  let name = code;
  try {
    name = regionNames?.of(code) ?? code;
  } catch {
    // Code inconnu du navigateur : on garde le code.
  }
  countryNames.set(code, name);
  return name;
}

export interface PlaceCity {
  key: string;
  name: string;
  country: string;
  items: MediaItem[];
}

export interface PlaceCountry {
  /** Code ISO du pays ; vide pour les photos loin de toute ville. */
  code: string;
  name: string;
  count: number;
  cities: PlaceCity[];
}

export const FAR_AWAY_LABEL = 'Loin de toute ville';

const collator = new Intl.Collator('fr', { sensitivity: 'base' });
const byCountThenName = <T extends { name: string }>(count: (value: T) => number) => (a: T, b: T) =>
  count(b) - count(a) || collator.compare(a.name, b.name);

/** Range des groupes de photos (même position) par pays puis par ville, les plus fournis d'abord. */
export function groupByCountry(points: Array<{ lat: number; lon: number; items: MediaItem[] }>, index: CityIndex): PlaceCountry[] {
  const cities = new Map<string, PlaceCity>();
  // Les photos d'un même endroit ont des positions presque identiques : une recherche par carré de 100 m.
  const nearby = new Map<string, NearestCity | null>();
  for (const point of points) {
    const square = `${point.lat.toFixed(3)},${point.lon.toFixed(3)}`;
    let city = nearby.get(square);
    if (city === undefined) {
      city = nearestCity(index, point.lat, point.lon);
      nearby.set(square, city);
    }
    const key = city ? String(city.index) : 'loin';
    const entry = cities.get(key);
    if (entry) entry.items.push(...point.items);
    else cities.set(key, { key, name: city?.name ?? FAR_AWAY_LABEL, country: city?.country ?? '', items: [...point.items] });
  }

  const countries = new Map<string, PlaceCountry>();
  for (const city of cities.values()) {
    const country = countries.get(city.country);
    if (country) {
      country.cities.push(city);
      country.count += city.items.length;
    } else {
      countries.set(city.country, {
        code: city.country,
        name: city.country ? countryName(city.country) : 'Ailleurs',
        count: city.items.length,
        cities: [city],
      });
    }
  }

  const sorted = Array.from(countries.values());
  for (const country of sorted) country.cities.sort(byCountThenName((city: PlaceCity) => city.items.length));
  sorted.sort(byCountThenName((country: PlaceCountry) => country.count));
  // Les photos loin de toute ville passent en dernier.
  return [...sorted.filter((country) => country.code), ...sorted.filter((country) => !country.code)];
}

/** Libellé d'un lieu : « Lyon, France », ou « Près de Lyon, France » quand la photo est à l'écart. */
export function cityLabel(city: NearestCity): string {
  return `${city.outsideKm > 10 ? nearCity(city.name) : city.name}, ${countryName(city.country)}`;
}

let loading: Promise<CityIndex> | null = null;

/** Charge les villes une seule fois, à la première demande (le fichier ne fait pas partie du démarrage). */
export function loadCityIndex(): Promise<CityIndex> {
  loading ??= Promise.all([import('../data/villes.tsv?raw'), import('../data/villes-fr.tsv?raw'), import('../data/fuseaux.tsv?raw')]).then(([cities, french, zones]) =>
    parseCities(cities.default, { french: french.default, zones: zones.default }),
  );
  loading.catch(() => {
    loading = null;
  });
  return loading;
}

/** Index des villes, null tant qu'il se charge (ou si `enabled` est faux). */
export function useCityIndex(enabled = true): CityIndex | null {
  const [index, setIndex] = useState<CityIndex | null>(null);
  useEffect(() => {
    if (!enabled || index) return;
    let active = true;
    loadCityIndex().then(
      (loaded) => active && setIndex(loaded),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [enabled, index]);
  return enabled ? index : null;
}
