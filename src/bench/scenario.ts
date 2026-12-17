/**
 * Parcours de mesure : déroule les gestes courants sur une grosse bibliothèque et chronomètre
 * chacun (voir scripts/bench). Chargé seulement à la demande :
 * - navigateur : adresse avec `?bench` ; les résultats sont dans `window.__metamapBench` ;
 * - application Mac : variable d'environnement `METAMAP_BENCH=<fichier>` ; une ligne JSON par mesure.
 */
import { afterNextPaint, onPerfEntry, perfEntries, perfRecord, type PerfEntry } from '../lib/perf';
import { benchWrite, isDesktopApp } from '../platform/desktop';

const TILE_SELECTOR = '[data-thumb]';
const SCROLL_SPEED = 2500; // px/s : un défilement soutenu à la molette ou au pavé
const SCROLL_DURATION_MS = 30_000;

declare global {
  interface Window {
    __metamapBench?: { done: boolean; error?: string };
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (value: number) => Math.round(value * 10) / 10;

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function waitFor<T>(check: () => T | null | undefined | false, timeoutMs: number, stepMs = 50): Promise<T | null> {
  const start = performance.now();
  while (performance.now() - start < timeoutMs) {
    const value = check();
    if (value) return value;
    await sleep(stepMs);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Fluidité : intervalles entre deux images affichées
// ---------------------------------------------------------------------------

class FrameMonitor {
  private frames: number[] = [];
  private last = 0;
  private running = false;

  start() {
    this.frames = [];
    this.last = performance.now();
    this.running = true;
    const tick = (now: number) => {
      if (!this.running) return;
      this.frames.push(now - this.last);
      this.last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  stop() {
    this.running = false;
    const frames = this.frames;
    return {
      frames: frames.length,
      p50: round(percentile(frames, 50)),
      p95: round(percentile(frames, 95)),
      max: round(Math.max(0, ...frames)),
      over50: frames.filter((ms) => ms > 50).length,
      over100: frames.filter((ms) => ms > 100).length,
      blockedMs: Math.round(frames.filter((ms) => ms > 50).reduce((sum, ms) => sum + ms, 0)),
    };
  }
}

// ---------------------------------------------------------------------------
// Vignettes visibles à l'écran
// ---------------------------------------------------------------------------

/** Vignettes sous une grille de points couvrant la fenêtre (sans mesurer les 10 000 vignettes). */
function tilesOnScreen(): HTMLElement[] {
  const header = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
  const found = new Set<HTMLElement>();
  for (let row = 0; row < 8; row++) {
    for (let column = 0; column < 10; column++) {
      const x = (window.innerWidth * (column + 0.5)) / 10;
      const y = header + ((window.innerHeight - header) * (row + 0.5)) / 8;
      const tile = document.elementFromPoint(x, y)?.closest<HTMLElement>(TILE_SELECTOR);
      if (tile) found.add(tile);
    }
  }
  return [...found];
}

function screenState() {
  const tiles = tilesOnScreen();
  const ready = tiles.filter((tile) => tile.dataset.thumb !== 'pending').length;
  return { total: tiles.length, ready };
}

/** Temps jusqu'à ce que toutes les vignettes à l'écran soient affichées. */
async function timeUntilScreenReady(timeoutMs = 120_000) {
  const start = performance.now();
  const done = await waitFor(() => {
    const state = screenState();
    return state.total > 0 && state.ready === state.total ? state : null;
  }, timeoutMs);
  return { ms: Math.round(performance.now() - start), complete: Boolean(done), ...screenState() };
}

/**
 * Contenu de la galerie : première vignette et nombre de vignettes dans la page. La grille ne garde
 * que les vignettes proches de l'écran : leur nombre peut rester le même après une recherche, la
 * première vignette change alors.
 */
function galleryState() {
  return { first: document.querySelector(TILE_SELECTOR), count: document.querySelectorAll(TILE_SELECTOR).length };
}

function galleryChangedSince(before: ReturnType<typeof galleryState>): boolean {
  const now = galleryState();
  return now.first !== before.first || now.count !== before.count;
}

function scroller() {
  return document.scrollingElement ?? document.documentElement;
}

// ---------------------------------------------------------------------------
// Gestes
// ---------------------------------------------------------------------------

async function continuousScroll(monitor: FrameMonitor) {
  const element = scroller();
  const startTop = element.scrollTop;
  const samples: number[] = [];
  monitor.start();
  const sampler = setInterval(() => {
    const state = screenState();
    if (state.total > 0) samples.push(state.ready / state.total);
  }, 200);
  const begin = performance.now();
  await new Promise<void>((resolve) => {
    const step = (now: number) => {
      const elapsed = now - begin;
      element.scrollTop = startTop + (SCROLL_SPEED * elapsed) / 1000;
      if (elapsed < SCROLL_DURATION_MS && element.scrollTop + window.innerHeight < element.scrollHeight - 2) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
  clearInterval(sampler);
  const frames = monitor.stop();
  const distance = Math.round(element.scrollTop - startTop);
  const catchUp = await timeUntilScreenReady();
  return {
    distance,
    seconds: round((performance.now() - begin - catchUp.ms) / 1000),
    // Part moyenne des vignettes déjà affichées pendant le défilement.
    shownWhileScrolling: round((samples.reduce((sum, value) => sum + value, 0) / Math.max(1, samples.length)) * 100),
    catchUpMs: catchUp.ms,
    ...frames,
  };
}

async function jumpTo(fraction: number) {
  const element = scroller();
  element.scrollTop = (element.scrollHeight - window.innerHeight) * fraction;
  await afterNextPaint();
  return timeUntilScreenReady();
}

function setControlValue(element: HTMLInputElement | HTMLSelectElement, value: string, eventName: 'input' | 'change') {
  const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(element, value);
  element.dispatchEvent(new Event(eventName, { bubbles: true }));
}

/** Durée entre un geste et l'écran redessiné, avec la fluidité pendant ce temps. */
async function timeGesture(act: () => void, settled: () => boolean, monitor: FrameMonitor, timeoutMs = 60_000) {
  monitor.start();
  const start = performance.now();
  act();
  await waitFor(settled, timeoutMs, 16);
  const painted = await afterNextPaint();
  const frames = monitor.stop();
  return { ms: Math.round(painted - start), tiles: document.querySelectorAll(TILE_SELECTOR).length, longestFrame: frames.max };
}

function navButton(label: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>('aside button, nav button')].find((button) => button.textContent?.trim().startsWith(label)) ?? null;
}

// ---------------------------------------------------------------------------
// Synthèse des vignettes et des lectures de métadonnées
// ---------------------------------------------------------------------------

function summarize(entries: readonly PerfEntry[], name: string, keyOf: (entry: PerfEntry) => string) {
  const groups = new Map<string, PerfEntry[]>();
  for (const entry of entries) {
    if (entry.name !== name) continue;
    const key = keyOf(entry);
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return Object.fromEntries(
    [...groups].map(([key, list]) => {
      const durations = list.map((entry) => Number(entry.ms) || 0);
      const waits = list.map((entry) => Number(entry.waitMs) || 0);
      const server = list.map((entry) => Number(entry.serverMs)).filter((value) => Number.isFinite(value));
      return [
        key,
        {
          count: list.length,
          p50: round(percentile(durations, 50)),
          p95: round(percentile(durations, 95)),
          totalS: round(durations.reduce((sum, value) => sum + value, 0) / 1000),
          waitP50: round(percentile(waits, 50)),
          waitP95: round(percentile(waits, 95)),
          ...(server.length ? { serverP50: round(percentile(server, 50)), serverP95: round(percentile(server, 95)) } : {}),
        },
      ];
    }),
  );
}

// ---------------------------------------------------------------------------
// Parcours
// ---------------------------------------------------------------------------

export async function runBenchmark(target: string) {
  window.__metamapBench = { done: false };
  let flush = () => Promise.resolve();
  if (isDesktopApp) {
    // Application : les mesures sont écrites dans le journal par paquets.
    let buffer: string[] = perfEntries().map((entry) => JSON.stringify(entry));
    onPerfEntry((entry) => buffer.push(JSON.stringify(entry)));
    flush = async () => {
      if (buffer.length === 0) return;
      const lines = buffer;
      buffer = [];
      await benchWrite(lines).catch((error) => console.warn('Journal de mesures', error));
    };
    setInterval(() => void flush(), 1000);
  }
  console.info(`Parcours de mesure MetaMap (${target})`);

  const monitor = new FrameMonitor();
  try {
    perfRecord('bench:start', {
      desktop: isDesktopApp,
      userAgent: navigator.userAgent,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      pixelRatio: window.devicePixelRatio,
    });

    // 1. Import (ou réouverture) : fluidité de l'interface pendant la lecture des fichiers.
    monitor.start();
    const imported = await waitFor(
      () => perfEntries().find((entry) => (entry.name === 'import' && entry.painted) || entry.name === 'import:unchanged'),
      60 * 60_000,
      100,
    );
    perfRecord('bench:import-frames', monitor.stop());
    if (!imported) throw new Error('Bibliothèque jamais affichée');
    await waitFor(() => document.querySelector(TILE_SELECTOR), 30_000);
    perfRecord('bench:library', {
      tiles: document.querySelectorAll(TILE_SELECTOR).length,
      domNodes: document.getElementsByTagName('*').length,
      pageHeight: scroller().scrollHeight,
    });

    // 2. Premier écran de vignettes.
    perfRecord('bench:first-screen', await timeUntilScreenReady());
    await sleep(1500);

    // 3. Défilement continu.
    perfRecord('bench:scroll', await continuousScroll(monitor));

    // 4. Sauts (réglette des dates, touche Fin…).
    perfRecord('bench:jump-end', await jumpTo(1));
    perfRecord('bench:jump-middle', await jumpTo(0.5));
    scroller().scrollTop = 0;
    await afterNextPaint();
    await timeUntilScreenReady();

    // 5. Tri par nom (sans regroupement par mois), puis retour au tri par date.
    const sort = document.querySelector<HTMLSelectElement>('select[aria-label="Trier par"]');
    if (sort) {
      const before = document.querySelector(TILE_SELECTOR);
      perfRecord('bench:sort-name', await timeGesture(() => setControlValue(sort, 'name-asc', 'change'), () => document.querySelector(TILE_SELECTOR) !== before, monitor));
      await sleep(1000);
      const named = document.querySelector(TILE_SELECTOR);
      perfRecord('bench:sort-date', await timeGesture(() => setControlValue(sort, 'date-desc', 'change'), () => document.querySelector(TILE_SELECTOR) !== named, monitor));
      await sleep(1000);
    }

    // 6. Recherche.
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Rechercher dans la bibliothèque"]');
    if (search) {
      const unfiltered = galleryState();
      perfRecord('bench:search', {
        query: 'Tokyo',
        ...(await timeGesture(() => setControlValue(search, 'Tokyo', 'input'), () => galleryChangedSince(unfiltered), monitor)),
      });
      await sleep(500);
      const filtered = galleryState();
      perfRecord('bench:search-clear', await timeGesture(() => setControlValue(search, '', 'input'), () => galleryChangedSince(filtered), monitor));
      await sleep(1000);
    }

    // 7. Carte des lieux, puis retour à la galerie.
    const places = navButton('Lieux');
    if (places) {
      const result = await timeGesture(
        () => places.click(),
        () => {
          const markers = document.querySelectorAll('.leaflet-marker-icon').length;
          return markers > 0;
        },
        monitor,
      );
      // Les vignettes des repères se chargent ensuite : on attend qu'elles soient toutes là,
      // ou que leur nombre ne bouge plus pendant 3 s (vignette impossible à fabriquer).
      const iconsStart = performance.now();
      let loaded = -1;
      let stableSince = performance.now();
      await waitFor(() => {
        const images = [...document.querySelectorAll<HTMLImageElement>('.leaflet-marker-icon img')];
        const count = images.filter((image) => image.complete && image.naturalWidth > 0).length;
        if (count !== loaded) {
          loaded = count;
          stableSince = performance.now();
        }
        return (images.length > 0 && count === images.length) || performance.now() - stableSince > 3000;
      }, 120_000);
      const markerImages = document.querySelectorAll('.leaflet-marker-icon img').length;
      perfRecord('bench:places', {
        ...result,
        markers: document.querySelectorAll('.leaflet-marker-icon').length,
        markerImages,
        markerImagesLoaded: loaded,
        markerImagesMs: Math.round((loaded === markerImages ? performance.now() : stableSince) - iconsStart),
      });
      await sleep(1500);
      const gallery = navButton('Photos et vidéos');
      if (gallery) perfRecord('bench:back-to-gallery', await timeGesture(() => gallery.click(), () => document.querySelector(TILE_SELECTOR) !== null, monitor));
      await sleep(1000);
    }

    // 8. Ouverture d'une photo en grand.
    scroller().scrollTop = 0;
    await afterNextPaint();
    const first = [...document.querySelectorAll<HTMLElement>(TILE_SELECTOR)].find((tile) => tile.getAttribute('aria-label')?.startsWith('Photo '));
    if (first) {
      const result = await timeGesture(
        () => first.click(),
        () => {
          const image = document.querySelector<HTMLImageElement>('[role="dialog"] img');
          return Boolean(image?.complete && image.naturalWidth > 0);
        },
        monitor,
        30_000,
      );
      perfRecord('bench:viewer', result);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(500);
    }

    // 9. Synthèse.
    const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    perfRecord('bench:summary', {
      domNodes: document.getElementsByTagName('*').length,
      jsHeapMB: memory ? Math.round(memory.usedJSHeapSize / 1e6) : undefined,
      thumbnails: summarize(perfEntries(), 'thumb', (entry) => `${entry.kind}:${entry.method}`),
      extraction: summarize(perfEntries(), 'extract', (entry) => `${entry.kind}:${entry.ext}`),
    });
  } catch (error) {
    perfRecord('bench:error', { message: String(error) });
    window.__metamapBench.error = String(error);
  }
  perfRecord('bench:done');
  await flush();
  window.__metamapBench.done = true;
  console.info('Parcours de mesure terminé');
}
