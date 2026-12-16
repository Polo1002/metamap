import type { MediaItem } from '../types';
import { convertHeicToJpeg, decodeBitmap, readEmbeddedThumbnail } from './imageDecoding';
import { isHeic } from './files';
import { createLimiter } from './utils';
import { isDesktopApp, nativeThumbnailUrl } from '../platform/desktop';

export interface Thumbnail {
  url: string;
  width: number;
  height: number;
}

/** Hauteur cible : rangées de 190 px affichées nettes sur écran haute densité. */
const TARGET_HEIGHT = 400;
const MAX_WIDTH = 1600;
const CACHE_LIMIT = 2500;
const VIDEO_TIMEOUT_MS = 10_000;

// Décoder des dizaines de photos de 12 Mpx en même temps sature la mémoire : on limite.
const runImageTask = createLimiter(isDesktopApp ? 6 : 3);
const runVideoTask = createLimiter(2);

const cache = new Map<string, Thumbnail>();
const pending = new Map<string, Promise<Thumbnail | null>>();
const failed = new Set<string>();

const keyOf = (item: MediaItem) => `${item.id}|${item.size}|${item.lastModified}`;

function remember(key: string, thumbnail: Thumbnail) {
  cache.delete(key);
  cache.set(key, thumbnail);
  // Éviction des plus anciennes (Map conserve l'ordre d'insertion).
  while (cache.size > CACHE_LIMIT) {
    const [oldestKey, oldest] = cache.entries().next().value as [string, Thumbnail];
    cache.delete(oldestKey);
    URL.revokeObjectURL(oldest.url);
  }
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
}

async function renderThumbnail(source: CanvasImageSource, sourceWidth: number, sourceHeight: number): Promise<Thumbnail | null> {
  if (!sourceWidth || !sourceHeight) return null;
  let scale = Math.min(1, TARGET_HEIGHT / sourceHeight);
  if (sourceWidth * scale > MAX_WIDTH) scale = MAX_WIDTH / sourceWidth;
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) return null;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, width, height);

  const blob = await canvasToBlob(canvas);
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) return null;
  return { url: URL.createObjectURL(blob), width, height };
}

async function thumbnailFromBlob(blob: Blob, knownHeight: number): Promise<Thumbnail | null> {
  const bitmap = await decodeBitmap(blob, knownHeight > TARGET_HEIGHT ? TARGET_HEIGHT : undefined);
  try {
    return await renderThumbnail(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

/** Côté le plus long demandé à macOS pour obtenir une vignette de TARGET_HEIGHT pixels de haut. */
function nativeMaxPixelSize(item: MediaItem): number {
  if (item.width > 0 && item.height > 0) {
    const longest = Math.max(item.width, item.height);
    return Math.min(MAX_WIDTH, Math.max(TARGET_HEIGHT, (TARGET_HEIGHT * longest) / item.height));
  }
  return 600;
}

/**
 * Application Mac : vignette fabriquée par macOS (ImageIO pour les photos, AVFoundation pour les
 * vidéos) et gardée sur le disque d'une session à l'autre.
 */
async function nativeThumbnail(item: MediaItem): Promise<Thumbnail | null> {
  if (!item.file.path) return null;
  const response = await fetch(nativeThumbnailUrl(item.file.path, nativeMaxPixelSize(item), item.lastModified));
  if (!response.ok) return null;
  const blob = await response.blob();
  const width = Number(response.headers.get('X-Width')) || item.width;
  const height = Number(response.headers.get('X-Height')) || item.height;
  return { url: URL.createObjectURL(blob), width, height };
}

async function imageThumbnail(item: MediaItem): Promise<Thumbnail | null> {
  const blob = await item.file.blob();
  try {
    return await thumbnailFromBlob(blob, item.height);
  } catch {
    // Format non lisible directement par le navigateur.
  }
  if (isHeic(item.name)) {
    try {
      return await thumbnailFromBlob(await convertHeicToJpeg(blob, 0.7), item.height);
    } catch {
      // On tente encore la miniature intégrée.
    }
  }
  const embedded = await readEmbeddedThumbnail(item.file.exifInput);
  if (embedded) {
    try {
      return await thumbnailFromBlob(embedded, 0);
    } catch {
      return null;
    }
  }
  return null;
}

async function videoThumbnail(item: MediaItem): Promise<Thumbnail | null> {
  // Dans l'application, la vidéo est lue directement sur le disque ; dans le navigateur, via une adresse provisoire.
  const directUrl = item.file.directUrl;
  const url = directUrl ?? URL.createObjectURL(await item.file.blob());
  return new Promise((resolve) => {
    const video = document.createElement('video');
    let settled = false;

    const finish = (thumbnail: Thumbnail | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      if (!directUrl) URL.revokeObjectURL(url);
      resolve(thumbnail);
    };

    const timer = setTimeout(() => finish(null), VIDEO_TIMEOUT_MS);
    // Autorise la copie de l'image dans un canevas quand la vidéo vient du disque (autre origine).
    if (directUrl) video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.onloadeddata = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      video.currentTime = Math.min(1, duration / 3);
    };
    video.onseeked = () => {
      renderThumbnail(video, video.videoWidth, video.videoHeight).then(finish, () => finish(null));
    };
    video.onerror = () => finish(null);
    video.src = url;
  });
}

/** Application Mac : macOS d'abord ; s'il ne sait pas lire le fichier, décodage dans la page. */
async function withNativeFirst(item: MediaItem): Promise<Thumbnail | null> {
  try {
    const native = await nativeThumbnail(item);
    if (native) return native;
  } catch {
    // On essaie le décodage dans la page.
  }
  return item.kind === 'video' ? runVideoTask(() => videoThumbnail(item)) : imageThumbnail(item);
}

/** Miniature déjà prête (sans calcul), ou undefined. */
export function peekThumbnail(item: MediaItem): Thumbnail | undefined {
  return cache.get(keyOf(item));
}

export function getThumbnail(item: MediaItem): Promise<Thumbnail | null> {
  const key = keyOf(item);
  const cached = cache.get(key);
  if (cached) return Promise.resolve(cached);
  if (failed.has(key)) return Promise.resolve(null);

  let promise = pending.get(key);
  if (!promise) {
    const task = isDesktopApp
      ? () => runImageTask(() => withNativeFirst(item))
      : item.kind === 'video'
        ? () => runVideoTask(() => videoThumbnail(item))
        : () => runImageTask(() => imageThumbnail(item));
    promise = task()
      .catch(() => null)
      .then((thumbnail) => {
        pending.delete(key);
        if (thumbnail) remember(key, thumbnail);
        else failed.add(key);
        return thumbnail;
      });
    pending.set(key, promise);
  }
  return promise;
}

/** Libère la mémoire des miniatures d'éléments retirés de la bibliothèque. */
export function releaseThumbnails(items: Iterable<MediaItem>) {
  for (const item of items) {
    const key = keyOf(item);
    const cached = cache.get(key);
    if (cached) {
      URL.revokeObjectURL(cached.url);
      cache.delete(key);
    }
    failed.delete(key);
  }
}
