import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { MediaItem } from '../types';
import { cityLabel, countryName, FAR_AWAY_LABEL, groupByCountry, nearestCity, parseCities } from './places';

const SAMPLE = [
  '# Essai',
  'Paris\tFR\t48853\t2349\t2139',
  'La Courneuve\tFR\t48928\t2396\t37',
  'Issy-les-Moulineaux\tFR\t48821\t2277\t61',
  'Lyon\tFR\t45748\t4847\t516',
  'Paris\tUS\t33661\t-95556',
  'Suva\tFJ\t-18142\t178441',
  'Lambasa\tFJ\t-16417\t179384',
  'Longyearbyen\tSJ\t78223\t15646',
  'ligne abîmée',
].join('\n');

const index = parseCities(SAMPLE);
const item = (id: string) => ({ id }) as MediaItem;

describe('parseCities', () => {
  it('lit les villes et ignore les commentaires et les lignes abîmées', () => {
    expect(index.names).toHaveLength(8);
    expect(index.lats[0]).toBeCloseTo(48.853);
    expect(index.lons[4]).toBeCloseTo(-95.556);
    expect(index.radii[0]).toBeGreaterThan(index.radii[1]);
  });
});

describe('nearestCity', () => {
  it('trouve la ville la plus proche, même juste à côté d’une autre', () => {
    expect(nearestCity(index, 48.86, 2.35)?.name).toBe('Paris');
    expect(nearestCity(index, 48.925, 2.39)?.name).toBe('La Courneuve');
    expect(nearestCity(index, 48.823, 2.275)?.name).toBe('Issy-les-Moulineaux');
  });

  it('rattache à une grande ville ce qui est dans son étendue, même plus près du centre d’une voisine', () => {
    // Tour Eiffel : 4 km du centre de Paris, 4,4 km de celui d'Issy-les-Moulineaux.
    expect(nearestCity(index, 48.8584, 2.2945)?.name).toBe('Paris');
    expect(nearestCity(index, 48.8584, 2.2945)?.outsideKm).toBe(0);
    expect(nearestCity(index, 45.76, 4.83)).toMatchObject({ name: 'Lyon', country: 'FR' });
  });

  it('distingue deux villes du même nom', () => {
    expect(nearestCity(index, 33.6, -95.5)?.country).toBe('US');
  });

  it('passe d’une case à l’autre, y compris de part et d’autre de la ligne de changement de date', () => {
    expect(nearestCity(index, 49.02, 2.4)?.name).toBe('La Courneuve');
    expect(nearestCity(index, 47.3, 0.2)).toBeNull();
    expect(nearestCity(index, -16.5, -179.9)?.name).toBe('Lambasa');
  });

  it('cherche plus loin d’est en ouest près des pôles', () => {
    expect(nearestCity(index, 78.3, 17.5)?.name).toBe('Longyearbyen');
  });

  it('renonce au-delà de la distance maximale', () => {
    expect(nearestCity(index, 0, -30)).toBeNull();
    expect(nearestCity(index, Number.NaN, 2)).toBeNull();
  });
});

describe('groupByCountry', () => {
  it('range par pays puis par ville, les plus fournis d’abord, les lieux isolés à la fin', () => {
    const countries = groupByCountry(
      [
        { lat: 48.86, lon: 2.35, items: [item('a'), item('b')] },
        { lat: 48.85, lon: 2.34, items: [item('c')] },
        { lat: 45.76, lon: 4.83, items: [item('d')] },
        { lat: 0, lon: -30, items: [item('e')] },
        { lat: 33.6, lon: -95.5, items: [item('f')] },
      ],
      index,
    );
    expect(countries.map((country) => [country.code, country.count])).toEqual([
      ['FR', 4],
      ['US', 1],
      ['', 1],
    ]);
    expect(countries[0].cities.map((city) => [city.name, city.items.length])).toEqual([
      ['Paris', 3],
      ['Lyon', 1],
    ]);
    expect(countries[2].cities[0].name).toBe(FAR_AWAY_LABEL);
  });
});

describe('libellés', () => {
  it('donne le nom du pays en français', () => {
    expect(countryName('FR')).toBe('France');
    expect(countryName('DE')).toBe('Allemagne');
  });

  it('précise « Près de » quand la photo est à l’écart de la ville', () => {
    expect(cityLabel(nearestCity(index, 48.86, 2.35)!)).toBe('Paris, France');
    expect(cityLabel(nearestCity(index, 49.15, 2.4)!)).toBe('Près de La Courneuve, France');
  });
});

describe('fichier des villes de l’application', () => {
  const real = parseCities(readFileSync(new URL('../data/villes.tsv', import.meta.url), 'utf-8'));

  it('contient les villes de GeoNames', () => {
    expect(real.names.length).toBeGreaterThan(30_000);
  });

  it('nomme des lieux connus', () => {
    expect(nearestCity(real, 48.8584, 2.2945)?.name).toBe('Paris');
    expect(nearestCity(real, 48.8867, 2.3431)?.name).toBe('Paris');
    expect(nearestCity(real, 48.9245, 2.3602)?.name).toBe('Saint-Denis');
    expect(nearestCity(real, 45.7640, 4.8357)?.name).toBe('Lyon');
    expect(nearestCity(real, 40.6892, -74.0445)?.country).toBe('US');
    expect(nearestCity(real, 35.6586, 139.7454)?.country).toBe('JP');
  });
});
