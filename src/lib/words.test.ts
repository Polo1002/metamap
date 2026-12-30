import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COLLECTIONS } from './collections';
import { describeLabels, parseDictionary } from './contentDictionary';
import { parseQuery } from './searchQuery';
import { foldWords, singular } from './words';

const dictionary = parseDictionary(readFileSync(new URL('../data/contenus.tsv', import.meta.url), 'utf-8'));
const labels = (query: string) => parseQuery(query, dictionary).map((need) => need.labels);

describe('mots', () => {
  it('simplifie comme le moteur (analysis_search.rs)', () => {
    expect(foldWords('L’Été, à Nœux-les-Mines 2026')).toEqual(['l', 'ete', 'a', 'noeux', 'les', 'mines', '2026']);
    expect(foldWords(' … ')).toEqual([]);
  });

  it('ramène au singulier', () => {
    expect(['chiens', 'gateaux', 'chevaux', 'animaux', 'bus', 'feu', 'oiseau'].map(singular)).toEqual(['chien', 'gateau', 'cheval', 'animal', 'bus', 'feu', 'oiseau']);
  });
});

describe('dictionnaire des contenus', () => {
  it('traduit tous les mots de l’analyse, une fois chacun', () => {
    expect(dictionary.names.size).toBeGreaterThan(1290);
    expect(dictionary.names.get('beach')).toBe('plage');
    expect(dictionary.names.has('structure')).toBe(false);
  });

  it('décrit une photo sans mot vague ni répétition', () => {
    expect(describeLabels(['outdoor', 'dog', 'canine', 'cake', 'cake_regular', 'structure'], dictionary)).toEqual(['chien', 'gâteau']);
  });

  it('ne range que des mots connus dans les collections', () => {
    const unknown = COLLECTIONS.flatMap((collection) => collection.query.labels ?? []).filter((label) => !dictionary.names.has(label));
    expect(unknown).toEqual([]);
    expect(new Set(COLLECTIONS.map((collection) => collection.id)).size).toBe(COLLECTIONS.length);
  });
});

describe('parseQuery', () => {
  it('trouve un contenu au pluriel, avec ou sans accents', () => {
    expect(labels('chiens')[0]).toContain('dog');
    expect(labels('gateaux')[0]).toContain('cake');
    expect(labels('Chevaux')[0]).toContain('horse');
    expect(labels('ANIMAUX')[0]).toContain('animal');
  });

  it('ne confond pas « chat » et « château », mais propose les deux pendant la frappe', () => {
    expect(labels('chat')[0]).toEqual(expect.arrayContaining(['cat', 'kitten']));
    expect(labels('chat')[0]).not.toContain('castle');
    expect(labels('cha')[0]).toEqual(expect.arrayContaining(['cat', 'castle']));
    expect(labels('ch')[0]).toEqual([]);
    expect(parseQuery('chats', dictionary)[0]).toMatchObject({ text: 'chat', whole: true, words: ['chats'] });
    expect(parseQuery('cha', dictionary)[0]).toMatchObject({ text: 'cha', whole: false });
  });

  it('reconnaît les expressions et ignore les mots de liaison', () => {
    const [sunset, city, year, ...rest] = parseQuery('coucher de soleil à Nice 2024', dictionary);
    expect(rest).toEqual([]);
    expect(sunset).toMatchObject({ labels: ['sunset_sunrise'], words: ['coucher', 'soleil'] });
    expect(city.words).toEqual(['nice']);
    expect(year.words).toEqual(['2024']);
    expect(labels("feu d'artifice")).toEqual([expect.arrayContaining(['fireworks'])]);
    expect(labels('feu d’artifice')).toEqual([expect.arrayContaining(['fireworks'])]);
    expect(labels('gâteau au chocolat')).toHaveLength(2);
  });

  it('reconnaît une recherche de codes', () => {
    for (const query of ['QR code', 'codes QR', 'code-barres', 'qr']) expect(parseQuery(query, dictionary)).toMatchObject([{ codes: true, labels: [] }]);
    expect(parseQuery('code postal', dictionary).map((need) => need.codes)).toEqual([false, false]);
  });

  it('garde les recherches de la version web', () => {
    expect(parseQuery('IMG_0012 f/1,8', null).map((need) => need.words)).toEqual([['img_0012'], ['f/1,8']]);
    expect(parseQuery("capture d'écran", null).map((need) => need.words)).toEqual([['capture'], ['ecran']]);
    expect(parseQuery('la', null).map((need) => need.words)).toEqual([['la']]);
    expect(parseQuery('   ', null)).toEqual([]);
    expect(parseQuery('plage', null)[0].labels).toEqual([]);
  });
});
