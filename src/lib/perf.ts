/**
 * Mesures de durée (import, vignettes, affichage), pour savoir où MetaMap prend du temps.
 *
 * Elles sont toujours relevées en mémoire, ce qui ne coûte presque rien. Le parcours de mesure
 * (src/bench, lancé avec `?bench` dans le navigateur ou `METAMAP_BENCH` dans l'application) les
 * lit et les écrit dans un journal. `window.__metamapPerf` les rend lisibles depuis l'extérieur.
 */

export interface PerfEntry {
  name: string;
  /** Moment de la mesure, en millisecondes depuis l'ouverture de la page. */
  at: number;
  /** Durée mesurée, en millisecondes. */
  ms?: number;
  [key: string]: unknown;
}

const MAX_ENTRIES = 60_000;
const entries: PerfEntry[] = [];
const listeners = new Set<(entry: PerfEntry) => void>();

const round = (value: number) => Math.round(value * 10) / 10;

export function perfRecord(name: string, data: Record<string, unknown> = {}): void {
  const entry: PerfEntry = { name, at: round(performance.now()), ...data };
  if (entries.length < MAX_ENTRIES) entries.push(entry);
  for (const listener of listeners) listener(entry);
}

/** Démarre un chronomètre ; l'appel renvoyé enregistre la durée écoulée (et la renvoie). */
export function perfTimer(name: string): (data?: Record<string, unknown>) => number {
  const start = performance.now();
  return (data = {}) => {
    const ms = performance.now() - start;
    perfRecord(name, { ms: round(ms), ...data });
    return ms;
  };
}

export function perfEntries(): readonly PerfEntry[] {
  return entries;
}

export function onPerfEntry(listener: (entry: PerfEntry) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Moment où l'écran a été redessiné après une mise à jour (deux images plus tard). */
export function afterNextPaint(): Promise<number> {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(() => resolve(performance.now()), 0)));
}

declare global {
  interface Window {
    __metamapPerf?: readonly PerfEntry[];
  }
}

window.__metamapPerf = entries;
