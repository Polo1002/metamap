import type { Album, MediaItem } from '../types';
import { cameraLabel, lensLabel } from './metadataParsers';
import { cityLabel, nearestCity, type CityIndex } from './places';

/**
 * Informations des photos en tableau CSV, au format attendu par Numbers et Excel en français :
 * colonnes séparées par des points-virgules, virgule décimale, marque UTF-8 en tête pour les accents.
 */

const SEPARATOR = ';';

interface CsvContext {
  favorites: ReadonlySet<string>;
  albums: Album[];
  /** Villes connues hors ligne, pour la colonne Lieu (facultatif). */
  cities?: CityIndex | null;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Date et heure locales, lisibles et triables : « 2026-03-19 15:46:02 ». */
export function formatCsvDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

const decimal = (value: number | undefined, digits: number) =>
  value === undefined || !Number.isFinite(value) ? '' : String(Math.round(value * 10 ** digits) / 10 ** digits).replace('.', ',');

/** Échappe une cellule : guillemets si elle contient un séparateur, un guillemet ou un retour à la ligne. */
export function csvCell(value: string | number | undefined | null): string {
  if (value === undefined || value === null) return '';
  const text = String(value);
  // Une cellule qui commence par = + - @ serait lue comme une formule par le tableur.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[";\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

const HEADERS = [
  'Nom',
  'Dossier',
  'Chemin',
  'Type',
  'Format',
  'Date',
  'Date de prise de vue connue',
  'Appareil',
  'Objectif',
  'Réglages',
  'Largeur (px)',
  'Hauteur (px)',
  'Durée (s)',
  'Images par seconde',
  'Codec',
  'Latitude',
  'Longitude',
  'Lieu',
  'Lieu ajouté à la main',
  'Taille (octets)',
  'Favori',
  'Albums',
];

export function buildCsv(items: MediaItem[], context: CsvContext): string {
  const albumsOf = new Map<string, string[]>();
  for (const album of context.albums) {
    for (const id of album.mediaIds) albumsOf.set(id, [...(albumsOf.get(id) ?? []), album.name]);
  }
  const rows = items.map((item) => {
    const located = item.lat !== undefined && item.lon !== undefined;
    const city = located && context.cities ? nearestCity(context.cities, item.lat!, item.lon!) : null;
    return [
      item.name,
      item.dir || item.root,
      item.file.path ?? '',
      item.kind === 'video' ? 'Vidéo' : 'Photo',
      item.ext.toUpperCase(),
      formatCsvDate(item.date),
      item.hasCaptureDate ? 'oui' : 'non',
      cameraLabel(item.make, item.model) ?? '',
      lensLabel(item.lens, item.model) ?? '',
      item.settings.join(', '),
      item.width || '',
      item.height || '',
      decimal(item.duration, 2),
      decimal(item.fps, 3),
      item.codec ?? '',
      decimal(item.lat, 6),
      decimal(item.lon, 6),
      city ? cityLabel(city) : '',
      located ? (item.manualPlace ? 'oui' : 'non') : '',
      item.size,
      context.favorites.has(item.id) ? 'oui' : 'non',
      (albumsOf.get(item.id) ?? []).join(', '),
    ]
      .map(csvCell)
      .join(SEPARATOR);
  });
  return `\uFEFF${[HEADERS.map(csvCell).join(SEPARATOR), ...rows].join('\r\n')}\r\n`;
}

/** Nom de fichier proposé : « MetaMap-informations-2026-12-17.csv ». */
export function csvFileName(now = new Date()): string {
  return `MetaMap-informations-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.csv`;
}
