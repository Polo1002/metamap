import { describe, expect, it } from 'vitest';
import type { AnalysisStatus } from '../platform/desktop';
import { describeAnalysis } from './analysisStatus';

const status = (patch: Partial<AnalysisStatus> = {}): AnalysisStatus => ({ done: 250, total: 1000, paused: null, running: true, skipped: 0, current: null, workers: 2, ahead: 0, ...patch });

describe('describeAnalysis', () => {
  it('dit où elle en est et le temps restant quand il est connu', () => {
    expect(describeAnalysis(status(), true)).toEqual({ hint: '250 sur 1 000 photos et vidéos analysées. Continue en arrière-plan.'.replace('1 000', (1000).toLocaleString('fr-FR')), percent: 25, canForce: false });
    expect(describeAnalysis(status(), true, 4500).hint).toContain('encore 1 h 15');
  });

  it('propose de ne pas attendre le secteur, seulement quand c’est la batterie qui la retient', () => {
    expect(describeAnalysis(status({ paused: 'batterie' }), true)).toMatchObject({ canForce: true, hint: expect.stringContaining('branché') as string });
    expect(describeAnalysis(status({ paused: "économie d'énergie" }), true).canForce).toBe(true);
    expect(describeAnalysis(status({ paused: 'batterie' }), false).canForce).toBe(false);
    expect(describeAnalysis(status({ paused: 'indisponible' }), true).canForce).toBe(false);
  });

  it('suit le réglage dès le clic, même si macOS n’a pas encore répondu', () => {
    expect(describeAnalysis(status(), false).hint).toContain('En pause.');
    expect(describeAnalysis(status({ paused: 'arrêtée' }), true).hint).toContain('Reprise');
  });

  it('distingue « tout est analysé » de « le reste n’est pas accessible »', () => {
    expect(describeAnalysis(status({ done: 1000, running: false, paused: 'batterie' }), true)).toMatchObject({ percent: null, hint: expect.stringContaining('Toutes') as string });
    expect(describeAnalysis(status({ done: 999, running: false }), true)).toMatchObject({ percent: 99, hint: expect.stringContaining('pas accessibles') as string });
    expect(describeAnalysis(null, true).percent).toBeNull();
  });
});
