/**
 * Travaux longs en cours (lecture d'un dossier, analyse, vignettes, copie, doublons, rangement) : leur
 * avancement au fil du temps, pour le panneau « Activité ». Chaque travail signale où il en est ; les
 * courbes, la vitesse et le temps restant se calculent ici, de la même façon pour tous.
 */

export type ActivityKind = 'read' | 'analysis' | 'thumbnails' | 'copy' | 'search' | 'merge' | 'organize';
/** paused : attend le secteur, un disque… ; finished et stopped : gardés un moment, pour le bilan. */
export type ActivityState = 'running' | 'paused' | 'finished' | 'stopped';

/** Quantité faite à un instant (en millisecondes). */
export interface Sample {
  at: number;
  done: number;
}

export interface ActivityReport {
  kind: ActivityKind;
  title: string;
  /** « photo », « photos ». */
  unit: readonly [string, string];
  done: number;
  /** 0 tant que la quantité de travail n'est pas connue. */
  total: number;
  state?: 'running' | 'paused';
  /** Pourquoi le travail attend, ou ce qu'il fait. */
  note?: string;
  /** Nom du fichier en cours. */
  current?: string;
  /** Autres nombres utiles : « Illisibles », « 3 ». */
  facts?: ReadonlyArray<readonly [string, string]>;
  stop?: () => void;
}

export interface Activity extends Omit<ActivityReport, 'state' | 'facts'> {
  id: string;
  state: ActivityState;
  facts: ReadonlyArray<readonly [string, string]>;
  startedAt: number;
  endedAt?: number;
  samples: readonly Sample[];
}

/** Au-delà, un point sur deux est retiré : une analyse de deux jours garde une courbe lisible. */
const MAX_SAMPLES = 240;
const STEP_MS = 1000;
/** Durée observée pour la vitesse du moment. */
const WINDOW_MS = 30_000;
/** En dessous, la vitesse n'est pas encore fiable. */
const MIN_SPAN_MS = 4000;
/** Travaux terminés gardés dans le panneau. */
const MAX_ENDED = 6;

/** Ajoute un point ; les points trop rapprochés se remplacent. */
export function addSample(samples: readonly Sample[], sample: Sample): readonly Sample[] {
  const last = samples.at(-1);
  // Travail recommencé à zéro : la courbe d'avant n'a plus de sens.
  if (!last || sample.done < last.done || sample.at < last.at) return [sample];
  const step = Math.max(STEP_MS, (sample.at - samples[0].at) / MAX_SAMPLES);
  const before = samples.at(-2);
  if (before && last.at - before.at < step) return [...samples.slice(0, -1), sample];
  const next = [...samples, sample];
  return next.length > MAX_SAMPLES ? next.filter((_, index) => index % 2 === 0 || index === next.length - 1) : next;
}

/** Quantité faite par seconde ces dernières secondes ; undefined tant qu'elle n'est pas fiable. */
export function currentSpeed(samples: readonly Sample[], now = samples.at(-1)?.at ?? 0): number | undefined {
  const last = samples.at(-1);
  if (!last) return undefined;
  const first = samples.find((sample) => now - sample.at <= WINDOW_MS) ?? last;
  const span = now - first.at;
  return span < MIN_SPAN_MS ? undefined : ((last.done - first.done) * 1000) / span;
}

/** Secondes restantes, à la vitesse du moment. */
export function remainingSeconds({ done, total, samples, state }: Pick<Activity, 'done' | 'total' | 'samples' | 'state'>): number | undefined {
  if (state !== 'running' || total <= done) return undefined;
  const speed = currentSpeed(samples);
  return speed ? (total - done) / speed : undefined;
}

export const averageSpeed = ({ samples }: Pick<Activity, 'samples'>): number | undefined => {
  const [first, last] = [samples[0], samples.at(-1)];
  return first && last && last.at > first.at ? ((last.done - first.done) * 1000) / (last.at - first.at) : undefined;
};

export interface Point {
  at: number;
  value: number;
}

/** Vitesse à chaque instant, lissée : les fichiers arrivent par paquets. */
export function speedSeries(samples: readonly Sample[]): Point[] {
  if (samples.length < 2) return [];
  const span = samples.at(-1)!.at - samples[0].at;
  const window = Math.max(6000, span / 30);
  let from = 0;
  return samples.slice(1).map((sample, index) => {
    while (from < index && sample.at - samples[from].at > window) from++;
    const start = samples[from];
    return { at: sample.at, value: sample.at > start.at ? ((sample.done - start.done) * 1000) / (sample.at - start.at) : 0 };
  });
}

/** « 12 par seconde », « 34 par minute » : la même unité pour toute une courbe. */
export function speedScale(perSecond: number): { factor: number; label: string } {
  return perSecond >= 2 ? { factor: 1, label: 'par seconde' } : perSecond * 60 >= 1 ? { factor: 60, label: 'par minute' } : { factor: 3600, label: 'par heure' };
}

// ---------------------------------------------------------------------------
// Travaux de la session
// ---------------------------------------------------------------------------

const activities = new Map<string, Activity>();
let snapshot: readonly Activity[] = [];
const listeners = new Set<() => void>();

const isEnded = (activity: Activity) => activity.endedAt !== undefined;

function publish() {
  const ended = [...activities.values()].filter(isEnded).sort((a, b) => b.endedAt! - a.endedAt!);
  for (const old of ended.slice(MAX_ENDED)) activities.delete(old.id);
  snapshot = [...activities.values()];
  for (const listener of listeners) listener();
}

/** Où en est un travail ; le premier signalement le fait apparaître. */
export function reportActivity(id: string, report: ActivityReport, now = Date.now()) {
  const known = activities.get(id);
  const previous = known && !isEnded(known) ? known : undefined;
  // Un travail recommencé repasse en fin de liste.
  if (known && !previous) activities.delete(id);
  const samples = addSample(previous?.samples ?? [], { at: now, done: report.done });
  activities.set(id, {
    ...report,
    id,
    state: report.state ?? 'running',
    facts: report.facts ?? [],
    startedAt: previous && samples.length > 1 ? previous.startedAt : now,
    samples,
  });
  publish();
}

export function endActivity(id: string, state: 'finished' | 'stopped', now = Date.now()) {
  const activity = activities.get(id);
  if (!activity || isEnded(activity)) return;
  // Le dernier nombre reçu date souvent d'un peu avant la fin.
  const done = state === 'finished' && activity.total > 0 ? activity.total : activity.done;
  activities.set(id, { ...activity, done, state, endedAt: now, note: undefined, current: undefined, stop: undefined });
  publish();
}

/** Retire un travail sans laisser de bilan (il n'avait rien à faire). */
export function dropActivity(id: string) {
  if (activities.delete(id)) publish();
}

export function forgetEnded() {
  for (const activity of [...activities.values()].filter(isEnded)) activities.delete(activity.id);
  publish();
}

export function subscribeActivities(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const currentActivities = () => snapshot;
