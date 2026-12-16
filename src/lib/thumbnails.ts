import type { MediaItem } from '../types';
import { convertHeicToJpeg, decodeBitmap, readEmbeddedThumbnail } from './imageDecoding';
import { isHeic } from './files';
import { createLimiter } from './utils';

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
const runImageTask = createLimiter(3);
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

async function imageThumbnail(item: MediaItem): Promise<Thumbnail | null> {
  try {
    return await thumbnailFromBlob(item.file, item.height);
  } catch {
    // Format non lisible directement par le navigateur.
  }
  if (isHeic(item.name)) {
    try {
      return await thumbnailFromBlob(await convertHeicToJpeg(item.file, 0.7), item.height);
    } catch {
      // On tente encore la miniature intégrée.
    }
  }
  const embedded = await readEmbeddedThumbnail(item.file);
  if (embedded) {
    try {
      return await thumbnailFromBlob(embedded, 0);
    } catch {
      return null;
    }
  }
  return null;
}

function videoThumbnail(item: MediaItem): Promise<Thumbnail | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(item.file);
    let settled = false;

    const finish = (thumbnail: Thumbnail | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(thumbnail);
    };

    const timer = setTimeout(() => finish(null), VIDEO_TIMEOUT_MS);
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
    const task = item.kind === 'video' ? () => runVideoTask(() => videoThumbnail(item)) : () => runImageTask(() => imageThumbnail(item));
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
