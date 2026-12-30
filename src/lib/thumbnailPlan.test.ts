import { describe, expect, it } from 'vitest';
import type { MediaItem } from '../types';
import { preparationList, preparationOrder } from './thumbnailPlan';

const item = (name: string, day: number, path: string | null = `/Photos/${name}`): MediaItem =>
  ({ id: path?.slice(1) ?? name, name, kind: 'image', width: 4000, height: 3000, date: new Date(2024, 0, day), file: { path, size: 1234, lastModified: 99 } }) as unknown as MediaItem;

const EVERYTHING = { videos: true, unanalysed: [], order: [] };

describe('preparationList', () => {
  it('met la vue affichée en premier, puis le reste du plus récent au plus ancien, sans doublon', () => {
    const a = item('a.jpg', 1);
    const b = item('b.jpg', 5);
    const c = item('c.jpg', 9);
    const list = preparationList([a, b, c], [a], EVERYTHING);
    expect(list.map(([path]) => path)).toEqual(['/Photos/a.jpg', '/Photos/c.jpg', '/Photos/b.jpg']);
    // 4000 × 3000 : 400 px de haut, soit 533 px de large.
    // Le poids et la date évitent de rouvrir une photo déjà analysée.
    expect(list[0]).toEqual(['/Photos/a.jpg', 533, 1234, 99, true]);
  });

  it('garde les vignettes des vidéos et des dossiers à ne pas analyser', () => {
    const video = { ...item('v.mov', 3), kind: 'video' } as MediaItem;
    const secret = item('s.jpg', 2, '/Papiers/s.jpg');
    const list = preparationList([item('a.jpg', 1), video, secret], [], { videos: false, unanalysed: ['Papiers'], order: [] });
    expect(list.map(([path, , , , analyse]) => [path, analyse])).toEqual([
      ['/Photos/v.mov', false],
      ['/Papiers/s.jpg', false],
      ['/Photos/a.jpg', true],
    ]);
  });

  it('suit l’ordre des dossiers choisi, après la vue affichée', () => {
    const recent = item('a.jpg', 9);
    const old = item('b.jpg', 1, '/Famille/b.jpg');
    const shown = item('c.jpg', 5);
    const paths = preparationList([recent, old, shown], [shown], { ...EVERYTHING, order: ['Famille', 'Photos'] }).map(([path]) => path);
    expect(paths).toEqual(['/Photos/c.jpg', '/Famille/b.jpg', '/Photos/a.jpg']);
  });

  it('ignore les fichiers sans chemin dans la liste pour macOS, pas dans l’ordre de la version web', () => {
    const web = item('x.jpg', 1, null);
    expect(preparationList([web], [], EVERYTHING)).toEqual([]);
    expect(preparationOrder([web], [])).toEqual([web]);
  });
});
