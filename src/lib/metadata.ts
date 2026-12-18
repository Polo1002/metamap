import exifr from 'exifr';
import type { MediaInfo } from 'mediainfo.js';
import type { MediaItem, SourceFile } from '../types';
import type { NativeMediaInfo } from '../platform/desktop';
import type { MediaFile } from './mediaFile';
import { detectKind, getExtension } from './files';
import { readImageSize } from './imageSize';
import {
  cleanText,
  describeCameraSettings,
  isPlausibleDate,
  isQuarterTurn,
  isQuarterTurnRotation,
  isValidCoordinate,
  parseExifDate,
  parseLocation,
  parseVideoDate,
} from './metadataParsers';
import { basename, dirname, rootOf } from './paths';
import { withTimeout } from './utils';

type Track = Record<string, unknown>;
type Dictionary = Record<string, unknown>;

const EXIF_TIMEOUT_MS = 10_000;
const VIDEO_TIMEOUT_MS = 20_000;
const VIDEO_PROBE_TIMEOUT_MS = 8_000;

// ---------------------------------------------------------------------------
// MediaInfo (vidéos) : chargé à la demande. Une instance n'analyse qu'un fichier à la fois ; avec
// plusieurs instances, les lectures du fichier suivant se font pendant l'analyse du précédent, et
// les vidéos ne fixent plus à elles seules la durée de l'import.
// ---------------------------------------------------------------------------

const VIDEO_ANALYSES = 2;
/** Instances fermées après ce délai sans vidéo : leur mémoire est rendue une fois l'import terminé. */
const IDLE_CLOSE_MS = 30_000;

type MediaInfoFactory = (typeof import('mediainfo.js'))['default'];
let factoryPromise: Promise<{ factory: MediaInfoFactory; wasmUrl: string }> | null = null;

function loadFactory() {
  if (!factoryPromise) {
    factoryPromise = Promise.all([import('mediainfo.js'), import('mediainfo.js/MediaInfoModule.wasm?url')]).then(
      ([{ default: factory }, { default: wasmUrl }]) => ({ factory, wasmUrl }),
    );
    factoryPromise.catch(() => {
      factoryPromise = null;
    });
  }
  return factoryPromise;
}

/** Une place d'analyse ; son instance MediaInfo n'est créée qu'à sa première vidéo. */
interface AnalysisSlot {
  instance: Promise<MediaInfo<'object'>> | null;
}

// Pile : les places déjà servies (instance prête) repartent en premier.
const freeSlots: AnalysisSlot[] = Array.from({ length: VIDEO_ANALYSES }, () => ({ instance: null }));
const waitingForSlot: Array<(slot: AnalysisSlot) => void> = [];

let idleTimer: ReturnType<typeof setTimeout> | undefined;

function acquireSlot(): Promise<AnalysisSlot> {
  clearTimeout(idleTimer);
  const slot = freeSlots.pop();
  return slot ? Promise.resolve(slot) : new Promise((resolve) => waitingForSlot.push(resolve));
}

function releaseSlot(slot: AnalysisSlot) {
  const next = waitingForSlot.shift();
  if (next) {
    next(slot);
    return;
  }
  freeSlots.push(slot);
  if (freeSlots.length === VIDEO_ANALYSES) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (freeSlots.length === VIDEO_ANALYSES) for (const idle of freeSlots) void resetSlot(idle);
    }, IDLE_CLOSE_MS);
  }
}

function instanceOf(slot: AnalysisSlot): Promise<MediaInfo<'object'>> {
  if (!slot.instance) {
    const created = loadFactory().then(({ factory, wasmUrl }) => factory({ format: 'object', locateFile: () => wasmUrl }));
    slot.instance = created;
    created.catch(() => {
      if (slot.instance === created) slot.instance = null;
    });
  }
  return slot.instance;
}

