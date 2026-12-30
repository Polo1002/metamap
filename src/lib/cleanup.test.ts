import { describe, expect, it } from 'vitest';
import type { SortedFile } from '../platform/desktop';
import type { MediaItem } from '../types';
import { BLUR_LIMITS, EMPTY_FILES, itemsByPath, matchFiles, sortForCleanup, unreadableIds } from './cleanup';

const item = (name: string, extra: Partial<MediaItem> = {}): MediaItem => {
  const id = `Photos/${name}`;
  const size = extra.size ?? 1000;
  return { id, name, dir: 'Photos', root: 'Photos', kind: 'image', width: 4000, height: 3000, date: new Date(2024, 0, 1), size, file: { path: `/${id}`, size, lastModified: 5000.7 }, ...extra } as unknown as MediaItem;
};
const seen = (name: string, sharpness = 0, extra: Partial<SortedFile> = {}): SortedFile => ({ path: `/Photos/${name}`, size: 1000, modified: 5000, sharpness, ...extra });
const names = (items: readonly MediaItem[]) => items.map(({ name }) => name);
const context = { files: EMPTY_FILES, blur: 'medium' as const, kept: new Set<string>() };

describe('fichiers vus par l’analyse', () => {
  it('ne retient pas un fichier modifié ou retiré depuis', () => {
    const items = [item('a.jpg'), item('b.jpg'), item('c.jpg')];
    const found = matchFiles([seen('c.jpg'), seen('a.jpg'), seen('b.jpg', 0, { size: 999 }), seen('parti.jpg')], itemsByPath(items));
    expect(names(found)).toEqual(['c.jpg', 'a.jpg']);
    expect(matchFiles([seen('a.jpg', 0, { modified: 4999 })], itemsByPath(items))).toEqual([]);
  });

  it('réunit les fichiers vides et ceux que macOS n’ouvre pas', () => {
    const items = [item('a.jpg'), item('vide.jpg', { size: 0 }), item('b.jpg')];
    expect([...unreadableIds(items, [seen('b.jpg')])]).toEqual(['Photos/vide.jpg', 'Photos/b.jpg']);
  });
});

describe('sortes de fichiers à trier', () => {
  it('propose les photos floues selon le niveau choisi, de la plus floue à la moins floue', () => {
    const files = { ...EMPTY_FILES, blurry: [seen('a.jpg', BLUR_LIMITS.strong - 1), seen('b.jpg', BLUR_LIMITS.medium - 1), seen('c.jpg', BLUR_LIMITS.slight - 1)] };
    const items = [item('c.jpg'), item('b.jpg'), item('a.jpg'), item('nette.jpg')];
    const blurry = (blur: keyof typeof BLUR_LIMITS, kept: string[] = []) => names(sortForCleanup(items, { files, blur, kept: new Set(kept) }).blurry);
    expect(blurry('strong')).toEqual(['a.jpg']);
    expect(blurry('medium')).toEqual(['a.jpg', 'b.jpg']);
    expect(blurry('slight')).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    expect(blurry('slight', ['Photos/a.jpg'])).toEqual(['b.jpg', 'c.jpg']);
  });

  it('met les fichiers lourds dans l’ordre du poids', () => {
    const items = [item('a.mov', { size: 120e6, kind: 'video' }), item('b.jpg'), item('c.mov', { size: 900e6, kind: 'video' })];
    expect(names(sortForCleanup(items, context).heavy)).toEqual(['c.mov', 'a.mov']);
  });

  it('laisse la partie filmée d’une Live Photo hors des vidéos très courtes', () => {
    const video = (name: string, duration?: number) => item(name, { kind: 'video', duration });
    const items = [item('IMG_1.HEIC'), video('IMG_1.MOV', 1.5), video('IMG_2.MOV', 1.2), video('IMG_3.MOV', 0.4), video('IMG_4.MOV', 30), video('IMG_5.MOV')];
    expect(names(sortForCleanup(items, context).short)).toEqual(['IMG_3.MOV', 'IMG_2.MOV']);
  });

  it('laisse les captures et les images aux dimensions inconnues hors des petites images', () => {
    const items = [item('logo.png', { width: 200, height: 200 }), item('icone.png', { width: 32, height: 32 }), item('Capture d’écran 1.png', { width: 100, height: 80 }), item('x.jpg', { width: 0, height: 0 })];
    expect(names(sortForCleanup(items, context).small)).toEqual(['icone.png', 'logo.png']);
  });

  it('met les papiers du plus ancien au plus récent', () => {
    const files = { ...EMPTY_FILES, documents: [seen('a.jpg'), seen('b.jpg')] };
    const items = [item('a.jpg', { date: new Date(2024, 5, 1) }), item('b.jpg', { date: new Date(2020, 5, 1) })];
    expect(names(sortForCleanup(items, { ...context, files }).documents)).toEqual(['b.jpg', 'a.jpg']);
  });
});
