import type { ThumbnailJob, ThumbnailJobResult } from '../workers/thumbnail.worker';

/**
 * Version web : quelques fils (Web Workers) qui fabriquent les vignettes des photos hors de la
 * page. Sans OffscreenCanvas (anciens navigateurs) ou si un fil ne démarre pas, `null` est rendu
 * et la page fait le travail elle-même, comme avant.
 */

export interface RenderedImage {
  blob: Blob;
  width: number;
  height: number;
}

interface Slot {
  worker: Worker;
  busy: number;
}

const POOL_SIZE = Math.min(3, Math.max(1, Math.floor((globalThis.navigator?.hardwareConcurrency ?? 4) / 2)));

let pool: Slot[] | null = null;
let broken = false;
let nextId = 1;
const waiting = new Map<number, { slot: Slot; resolve: (result: RenderedImage | null) => void }>();

export function workersAvailable(): boolean {
  return !broken && typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && 'convertToBlob' in OffscreenCanvas.prototype;
}

function settleAll() {
  for (const [id, entry] of waiting) {
    waiting.delete(id);
    entry.resolve(null);
  }
}

function startPool(): Slot[] | null {
  if (pool) return pool;
  try {
    pool = Array.from({ length: POOL_SIZE }, () => {
      const worker = new Worker(new URL('../workers/thumbnail.worker.ts', import.meta.url), { type: 'module' });
      const slot: Slot = { worker, busy: 0 };
      worker.onmessage = (event: MessageEvent<ThumbnailJobResult>) => {
        const result = event.data;
        const entry = waiting.get(result.id);
        if (!entry) return;
        waiting.delete(result.id);
        entry.slot.busy -= 1;
        entry.resolve('error' in result ? null : { blob: result.blob, width: result.width, height: result.height });
      };
      worker.onerror = () => {
        // Le fil ne démarre pas (politique du site, module refusé) : la page reprend la main.
        broken = true;
        for (const other of pool ?? []) other.worker.terminate();
        pool = null;
        settleAll();
      };
      return slot;
    });
  } catch {
    broken = true;
    pool = null;
  }
  return pool;
}

/** Vignette fabriquée par un fil ; null si le fil n'a pas pu la faire (format, fil indisponible). */
export function renderInWorker(file: Blob, knownHeight: number, targetHeight: number, maxWidth: number): Promise<RenderedImage | null> {
  if (!workersAvailable()) return Promise.resolve(null);
  const slots = startPool();
  if (!slots) return Promise.resolve(null);
  const slot = slots.reduce((best, candidate) => (candidate.busy < best.busy ? candidate : best));
  const id = nextId++;
  slot.busy += 1;
  return new Promise((resolve) => {
    waiting.set(id, { slot, resolve });
    const job: ThumbnailJob = { id, file, knownHeight, targetHeight, maxWidth };
    slot.worker.postMessage(job);
  });
}