/** Après une erreur ou un délai dépassé, l'instance peut être bloquée : la place en recréera une. */
async function resetSlot(slot: AnalysisSlot) {
  const current = slot.instance;
  slot.instance = null;
  try {
    (await current)?.close();
  } catch {
    // Instance déjà inutilisable.
  }
}

async function analyzeVideo(file: MediaFile): Promise<Track[]> {
  const slot = await acquireSlot();
  try {
    const mediaInfo = await instanceOf(slot);
    const readChunk = (size: number, offset: number) => file.read(offset, Math.min(offset + size, file.size));
    const result = await withTimeout(mediaInfo.analyzeData(file.size, readChunk), VIDEO_TIMEOUT_MS, 'Analyse vidéo');
    return (result?.media?.track ?? []) as unknown as Track[];
  } catch (error) {
    await resetSlot(slot);
    throw error;
  } finally {
    releaseSlot(slot);
  }
}

function flattenTrack(track: Track): Dictionary {
  const { extra, ...rest } = track;
  return { ...rest, ...(extra && typeof extra === 'object' ? (extra as Dictionary) : {}) };
}

function toNumber(value: unknown): number | undefined {
  const number = typeof value === 'string' ? Number.parseFloat(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
}

// ---------------------------------------------------------------------------
// Dimensions d'une vidéo via le navigateur (secours si MediaInfo échoue).
// ---------------------------------------------------------------------------

async function probeVideoSize(file: MediaFile): Promise<{ width: number; height: number; duration?: number }> {
  // Dans l'application, le fichier a déjà une adresse ; dans le navigateur, on en crée une provisoire.
  const ownsUrl = !file.directUrl;
  const url = file.directUrl ?? URL.createObjectURL(await file.blob());
  return new Promise((resolve) => {
    const video = document.createElement('video');
    let settled = false;
    const finish = (result: { width: number; height: number; duration?: number }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      if (ownsUrl) URL.revokeObjectURL(url);
      resolve(result);
    };
    // Codec non pris en charge (HEVC sous certains systèmes) : aucun événement n'arrive jamais.
    const timer = setTimeout(() => finish({ width: 0, height: 0 }), VIDEO_PROBE_TIMEOUT_MS);
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () =>
      finish({
        width: video.videoWidth,
        height: video.videoHeight,
        duration: Number.isFinite(video.duration) ? video.duration : undefined,
      });
    video.onerror = () => finish({ width: 0, height: 0 });
    video.src = url;
  });
}

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

function baseItem(source: SourceFile, kind: MediaItem['kind']): MediaItem {
  const { file, path } = source;
  return {
    id: path,
    root: rootOf(path),
    dir: dirname(path),
    file,
    name: basename(path),
    ext: getExtension(file.name),
    kind,
    date: new Date(file.lastModified || Date.now()),
    hasCaptureDate: false,
    size: file.size,
    lastModified: file.lastModified,
    width: 0,
    height: 0,
    settings: [],
    metadataCount: 0,
  };
}

async function extractImage(source: SourceFile): Promise<MediaItem> {
  const item = baseItem(source, 'image');
  let orientation: unknown;

  try {
    const exif = (await withTimeout(
      exifr.parse(source.file.exifInput, {
        tiff: true,
        exif: true,
        gps: true,
        ifd1: false,
        xmp: false,
        icc: false,
        iptc: false,
        translateValues: false,
        mergeOutput: true,
      }),
      EXIF_TIMEOUT_MS,
      'Lecture EXIF',
    )) as Dictionary | undefined;

    if (exif) {
      item.metadataCount = Object.keys(exif).length;
      const date = exif.DateTimeOriginal ?? exif.CreateDate ?? exif.DateTimeDigitized;
      if (isPlausibleDate(date)) {
        item.date = date;
        item.hasCaptureDate = true;
      }
      item.make = cleanText(exif.Make);
      item.model = cleanText(exif.Model);
      item.lens = cleanText(exif.LensModel);
      item.description = cleanText(exif.ImageDescription);
      item.settings = describeCameraSettings(exif);
      if (isValidCoordinate(exif.latitude, exif.longitude)) {
        item.lat = exif.latitude as number;
        item.lon = exif.longitude as number;
      }
      item.width = toNumber(exif.ExifImageWidth) ?? toNumber(exif.PixelXDimension) ?? toNumber(exif.ImageWidth) ?? 0;
      item.height = toNumber(exif.ExifImageHeight) ?? toNumber(exif.PixelYDimension) ?? toNumber(exif.ImageHeight) ?? 0;
      orientation = exif.Orientation;
    }
  } catch {
    // Pas de métadonnées lisibles : on garde les valeurs du fichier.
  }

  if (!item.width || !item.height) {
    const size = await readImageSize(source.file);
    if (size) {
      item.width = size.width;
      item.height = size.height;
    }
  }

  if (isQuarterTurn(orientation)) {
    [item.width, item.height] = [item.height, item.width];
  }

  return item;
}

async function extractVideo(source: SourceFile): Promise<MediaItem> {
  const item = baseItem(source, 'video');
  let rotation: unknown;

  try {
    const tracks = await analyzeVideo(source.file);
    const general = flattenTrack(tracks.find((track) => track['@type'] === 'General') ?? {});
    const video = flattenTrack(tracks.find((track) => track['@type'] === 'Video') ?? {});

    item.metadataCount = Object.keys(general).length;

    const date =
      parseVideoDate(general.com_apple_quicktime_creationdate) ??
      parseVideoDate(general.Recorded_Date) ??
      parseVideoDate(general.Encoded_Date) ??
      parseVideoDate(general.Tagged_Date) ??
      parseVideoDate(video.Encoded_Date);
    if (date) {
      item.date = date;
      item.hasCaptureDate = true;
    }

    // MediaInfo range la marque et le modèle de l'appareil sous Encoded_Hardware_*.
    item.make = cleanText(general.Encoded_Hardware_CompanyName ?? general.com_apple_quicktime_make ?? general.com_android_manufacturer);
    item.model = cleanText(general.Encoded_Hardware_Name ?? general.com_apple_quicktime_model ?? general.com_android_model);
    item.description = cleanText(general.Description ?? general.Comment);

    const location =
      parseLocation(general.com_apple_quicktime_location_ISO6709) ??
      parseLocation(general.Recorded_Location) ??
      parseLocation(general.xyz);
    if (location) {
      item.lat = location.lat;
      item.lon = location.lon;
    }

    item.width = toNumber(video.Width) ?? 0;
    item.height = toNumber(video.Height) ?? 0;
    item.duration = toNumber(general.Duration) ?? toNumber(video.Duration);
    item.fps = toNumber(video.FrameRate) ?? toNumber(general.FrameRate);
    item.codec = cleanText(video.Format);
    rotation = video.Rotation;
  } catch (error) {
    console.warn(`Métadonnées vidéo illisibles pour ${source.path}`, error);
  }

  if (isQuarterTurnRotation(rotation)) {
    [item.width, item.height] = [item.height, item.width];
  }

  if (!item.width || !item.height) {
    const probe = await probeVideoSize(source.file);
    item.width = probe.width;
    item.height = probe.height;
    item.duration ??= probe.duration;
  }

  item.settings = videoSettings(item);
  return item;
}

function videoSettings(item: MediaItem): string[] {
  const settings: string[] = [];
  if (item.codec) settings.push(item.codec);
  if (item.fps) settings.push(`${Math.round(item.fps * 100) / 100} i/s`);
  return settings;
}

/**
 * Application Mac : élément construit à partir des informations lues par macOS. null si elles ne
 * suffisent pas (vidéo sans dimensions) : la lecture dans la page prend alors le relais.
 */
export function fromNativeInfo(source: SourceFile, info: NativeMediaInfo): MediaItem | null {
  const kind = detectKind(source.file.name, source.file.type);
  if (kind !== 'image' && kind !== 'video') return null;
  if (kind === 'video' && (!info.width || !info.height)) return null;
  const item = baseItem(source, kind);
  item.width = info.width;
  item.height = info.height;
  item.metadataCount = info.metadataCount;
  const date = kind === 'image' ? parseExifDate(info.date) : parseVideoDate(info.date);
  if (date) {
    item.date = date;
    item.hasCaptureDate = true;
  }
  item.make = cleanText(info.make);
  item.model = cleanText(info.model);
  item.lens = cleanText(info.lens);
  item.description = cleanText(info.description);
  if (isValidCoordinate(info.lat, info.lon)) {
    item.lat = info.lat;
    item.lon = info.lon;
  }
  if (kind === 'image') {
    item.settings = describeCameraSettings({ FNumber: info.fNumber, ExposureTime: info.exposureTime, FocalLength: info.focalLength, ISO: info.iso });
  } else {
    item.duration = info.duration;
    item.fps = info.fps;
    item.codec = cleanText(info.codec);
    item.settings = videoSettings(item);
  }
  return item;
}

export async function extractMetadata(source: SourceFile): Promise<MediaItem | null> {
  const kind = detectKind(source.file.name, source.file.type);
  if (kind === 'image') return extractImage(source);
  if (kind === 'video') return extractVideo(source);
  return null;
}

// ---------------------------------------------------------------------------
// Toutes les métadonnées, pour le panneau d'informations.
// ---------------------------------------------------------------------------

export interface MetadataGroup {
  title: string;
  entries: Array<[string, string]>;
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(6)));
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toLocaleString('fr-FR');
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) return `${value.byteLength} octets`;
  if (Array.isArray(value)) {
    if (value.length > 16) return `${value.length} valeurs`;
    return value.map(formatValue).join(', ');
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }
  return String(value);
}

