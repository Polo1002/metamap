/**
 * Temps restant d'une longue lecture, d'après le rythme des dernières secondes : il change beaucoup
 * d'un dossier à l'autre (fichiers déjà connus, photos, grosses vidéos).
 */

/** Durée observée : assez longue pour lisser, assez courte pour suivre les changements de rythme. */
const WINDOW_MS = 30_000;
/** En dessous, le rythme n'est pas encore fiable. */
const MIN_SPAN_MS = 4_000;

/** Renvoie, à chaque avancée, le temps restant en secondes, ou undefined tant qu'il n'est pas connu. */
export function createPace(total: number): (done: number, now: number) => number | undefined {
  const samples: Array<{ done: number; at: number }> = [];
  return (done, now) => {
    samples.push({ done, at: now });
    while (samples.length > 2 && now - samples[1].at >= WINDOW_MS) samples.shift();
    const [first] = samples;
    const span = now - first.at;
    const read = done - first.done;
    if (span < MIN_SPAN_MS || read <= 0) return undefined;
    return ((total - done) * span) / read / 1000;
  };
}

/** « moins d'une minute », « 12 min », « 1 h 05 ». */
export function formatRemaining(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return 'moins d’une minute';
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}
