import { describe, expect, it } from 'vitest';
import { createPace, formatRemaining } from './readingPace';

describe('temps restant d’une lecture', () => {
  it('attend quelques secondes avant de donner une estimation', () => {
    const pace = createPace(1000);
    expect(pace(0, 0)).toBeUndefined();
    expect(pace(20, 2_000)).toBeUndefined();
    // 10 fichiers par seconde, 950 restants.
    expect(pace(50, 5_000)).toBe(95);
  });

  it('suit le rythme des dernières secondes, pas celui du début', () => {
    const pace = createPace(10_000);
    // 5 000 fichiers déjà connus passent en une seconde, puis 10 par seconde.
    pace(0, 0);
    pace(5_000, 1_000);
    let remaining: number | undefined;
    for (let second = 2; second <= 60; second++) remaining = pace(5_000 + (second - 1) * 10, second * 1_000);
    expect(remaining).toBeCloseTo((10_000 - 5_590) / 10, 0);
  });

  it('ne donne rien quand la lecture n’avance plus', () => {
    const pace = createPace(100);
    pace(10, 0);
    expect(pace(10, 10_000)).toBeUndefined();
  });

  it('s’écrit simplement', () => {
    expect([10, 90, 720, 3_900].map(formatRemaining)).toEqual(['moins d’une minute', '2 min', '12 min', '1 h 05']);
  });
});