function toEntries(record: Dictionary): Array<[string, string]> {
  return Object.entries(record)
    .filter(([key]) => !key.startsWith('@'))
    .map(([key, value]): [string, string] => [key, formatValue(value)])
    .filter(([, value]) => value !== '');
}

const EXIF_GROUP_TITLES: Record<string, string> = {
  ifd0: 'Image',
  exif: 'Prise de vue',
  gps: 'GPS',
  ifd1: 'Miniature',
  xmp: 'XMP',
  iptc: 'IPTC',
  icc: 'Profil couleur',
  interop: 'Interopérabilité',
  makerNote: 'Données constructeur',
};

const TRACK_TITLES: Record<string, string> = {
  General: 'Général',
  Video: 'Vidéo',
  Audio: 'Audio',
  Text: 'Sous-titres',
  Image: 'Image',
  Menu: 'Chapitres',
  Other: 'Autre',
};

export async function readAllMetadata(item: MediaItem): Promise<MetadataGroup[]> {
  if (item.kind === 'video') {
    const tracks = await analyzeVideo(item.file);
    return tracks
      .map((track) => ({
        title: TRACK_TITLES[String(track['@type'])] ?? String(track['@type'] ?? 'Piste'),
        entries: toEntries(flattenTrack(track)),
      }))
      .filter((group) => group.entries.length > 0);
  }

  const data = (await withTimeout(
    exifr.parse(item.file.exifInput, {
      tiff: true,
      exif: true,
      gps: true,
      ifd1: true,
      interop: true,
      xmp: true,
      iptc: true,
      icc: true,
      makerNote: false,
      mergeOutput: false,
    }),
    EXIF_TIMEOUT_MS,
    'Lecture des métadonnées',
  )) as Record<string, Dictionary> | undefined;

  if (!data) return [];
  return Object.entries(data)
    .filter(([, value]) => value && typeof value === 'object' && !(value instanceof Uint8Array))
    .map(([key, value]) => ({ title: EXIF_GROUP_TITLES[key] ?? key, entries: toEntries(value) }))
    .filter((group) => group.entries.length > 0);
}
