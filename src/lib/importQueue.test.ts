import { describe, expect, it } from 'vitest';
import { combinedStatus, moveTo, readingTitle, startable, type QueueEntry } from './importQueue';

let next = 1;
const folder = (path: string): QueueEntry => ({ id: next++, kind: 'folder', label: path.split('/').at(-1)!, path });
const task = (): QueueEntry => ({ id: next++, kind: 'task', label: 'Rangement', path: null });
const labels = (entries: readonly QueueEntry[]) => entries.map(({ label }) => label);

describe('file d’attente', () => {
  it('lit deux disques en même temps, mais un seul dossier par disque', () => {
    const waiting = [folder('/Volumes/Disque/A'), folder('/Volumes/Disque/B'), folder('/Volumes/NAS/C'), folder('/Users/lea/D'), folder('/Users/lea/E')];
    expect(labels(startable(waiting, []))).toEqual(['A', 'C', 'D']);
    expect(labels(startable(waiting.slice(1), [waiting[0]]))).toEqual(['C', 'D']);
    expect(startable([folder('/Volumes/Autre/F')], [waiting[0], waiting[2], waiting[3]])).toEqual([]);
  });

  it('ne lit jamais ensemble un dossier et celui qui le contient', () => {
    expect(startable([folder('/Volumes/NAS/Photos')], [folder('/Volumes')])).toEqual([]);
  });

  it('laisse seul un travail sur le disque, sans rien faire passer devant', () => {
    const alone = task();
    expect(startable([alone, folder('/a')], [])).toEqual([alone]);
    expect(startable([folder('/a')], [alone])).toEqual([]);
    expect(startable([alone, folder('/Volumes/NAS/a')], [folder('/b')])).toEqual([]);
    const first = folder('/a');
    expect(startable([first, alone, folder('/Volumes/NAS/a')], [])).toEqual([first]);
  });

  it('change l’ordre', () => {
    const list = [folder('/a'), folder('/b'), folder('/c')];
    expect(labels(moveTo(list, list[2].id, 0))).toEqual(['c', 'a', 'b']);
    expect(labels(moveTo(list, list[0].id, 1))).toEqual(['b', 'a', 'c']);
    expect(labels(moveTo(list, list[0].id, 99))).toEqual(['b', 'c', 'a']);
    expect(labels(moveTo(list, -1, 0))).toEqual(['a', 'b', 'c']);
  });
});

describe('avancement d’ensemble', () => {
  it('additionne les lectures et retient la plus longue', () => {
    const [a, b, c] = [folder('/a'), folder('/Volumes/NAS/b'), folder('/c')];
    expect(combinedStatus({ running: [{ ...a, progress: null }], waiting: [b] })).toBeNull();
    const status = combinedStatus({
      running: [
        { ...a, progress: { current: 10, total: 100, remaining: 60 } },
        { ...b, progress: { current: 5, total: 50, remaining: 300 } },
      ],
      waiting: [c],
    })!;
    expect(status).toEqual({ folder: 'a', folders: 2, current: 15, total: 150, queued: 1, remaining: 300 });
    expect(readingTitle(status)).toBe('Lecture de 2 dossiers');
    expect(readingTitle({ folder: 'a', folders: 1 })).toBe('Lecture de « a »');
  });

  it('ne promet pas de temps tant qu’un dossier n’est pas compté', () => {
    const status = combinedStatus({
      running: [
        { ...folder('/a'), progress: { current: 10, total: 100, remaining: 60 } },
        { ...folder('/Volumes/NAS/b'), progress: { current: 0, total: 0 } },
      ],
      waiting: [],
    })!;
    expect(status).toMatchObject({ current: 10, total: 100, remaining: undefined });
  });
});
