import type { MediaItem } from '../types';
import { convertHeicToJpeg, decodeBitmap, readEmbeddedThumbnail } from './imageDecoding';
import { isHeic } from './files';
import { perfRecord } from './perf';
import { MAX_WIDTH, nativeThumbnailSize, TARGET_HEIGHT } from './thumbnailPlan';
import { readStored, storeAvailable, storedKeys, writeStored } from './thumbnailStore';
import { renderInWorker, type RenderedImage } from './thumbnailWorkers';
import { CANCELLED, createTaskQueue, type QueuedTask } from './taskQueue';
import { createLimiter } from './utils';
import { isDesktopApp, nativeThumbnailUrl } from '../platform/desktop';

/**
 * Vignettes de la galerie et de la carte.
 * - Application Mac : fabriquées par macOS et gardées sur le disque (thumbnails.rs).
 * - Version web : gardées dans le navigateur d'une visite à l'autre (thumbnailStore) ; sinon
 *   fabriquées par des fils hors de la page (thumbnailWorkers), ou par la page elle-même pour ce
 *   que les fils ne savent pas lire (HEIC hors Safari, vidéos). Quand la page est calme, celles
 *   qui manquent sont préparées en arrière-plan (prepareInBackground).
 */

export interface Thumbnail {
  url: string;
  width: number;
  height: number;
}

const CACHE_LIMIT = 2500;
const VIDEO_TIMEOUT_MS = 10_000;
/** Préparation en arrière-plan (web) : la page doit être restée calme pendant ce délai. */
const QUIET_MS = 1500;

// Décoder des dizaines de photos de 12 Mpx en même temps sature la mémoire : on limite. Quand une
// place se libère, la vignette la plus proche de l'écran passe d'abord.
const imageQueue = createTaskQueue(isDesktopApp ? 6 : 3);
const videoQueue = createTaskQueue(2);
// Application Mac : vidéo que macOS ne sait pas lire, décodée dans la page (déjà dans la file des images).
const runVideoFallback = createLimiter(2);

/** Priorité des demandes sans précision (repères de la carte) : avant les vignettes de la galerie. */
const URGENT = () => -1;

interface Request {
  promise: Promise<Thumbnail | null>;
  /** Demandeurs en attente ; quand tous ont renoncé, la fabrication est annulée si elle n'a pas commencé. */
  waiters: number;
  priorities: Set<() => number>;
  cancel: () => void;
}

const cache = new Map<string, Thumbnail>();
const pending = new Map<string, Request>();
const failed = new Set<string>();

const keyOf = (item: MediaItem) => `${item.id}|${item.size}|${item.lastModified}`;

/** Pour le journal de mesures : comment la vignette a été obtenue. */
interface Attempt {
  method?: 'macos' | 'macos-cache' | 'gardée' | 'fil' | 'décodage' | 'heic' | 'intégrée' | 'vidéo';
  /** Temps passé côté macOS (lecture du cache ou fabrication). */
  serverMs?: number;
}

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

async function renderThumbnail(source: CanvasImageSource, sourceWidth: number, sourceHeight: number): Promise<RenderedImage | null> {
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
  return blob ? { blob, width, height } : null;
}

