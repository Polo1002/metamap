import { describe, expect, it } from 'vitest';
import type { CopyReport } from '../platform/desktop';
import { describeCopy } from './useCopy';

const report = (more: Partial<CopyReport> = {}): CopyReport => ({ copied: [], already: [], otherDates: [], incomplete: [], problems: [], stopped: null, needed: 0, available: 0, ...more });
const describeIt = (more: Partial<CopyReport>, companions: string[] = []) => describeCopy(report(more), new Set(companions), 'Clé');

describe('describeCopy', () => {
  it('ne promet des dates gardées que si elles le sont toutes', () => {
    expect(describeIt({ copied: ['a', 'b', 'a.xmp'] }, ['a.xmp'])).toMatchObject({
      tone: 'success',
      title: '2 fichiers copiés dans « Clé »',
      description: 'Copies relues et identiques, dates gardées. 1 fichier d’informations copié avec.',
    });
    const partial = describeIt({ copied: ['a', 'b'], incomplete: ['b'] });
    expect(partial).toMatchObject({ tone: 'info', persistent: true });
    expect(partial.description).not.toContain('dates gardées');
  });

  it('dit ce qui y était déjà, et si ses dates diffèrent', () => {
    expect(describeIt({ already: ['a'] })).toMatchObject({ tone: 'info', title: 'Ce fichier est déjà dans « Clé »' });
    expect(describeIt({ copied: ['a'], already: ['b'], otherDates: ['b'] })).toMatchObject({
      tone: 'info',
      persistent: true,
      description: 'Copies relues et identiques, dates gardées. 1 y était déjà. 1 fichier déjà présent a d’autres dates que l’original, et n’a pas été modifié.',
    });
  });

  it('explique ce qui n’a pas pu être copié', () => {
    expect(describeIt({ stopped: 'full', needed: 2048, available: 1024 }).title).toBe('Pas assez de place dans « Clé »');
    const failed = describeIt({ copied: ['a'], problems: [{ path: 'b', problem: 'tooLarge', message: '' }] });
    expect(failed).toMatchObject({ tone: 'error', persistent: true });
    expect(failed.description).toContain('trop gros');
  });
});
