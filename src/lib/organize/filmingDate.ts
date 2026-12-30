import { timeZoneAt, type CityIndex } from '../places';
import { clockFromName } from './fileNames';

/**
 * Jour et heure d'une vidéo là où elle a été filmée. Une photo porte l'heure de l'endroit ; une vidéo,
 * l'heure universelle, que l'ordinateur traduit en heure d'ici. Filmée à Miami à 20 h, elle paraît
 * dater du lendemain à 2 h du matin, et irait dans un autre dossier que les photos de la soirée.
 */

/** Écart possible entre l'heure universelle et celle d'un lieu, plus la durée d'un long film. */
const MAX_SHIFT_MS = 26 * 3_600_000;
/** Une vidéo sans position a sans doute été filmée là où se trouvait l'appareil à ce moment-là. */
const NEARBY_MS = 12 * 3_600_000;

export interface Sighting {
  time: number;
  lat: number;
  lon: number;
}

const formats = new Map<string, Intl.DateTimeFormat | null>();

function formatFor(zone: string): Intl.DateTimeFormat | null {
  let format = formats.get(zone);
  if (format === undefined) {
    try {
      const two = '2-digit';
      format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: two, day: two, hour: two, minute: two, second: two });
    } catch {
      format = null; // Fuseau inconnu de ce système.
    }
    formats.set(zone, format);
  }
  return format;
}

/** Ce qu'affichait une horloge de ce fuseau à cet instant. */
export function clockIn(zone: string, instant: Date): Date | null {
  const parts = formatFor(zone)?.formatToParts(instant);
  if (!parts) return null;
  const read = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return new Date(read('year'), read('month') - 1, read('day'), read('hour'), read('minute'), read('second'));
}

/** En pleine mer, l'heure suit la longitude : une heure tous les quinze degrés. */
function clockAtSea(lon: number, instant: Date): Date {
  const shifted = new Date(instant.getTime() + Math.round(lon / 15) * 3_600_000);
  return new Date(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), shifted.getUTCHours(), shifted.getUTCMinutes(), shifted.getUTCSeconds());
}

/** `sightings` : positions connues des autres prises, de la plus ancienne à la plus récente. */
export function filmingDate(name: string, video: { date: Date; lat?: number; lon?: number }, sightings: readonly Sighting[], cities: CityIndex | null, now?: Date): Date {
  const instant = video.date.getTime();
  const written = clockFromName(name, now);
  if (written && Math.abs(written.getTime() - instant) < MAX_SHIFT_MS) return written;

  const place = video.lat !== undefined && video.lon !== undefined ? { lat: video.lat, lon: video.lon } : closest(sightings, instant);
  if (!place || !cities) return video.date;
  const zone = timeZoneAt(cities, place.lat, place.lon);
  return (zone ? clockIn(zone, video.date) : clockAtSea(place.lon, video.date)) ?? video.date;
}

function closest(sightings: readonly Sighting[], time: number): Sighting | null {
  let low = 0;
  let high = sightings.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sightings[middle].time < time) low = middle + 1;
    else high = middle;
  }
  const near = [sightings[low - 1], sightings[low]].filter((entry) => entry !== undefined && Math.abs(entry.time - time) <= NEARBY_MS);
  return near.sort((a, b) => Math.abs(a.time - time) - Math.abs(b.time - time))[0] ?? null;
}
