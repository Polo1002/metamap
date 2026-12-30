import { describe, expect, it } from 'vitest';
import type { MediaItem } from '../types';
import { preparationList, preparationOrder } from './thumbnailPlan';

const item = (name: string, day: number, path: string | null = `/Photos/${name}`): MediaItem =>
  ({ id: path ?? name, name, kind: 'image', width: 4000, height: 3000, date: new Date(2024, 0, day), file: { path, size: 1234, lastModified: 99 } }) as unknown as MediaItem;

describe('preparationList', () => {
  it('met la vue affichée en premier, puis le reste du plus récent au plus ancien, sans doublon', () => {
    const a = item('a.jpg', 1);
    const b = item('b.jpg', 5);
    const c = item('c.jpg', 9);
    const list = preparationList([a, b, c], [a]);
    expect(list.map(([path]) => path)).toEqual(['/Photos/a.jpg', '/Photos/c.jpg', '/Photos/b.jpg']);
    // 4000 × 3000 : 400 px de haut, soit 533 px de large.
    // Le poids et la date évitent de rouvrir une photo déjà analysée.
    expect(list[0]).toEqual(['/Photos/a.jpg', 533, 1234, 99]);
  });

  it('ignore les fichiers sans chemin dans la liste pour macOS, pas dans l’ordre de la version web', () => {
    const web = item('x.jpg', 1, null);
    expect(preparationList([web], [])).toEqual([]);
    expect(preparationOrder([web], [])).toEqual([web]);
  });
});
