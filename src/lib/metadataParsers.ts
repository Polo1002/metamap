import { formatNumber } from './format';

/** Écarte les dates absurdes : QuickTime renvoie 1904 ou 1970 quand la date n'est pas renseignée. */
export function isPlausibleDate(date: unknown): date is Date {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return false;
  const year = date.getFullYear();
  return year >= 1971 && date.getTime() <= Date.now() + 2 * 24 * 3600 * 1000;
}

/**
 * Dates telles que les écrit MediaInfo :
 * « 2024-01-01 12:00:00 UTC », « UTC 2024-01-01 12:00:00 », « 2023-05-01T12:00:00+0200 ».
 * Une date sans fuseau est en UTC (convention QuickTime).
 */
export function parseVideoDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  let text = value.trim();
  if (!text) return null;

  const hadUtcMarker = /\bUTC\b/i.test(text);
  text = text.replace(/\bUTC\b/gi, '').trim().replace(' ', 'T');
  // « +0200 » → « +02:00 » (format accepté par tous les navigateurs).
  text = text.replace(/([+-])(\d{2})(\d{2})$/, '$1$2:$3');
  const hasZone = /(Z|[+-]\d{2}:\d{2})$/.test(text);
  if (!hasZone && (hadUtcMarker || /T\d{2}:\d{2}/.test(text))) text += 'Z';

  const date = new Date(text);
  return isPlausibleDate(date) ? date : null;
}

/** Date EXIF « 2024:07:14 10:00:00 », en heure locale comme le fait exifr ; null si absente ou absurde. */
export function parseExifDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const [year, month, day, hours, minutes, seconds] = value.trim().split(/[-: T]/).map(Number);
  if (!year || !month || !day) return null;
  const date = new Date(year, month - 1, day, hours || 0, minutes || 0, Math.floor(seconds || 0));
  return isPlausibleDate(date) ? date : null;
}

