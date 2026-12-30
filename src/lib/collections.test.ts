import { describe, expect, it } from 'vitest';
import { COLLECTIONS, fillCollections } from './collections';

const answers = (found: Record<string, string[]>) => COLLECTIONS.map((collection) => found[collection.id] ?? []);

describe('fillCollections', () => {
  it('ne montre que les collections assez remplies, avec des couvertures différentes', () => {
    const shown = fillCollections(answers({ chiens: ['a', 'b', 'c'], animaux: ['a', 'b', 'c', 'd'], neige: ['e', 'f'] }), (path) => path);
    expect(shown.map(({ collection, items, cover }) => [collection.id, items.length, cover])).toEqual([
      ['chiens', 3, 'a'],
      ['animaux', 4, 'b'],
    ]);
  });

  it('oublie les photos qui ne sont pas affichées', () => {
    const shown = fillCollections(answers({ chiens: ['masquée', 'a', 'b', 'c'] }), (path) => (path === 'masquée' ? undefined : path));
    expect(shown[0]).toMatchObject({ items: ['a', 'b', 'c'], cover: 'a' });
  });
});
