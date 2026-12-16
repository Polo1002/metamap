import { describe, expect, it } from 'vitest';
import { CANCELLED, createTaskQueue } from './taskQueue';

/** Tâche qu'on termine à la main. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('file de tâches à priorité', () => {
  it('ne lance pas plus de tâches que permis', async () => {
    const schedule = createTaskQueue(2);
    const started: string[] = [];
    const gates = ['a', 'b', 'c'].map(() => deferred<void>());
    ['a', 'b', 'c'].forEach((name, index) =>
      schedule(() => {
        started.push(name);
        return gates[index].promise;
      }),
    );
    expect(started).toEqual(['a', 'b']);
    gates[0].resolve();
    await flush();
    expect(started).toEqual(['a', 'b', 'c']);
  });

  it('fait partir la plus urgente, relue au moment où une place se libère', async () => {
    const schedule = createTaskQueue(1);
    const started: string[] = [];
    const first = deferred<void>();
    const priorities: Record<string, number> = { b: 5, c: 1, d: 1 };
    schedule(() => {
      started.push('a');
      return first.promise;
    });
    for (const name of ['b', 'c', 'd']) {
      schedule(
        async () => {
          started.push(name);
        },
        () => priorities[name],
      );
    }
    // b devient la plus urgente pendant que a travaille.
    priorities.b = 0;
    first.resolve();
    await flush();
    // À priorité égale, c (arrivée avant d) passe d'abord.
    expect(started).toEqual(['a', 'b', 'c', 'd']);
  });

  it('annule une tâche en attente, pas une tâche commencée', async () => {
    const schedule = createTaskQueue(1);
    const gate = deferred<string>();
    const running = schedule(() => gate.promise);
    let ran = false;
    const waiting = schedule(async () => {
      ran = true;
      return 'b';
    });
    expect(running.cancel()).toBe(false);
    expect(waiting.cancel()).toBe(true);
    await expect(waiting.promise).resolves.toBe(CANCELLED);
    gate.resolve('a');
    await expect(running.promise).resolves.toBe('a');
    await flush();
    expect(ran).toBe(false);
  });

  it('libère la place d’une tâche qui échoue', async () => {
    const schedule = createTaskQueue(1);
    const failing = schedule(() => {
      throw new Error('illisible');
    });
    const next = schedule(async () => 'suite');
    await expect(failing.promise).rejects.toThrow('illisible');
    await expect(next.promise).resolves.toBe('suite');
  });
});
