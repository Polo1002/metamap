import { describe, expect, it } from 'vitest';
import type { MediaItem } from '../types';
import { blocksBetween, GROUP_GAP, HEADER_GAP, HEADER_HEIGHT, layoutGallery, splitRows, TILE_GAP, tileBasis, tileRatio } from './galleryLayout';
import type { ItemGroup } from './library';

function tile(id: string, width: number, height: number): MediaItem {
  return { id, width, height } as MediaItem;
}

const landscape = (id: string) => tile(id, 4000, 3000);
const portrait = (id: string) => tile(id, 3000, 4000);

describe('proportions des vignettes', () => {
  it('bornent les panoramas et les images très hautes', () => {
    expect(tileRatio(tile('a', 10_000, 1000))).toBe(3.2);
    expect(tileRatio(tile('b', 1000, 10_000))).toBe(0.4);
  });

  it('prennent la miniature puis 4/3 quand la taille est inconnue', () => {
    expect(tileRatio(tile('a', 0, 0), { width: 300, height: 400 })).toBe(0.75);
    expect(tileRatio(tile('b', 0, 0))).toBeCloseTo(4 / 3);
  });

  it('limitent une vignette en hauteur à la moitié de la largeur', () => {
    expect(tileBasis(0.75, 190, 200)).toBe(100);
    expect(tileBasis(3.2, 190, 400)).toBe(400);
  });
});

describe('découpe en rangées', () => {
  it('passe à la ligne quand la vignette suivante ne tient plus', () => {
    // 4/3 × 150 = 200 px par vignette : trois tiennent dans 608 px (200 + 4 + 200 + 4 + 200), pas quatre.
    const items = ['a', 'b', 'c', 'd', 'e'].map(landscape);
    expect(splitRows(items, 608, 150).map((row) => row.map((item) => item.id))).toEqual([['a', 'b', 'c'], ['d', 'e']]);
    expect(splitRows(items, 607, 150).map((row) => row.length)).toEqual([2, 2, 1]);
  });

  it('garde seule sur sa rangée une vignette plus large que la galerie', () => {
    expect(splitRows([landscape('a'), landscape('b')], 100, 150).map((row) => row.length)).toEqual([1, 1]);
  });

  it('mélange photos en largeur et en hauteur', () => {
    // 200 + 4 + 112,5 + 4 + 200 = 520,5 px.
    expect(splitRows([landscape('a'), portrait('b'), landscape('c')], 521, 150)).toHaveLength(1);
    expect(splitRows([landscape('a'), portrait('b'), landscape('c')], 520, 150)).toHaveLength(2);
  });
});

describe('mise en page de la galerie', () => {
  const groups: ItemGroup[] = [
    { key: '2024-03', label: 'Mars 2024', items: ['a', 'b', 'c', 'd'].map(landscape) },
    { key: '2024-02', label: 'Février 2024', items: ['e'].map(landscape) },
  ];

  it('place titres et rangées les uns sous les autres', () => {
    const layout = layoutGallery(groups, 408, 150);
    expect(layout.blocks.map((block) => [block.kind, block.top])).toEqual([
      ['header', 0],
      ['row', HEADER_HEIGHT + HEADER_GAP],
      ['row', HEADER_HEIGHT + HEADER_GAP + 150 + TILE_GAP],
      ['header', HEADER_HEIGHT + HEADER_GAP + 2 * 150 + TILE_GAP + GROUP_GAP],
      ['row', 2 * (HEADER_HEIGHT + HEADER_GAP) + 2 * 150 + TILE_GAP + GROUP_GAP],
    ]);
    expect(layout.height).toBe(2 * (HEADER_HEIGHT + HEADER_GAP) + 3 * 150 + TILE_GAP + GROUP_GAP);
  });

  it('signale la dernière rangée de chaque groupe et le nombre d’éléments', () => {
    const layout = layoutGallery(groups, 408, 150);
    const rows = layout.blocks.filter((block) => block.kind === 'row');
    expect(rows.map((row) => row.last)).toEqual([false, true, true]);
    expect(layout.blocks[0]).toMatchObject({ label: 'Mars 2024', count: 4 });
  });

  it('se passe de titre pour un groupe sans nom', () => {
    const layout = layoutGallery([{ key: 'all', label: null, items: ['a', 'b'].map(landscape) }], 408, 150);
    expect(layout.blocks.map((block) => block.kind)).toEqual(['row']);
  });

  it('reste vide tant que la largeur est inconnue', () => {
    expect(layoutGallery(groups, 0, 150)).toEqual({ blocks: [], height: 0 });
  });
});

describe('blocs proches de l’écran', () => {
  const items = Array.from({ length: 100 }, (_, index) => landscape(String(index)));
  // Une vignette par rangée : rangée n de n × 154 à n × 154 + 150.
  const layout = layoutGallery([{ key: 'all', label: null, items }], 250, 150);

  it('ne retient que les rangées qui croisent la bande', () => {
    expect(blocksBetween(layout, 0, 300)).toEqual([0, 2]);
    expect(blocksBetween(layout, 152, 460)).toEqual([1, 3]);
    expect(blocksBetween(layout, 154 * 50, 154 * 50 + 1)).toEqual([50, 51]);
  });

  it('s’arrête aux bords de la galerie', () => {
    expect(blocksBetween(layout, -500, 10)).toEqual([0, 1]);
    expect(blocksBetween(layout, layout.height - 10, layout.height + 500)).toEqual([99, 100]);
    expect(blocksBetween(layout, layout.height + 10, layout.height + 500)).toEqual([100, 100]);
  });
});
