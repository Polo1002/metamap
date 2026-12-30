import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, normalizeSettings } from './settings';

describe('réglages enregistrés', () => {
  it('complète ceux d’une version précédente', () => {
    const { placeLayout: _placeLayout, analysis: _analysis, ...older } = DEFAULT_SETTINGS;
    expect(normalizeSettings({ ...older, theme: 'dark' })).toEqual({ ...DEFAULT_SETTINGS, theme: 'dark' });
  });

  it('garde l’affichage des lieux choisi, et écarte une valeur inconnue', () => {
    expect(normalizeSettings({ ...DEFAULT_SETTINGS, placeLayout: 'full' }).placeLayout).toBe('full');
    expect(normalizeSettings({ ...DEFAULT_SETTINGS, placeLayout: 'ailleurs' }).placeLayout).toBe('side');
  });
});