/** Un fil d'abord (hors de la page) ; s'il ne sait pas lire l'image, la page la décode elle-même. */
async function thumbnailFromBlob(blob: Blob, knownHeight: number, attempt: Attempt): Promise<RenderedImage | null> {
  const fromWorker = await renderInWorker(blob, knownHeight, TARGET_HEIGHT, MAX_WIDTH);
  if (fromWorker) {
    if (attempt.method === 'décodage') attempt.method = 'fil';
    return fromWorker;
  }
  const bitmap = await decodeBitmap(blob, knownHeight > TARGET_HEIGHT ? TARGET_HEIGHT : undefined);
  try {
    return await renderThumbnail(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

/**
 * Application Mac : vignette fabriquée par macOS (ImageIO pour les photos, AVFoundation pour les
 * vidéos) et gardée sur le disque d'une session à l'autre.
 */
async function nativeThumbnail(item: MediaItem, attempt: Attempt): Promise<RenderedImage | null> {
  if (!item.file.path) return null;
  const response = await fetch(nativeThumbnailUrl(item.file.path, nativeThumbnailSize(item), item.lastModified));
  if (!response.ok) return null;
  attempt.method = response.headers.get('X-Source') === 'cache' ? 'macos-cache' : 'macos';
  attempt.serverMs = Number(response.headers.get('X-Elapsed-Ms')) || undefined;
  const blob = await response.blob();
  const width = Number(response.headers.get('X-Width')) || item.width;
  const height = Number(response.headers.get('X-Height')) || item.height;
  return { blob, width, height };
}

async function imageThumbnail(item: MediaItem, attempt: Attempt): Promise<RenderedImage | null> {
  const blob = await item.file.blob();
  try {
    attempt.method = 'décodage';
    return await thumbnailFromBlob(blob, item.height, attempt);
  } catch {
    // Format non lisible directement par le navigateur.
  }
  if (isHeic(item.name)) {
    try {
      attempt.method = 'heic';
      return await thumbnailFromBlob(await convertHeicToJpeg(blob, 0.7), item.height, attempt);
    } catch {
      // On tente encore la miniature intégrée.
    }
  }
  const embedded = await readEmbeddedThumbnail(item.file.exifInput);
  if (embedded) {
    try {
      attempt.method = 'intégrée';
      return await thumbnailFromBlob(embedded, 0, attempt);
    } catch {
      return null;
    }
  }
  return null;
}

async function videoThumbnail(item: MediaItem, attempt: Attempt): Promise<RenderedImage | null> {
  attempt.method = 'vidéo';
  // Dans l'application, la vidéo est lue directement sur le disque ; dans le navigateur, via une adresse provisoire.
  const directUrl = item.file.directUrl;
  const url = directUrl ?? URL.createObjectURL(await item.file.blob());
  return new Promise((resolve) => {
    const video = document.createElement('video');
    let settled = false;

    const finish = (thumbnail: RenderedImage | null) => {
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
async function withNativeFirst(item: MediaItem, attempt: Attempt): Promise<RenderedImage | null> {
  try {
    const native = await nativeThumbnail(item, attempt);
    if (native) return native;
  } catch {
    // On essaie le décodage dans la page.
  }
  return item.kind === 'video' ? runVideoFallback(() => videoThumbnail(item, attempt)) : imageThumbnail(item, attempt);
}

/** Fabrique la vignette, sans passer par les caches. */
function generate(item: MediaItem, attempt: Attempt): Promise<RenderedImage | null> {
  if (isDesktopApp) return withNativeFirst(item, attempt);
  return item.kind === 'video' ? videoThumbnail(item, attempt) : imageThumbnail(item, attempt);
}

/** Version web : vignette fabriquée, puis gardée pour les visites suivantes. */
async function generateAndStore(item: MediaItem, key: string, attempt: Attempt): Promise<RenderedImage | null> {
  const rendered = await generate(item, attempt);
  if (rendered) void writeStored(key, rendered);
  return rendered;
}

/** Miniature déjà prête (sans calcul), ou undefined. */
export function peekThumbnail(item: MediaItem): Thumbnail | undefined {
  return cache.get(keyOf(item));
}

/** Lance la fabrication d'une miniature (une seule à la fois par fichier). */
function startRequest(item: MediaItem, key: string): Request {
  const requested = performance.now();
  let started = requested;
  const attempt: Attempt = {};
  const record = (method: string | undefined, end: number) =>
    perfRecord('thumb', {
      kind: item.kind,
      ext: item.ext,
      method,
      ms: Math.round(end - started),
      waitMs: Math.round(started - requested),
      serverMs: attempt.serverMs,
    });

  const work = isDesktopApp ? () => generate(item, attempt) : () => generateAndStore(item, key, attempt);
  const queue = !isDesktopApp && item.kind === 'video' ? videoQueue : imageQueue;

  const request: Request = {
    promise: Promise.resolve(null),
    waiters: 0,
    priorities: new Set(),
    cancel: () => undefined,
  };
  const priority = () => {
    let best = Number.POSITIVE_INFINITY;
    for (const candidate of request.priorities) best = Math.min(best, candidate());
    return best;
  };
  // Version web : une vignette gardée se lit en quelques millisecondes ; elle n'attend pas dans la
  // file derrière celles qu'il faut fabriquer.
  let task: QueuedTask<RenderedImage | null> | null = null;
  let abandoned = false;
  const enqueue = () => {
    task = queue(() => {
      started = performance.now();
      return work();
    }, priority);
    return task.promise;
  };
  const run = async (): Promise<RenderedImage | null | typeof CANCELLED> => {
    if (isDesktopApp) return enqueue();
    const stored = await readStored(key);
    if (stored) {
      started = performance.now();
      attempt.method = 'gardée';
      return stored;
    }
    return abandoned ? CANCELLED : enqueue();
  };

  request.cancel = () => {
    if (task ? !task.cancel() : abandoned) return;
    abandoned = true;
    // Annulée avant de commencer : rien n'est mémorisé, une prochaine demande repartira de zéro.
    started = performance.now();
    record('annulée', started);
    if (pending.get(key) === request) pending.delete(key);
  };
  request.promise = run()
    .catch(() => null)
    .then((rendered) => {
      if (rendered === CANCELLED) return null;
      record(rendered ? attempt.method : 'échec', performance.now());
      if (pending.get(key) === request) pending.delete(key);
      if (!rendered) {
        failed.add(key);
        return null;
      }
      const thumbnail: Thumbnail = { url: URL.createObjectURL(rendered.blob), width: rendered.width, height: rendered.height };
      remember(key, thumbnail);
      return thumbnail;
    });
  return request;
}

export interface ThumbnailOptions {
  /** Le demandeur renonce (vignette sortie de l'écran) : la promesse rend null. */
  signal?: AbortSignal;
  /** Urgence relue quand une place se libère : plus petit = plus urgent (distance à l'écran en pixels). */
  priority?: () => number;
}

export function getThumbnail(item: MediaItem, options: ThumbnailOptions = {}): Promise<Thumbnail | null> {
  const key = keyOf(item);
  const cached = cache.get(key);
  if (cached) return Promise.resolve(cached);
  if (failed.has(key)) return Promise.resolve(null);
  const { signal } = options;
  if (signal?.aborted) return Promise.resolve(null);

  let request = pending.get(key);
  if (!request) {
    request = startRequest(item, key);
    pending.set(key, request);
  }
  const priority = options.priority ?? URGENT;
  request.waiters += 1;
  request.priorities.add(priority);
  if (!signal) return request.promise;

  const current = request;
  return new Promise((resolve) => {
    const abandon = () => {
      current.priorities.delete(priority);
      current.waiters -= 1;
      if (current.waiters === 0) current.cancel();
      resolve(null);
    };
    signal.addEventListener('abort', abandon, { once: true });
    void current.promise.then((thumbnail) => {
      signal.removeEventListener('abort', abandon);
      current.priorities.delete(priority);
      resolve(thumbnail);
    });
  });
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

/** Disque de nouveau branché : les vignettes qui n'avaient pas pu être lues seront redemandées. */
export function forgetFailedThumbnails(items: Iterable<MediaItem>) {
  for (const item of items) failed.delete(keyOf(item));
}

// ---------------------------------------------------------------------------
// Version web : préparation en arrière-plan. Les vignettes qui manquent sont fabriquées une à une
// et gardées dans le navigateur (pas en mémoire), seulement quand la page est calme : aucune
// vignette demandée par l'écran, ni défilement, clic ou touche depuis QUIET_MS.
// ---------------------------------------------------------------------------

let backgroundRun = 0;
let lastActivity = 0;
let watchingActivity = false;

function watchActivity() {
  if (watchingActivity) return;
  watchingActivity = true;
  const mark = () => {
    lastActivity = performance.now();
  };
  for (const type of ['scroll', 'wheel', 'pointerdown', 'keydown', 'touchstart']) {
    window.addEventListener(type, mark, { capture: true, passive: true });
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function idle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 1000 });
    else setTimeout(resolve, 50);
  });
}

async function waitForQuietPage(stillWanted: () => boolean) {
  while (stillWanted()) {
    const quietFor = performance.now() - lastActivity;
    if (pending.size === 0 && quietFor >= QUIET_MS && document.visibilityState === 'visible') {
      await idle();
      if (pending.size === 0) return;
    }
    await sleep(pending.size > 0 ? 300 : Math.max(100, QUIET_MS - quietFor));
  }
}

/**
 * Version web : prépare et garde, dans l'ordre donné, les vignettes pas encore gardées. Un nouvel
 * appel remplace la liste précédente ; une liste vide arrête la préparation.
 */
export function prepareInBackground(items: readonly MediaItem[]) {
  if (isDesktopApp || !storeAvailable()) return;
  const run = ++backgroundRun;
  if (items.length === 0) return;
  watchActivity();
  const stillWanted = () => run === backgroundRun;
  void (async () => {
    const stored = await storedKeys();
    for (const item of items) {
      if (!stillWanted()) return;
      const key = keyOf(item);
      if (stored.has(key) || cache.has(key) || failed.has(key) || pending.has(key)) continue;
      await waitForQuietPage(stillWanted);
      if (!stillWanted()) return;
      try {
        const rendered = await generate(item, {});
        if (rendered) await writeStored(key, rendered);
      } catch {
        // Fichier illisible : il sera signalé à l'affichage.
      }
      stored.add(key);
    }
  })();
}