export function isValidCoordinate(lat: unknown, lon: unknown): boolean {
  if (typeof lat !== 'number' || typeof lon !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
  // (0, 0) est presque toujours une valeur par défaut, pas un vrai lieu.
  return !(lat === 0 && lon === 0);
}

/**
 * Coordonnées des vidéos : ISO 6709 (« +48.8566+002.3522+035.000/ », iPhone)
 * ou forme lisible (« 48.856598°N 2.352188°E »).
 */
export function parseLocation(value: unknown): { lat: number; lon: number } | null {
  if (typeof value !== 'string') return null;

  const iso = value.match(/([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/);
  if (iso) {
    const lat = Number.parseFloat(iso[1]);
    const lon = Number.parseFloat(iso[2]);
    if (isValidCoordinate(lat, lon)) return { lat, lon };
  }

  const readable = value.match(/(\d+(?:\.\d+)?)\s*°?\s*([NS])[\s,]+(\d+(?:\.\d+)?)\s*°?\s*([EWO])/i);
  if (readable) {
    let lat = Number.parseFloat(readable[1]);
    let lon = Number.parseFloat(readable[3]);
    if (readable[2].toUpperCase() === 'S') lat = -lat;
    if (/[WO]/i.test(readable[4])) lon = -lon;
    if (isValidCoordinate(lat, lon)) return { lat, lon };
  }

  return null;
}

/** Orientations EXIF 5 à 8 : l'image est tournée d'un quart de tour, largeur et hauteur s'inversent. */
export function isQuarterTurn(orientation: unknown): boolean {
  if (typeof orientation === 'number') return orientation >= 5 && orientation <= 8;
  if (typeof orientation === 'string') return /90|270/.test(orientation);
  return false;
}

export function isQuarterTurnRotation(rotation: unknown): boolean {
  const degrees = typeof rotation === 'string' ? Number.parseFloat(rotation) : rotation;
  if (typeof degrees !== 'number' || !Number.isFinite(degrees)) return false;
  const normalized = ((Math.round(degrees) % 360) + 360) % 360;
  return normalized === 90 || normalized === 270;
}

export function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  // Certains appareils remplissent les champs de caractères nuls ou d'espaces.
  const text = value.replace(/\0/g, '').trim();
  return text || undefined;
}

export function formatExposure(exposureTime: unknown): string | undefined {
  if (typeof exposureTime !== 'number' || exposureTime <= 0) return undefined;
  if (exposureTime >= 1) return `${formatNumber(exposureTime, 1)} s`;
  return `1/${Math.round(1 / exposureTime)} s`;
}

/** Réglages de prise de vue lisibles, dans l'ordre habituel des photographes. */
export function describeCameraSettings(exif: Record<string, unknown>): string[] {
  const parts: string[] = [];
  if (typeof exif.FNumber === 'number') parts.push(`f/${formatNumber(exif.FNumber, 1)}`);
  const exposure = formatExposure(exif.ExposureTime);
  if (exposure) parts.push(exposure);
  if (typeof exif.FocalLength === 'number') parts.push(`${formatNumber(exif.FocalLength, 1)} mm`);
  const iso = exif.ISO ?? exif.ISOSpeedRatings ?? exif.PhotographicSensitivity;
  const isoValue = Array.isArray(iso) ? iso[0] : iso;
  if (typeof isoValue === 'number') parts.push(`ISO ${isoValue}`);
  return parts;
}

/** Évite les doublons du type « Apple Apple iPhone 14 ». */
export function cameraLabel(make?: string, model?: string): string | undefined {
  if (make && model) return model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`;
  return model ?? make;
}

/** Désignations des caméras d'iPhone et d'iPad, de la plus précise à la plus générale. */
const LENS_NAMES: Array<[RegExp, string]> = [
  [/\bback triple camera\b/i, 'Triple caméra arrière'],
  [/\bback dual wide camera\b/i, 'Double caméra grand-angle arrière'],
  [/\bback dual camera\b/i, 'Double caméra arrière'],
  [/\bback ultra wide camera\b/i, 'Caméra ultra grand-angle arrière'],
  [/\bback telephoto camera\b/i, 'Téléobjectif arrière'],
  [/\bback wide camera\b/i, 'Caméra grand-angle arrière'],
  [/\bback camera\b/i, 'Caméra arrière'],
  [/\bfront truedepth camera\b/i, 'Caméra TrueDepth avant'],
  [/\bfront camera\b/i, 'Caméra avant'],
];

/**
 * Objectif lisible : « iPhone 8 back camera 6.86mm f/1.78 » devient « Caméra arrière 6,86 mm f/1,78 »
 * (le modèle, déjà affiché, est retiré ; nombres à la française).
 */
export function lensLabel(lens: string | undefined, model?: string): string | undefined {
  let text = lens?.trim();
  if (!text) return undefined;
  if (model && text.toLowerCase().startsWith(model.toLowerCase())) text = text.slice(model.length).trim();
  for (const [pattern, name] of LENS_NAMES) {
    if (pattern.test(text)) {
      text = text.replace(pattern, name);
      break;
    }
  }
  text = text
    .replace(/(\d+(?:\.\d+)?)\s*mm\b/gi, (_, value: string) => `${value.replace('.', ',')} mm`)
    .replace(/\bf\/(\d+(?:\.\d+)?)/gi, (_, value: string) => `f/${value.replace('.', ',')}`)
    .replace(/\s+/g, ' ')
    .trim();
  return text || undefined;
}

const SCREENSHOT_PATTERN =
  /screenshot|screen[ _-]?shot|screen[ _-]?recording|capture d[’'\s]?[ée]cran|capture[ _-]|enregistrement d[’'\s]?[ée]cran|enregistrement de l[’'\s]?[ée]cran|videocapture|bildschirmfoto/i;

export function isScreenshotName(name: string): boolean {
  return SCREENSHOT_PATTERN.test(name);
}
