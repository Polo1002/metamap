import { afterEach, describe, expect, it } from 'vitest';
import { addSample, averageSpeed, currentActivities, currentSpeed, dropActivity, endActivity, forgetEnded, remainingSeconds, reportActivity, speedScale, speedSeries, type Sample } from './activity';

const steady = (count: number, everyMs: number, perSample: number) => {
  let samples: readonly Sample[] = [];
  for (let index = 0; index < count; index++) samples = addSample(samples, { at: index * everyMs, done: index * perSample });
  return samples;
};

describe('courbe d’avancement', () => {
  it('garde au plus un point par seconde, et toujours le dernier', () => {
    const samples = steady(101, 100, 1);
    expect(samples.length).toBeLessThanOrEqual(12);
    expect(samples[0]).toEqual({ at: 0, done: 0 });
    expect(samples.at(-1)).toEqual({ at: 10_000, done: 100 });
  });

  it('reste légère et complète après deux jours', () => {
    const samples = steady(17_280, 10_000, 3);
    expect(samples.length).toBeLessThanOrEqual(240);
    expect(samples.length).toBeGreaterThan(80);
    expect(samples[0].at).toBe(0);
    expect(samples.at(-1)!.done).toBe(17_279 * 3);
  });

  it('repart de zéro quand le travail recommence', () => {
    expect(addSample(steady(20, 1000, 5), { at: 30_000, done: 2 })).toEqual([{ at: 30_000, done: 2 }]);
  });
});

describe('vitesse et temps restant', () => {
  it('suit les trente dernières secondes', () => {
    const slowThenFast = [...steady(100, 1000, 1)];
    let samples: readonly Sample[] = slowThenFast;
    for (let index = 1; index <= 40; index++) samples = addSample(samples, { at: 99_000 + index * 1000, done: 99 + index * 10 });
    expect(currentSpeed(samples)).toBeCloseTo(10);
    expect(averageSpeed({ samples })).toBeCloseTo((99 + 400) / 139);
    expect(remainingSeconds({ done: 499, total: 999, samples, state: 'running' })).toBeCloseTo(50);
    expect(remainingSeconds({ done: 499, total: 999, samples, state: 'paused' })).toBeUndefined();
  });

  it('ne dit rien tant que ce n’est pas fiable, et tombe à zéro quand plus rien n’avance', () => {
    expect(currentSpeed([])).toBeUndefined();
    expect(currentSpeed(steady(3, 1000, 5))).toBeUndefined();
    expect(currentSpeed([{ at: 0, done: 0 }, { at: 1000, done: 50 }, { at: 60_000, done: 50 }])).toBeUndefined();
    const stalled = [...steady(10, 1000, 5), { at: 20_000, done: 45 }, { at: 45_000, done: 45 }];
    expect(currentSpeed(stalled)).toBe(0);
    expect(remainingSeconds({ done: 45, total: 100, samples: stalled, state: 'running' })).toBeUndefined();
  });

  it('lisse la courbe de vitesse et choisit une unité lisible', () => {
    const series = speedSeries(steady(60, 1000, 4));
    expect(series).toHaveLength(59);
    expect(series.every(({ value }) => Math.abs(value - 4) < 1e-9)).toBe(true);
    expect(speedSeries([{ at: 0, done: 0 }])).toEqual([]);
    expect([speedScale(12), speedScale(0.5), speedScale(0.001)].map(({ label }) => label)).toEqual(['par seconde', 'par minute', 'par heure']);
  });
});

describe('travaux de la session', () => {
  const report = (done: number) => ({ kind: 'read' as const, title: 'Lecture', unit: ['fichier', 'fichiers'] as const, done, total: 10 });
  afterEach(() => {
    for (const { id } of currentActivities()) dropActivity(id);
  });

  it('suit un travail du début au bilan', () => {
    reportActivity('a', report(1), 1000);
    reportActivity('a', { ...report(4), current: 'x.jpg' }, 5000);
    expect(currentActivities()).toMatchObject([{ id: 'a', state: 'running', startedAt: 1000, done: 4, current: 'x.jpg' }]);
    endActivity('a', 'finished', 6000);
    expect(currentActivities()).toMatchObject([{ state: 'finished', done: 10, endedAt: 6000 }]);
    expect(currentActivities()[0].current).toBeUndefined();
    // Relancé : un nouveau travail, pas la suite de l'ancien.
    reportActivity('a', report(5), 9000);
    expect(currentActivities()).toMatchObject([{ state: 'running', startedAt: 9000 }]);
    expect(currentActivities()[0].endedAt).toBeUndefined();
  });

  it('ne garde que les derniers bilans', () => {
    for (let index = 0; index < 10; index++) {
      reportActivity(`t${index}`, report(1), index);
      endActivity(`t${index}`, 'finished', index);
    }
    expect(currentActivities().map(({ id }) => id)).toEqual(['t4', 't5', 't6', 't7', 't8', 't9']);
    endActivity('inconnu', 'stopped');
    forgetEnded();
    expect(currentActivities()).toEqual([]);
  });
});
