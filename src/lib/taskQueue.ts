/**
 * File de tâches à priorité : au plus `concurrency` tâches en même temps ; quand une place se libère,
 * la tâche en attente la plus urgente part (plus petite priorité, puis la plus ancienne). La priorité
 * est relue à ce moment-là : une vignette qui vient d'arriver à l'écran passe devant celles qui
 * l'ont quitté. Une tâche pas encore commencée peut être annulée.
 */

export const CANCELLED: unique symbol = Symbol('annulée');

export interface QueuedTask<T> {
  /** Résultat de la tâche, ou CANCELLED si elle a été annulée avant de commencer. */
  promise: Promise<T | typeof CANCELLED>;
  /** Retire la tâche de la file ; faux si elle a déjà commencé. */
  cancel: () => boolean;
}

interface Entry {
  priority: () => number;
  start: () => void;
  drop: () => void;
}

export function createTaskQueue(concurrency: number) {
  let active = 0;
  // Un Set garde l'ordre d'arrivée : à priorité égale, la plus ancienne part d'abord.
  const waiting = new Set<Entry>();

  const pump = () => {
    while (active < concurrency && waiting.size > 0) {
      let best: Entry | null = null;
      let bestPriority = Number.POSITIVE_INFINITY;
      for (const entry of waiting) {
        const priority = entry.priority();
        if (best === null || priority < bestPriority) {
          best = entry;
          bestPriority = priority;
        }
      }
      if (!best) return;
      waiting.delete(best);
      best.start();
    }
  };

  return function schedule<T>(task: () => Promise<T>, priority: () => number = () => 0): QueuedTask<T> {
    let entry!: Entry;
    const promise = new Promise<T | typeof CANCELLED>((resolve, reject) => {
      entry = {
        priority,
        start: () => {
          active += 1;
          let running: Promise<T>;
          try {
            running = task();
          } catch (error) {
            running = Promise.reject(error);
          }
          running.then(resolve, reject).finally(() => {
            active -= 1;
            pump();
          });
        },
        drop: () => resolve(CANCELLED),
      };
    });
    waiting.add(entry);
    pump();
    return {
      promise,
      cancel: () => {
        if (!waiting.delete(entry)) return false;
        entry.drop();
        return true;
      },
    };
  };
}
